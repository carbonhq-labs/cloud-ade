//! This server's one connection to the rooms of a workspace's open items. It carries what the editors
//! and the service say to each other and reads none of it. Canvases sit in this server (`canvases.rs`).

use std::{
    io,
    net::SocketAddr,
    pin::{pin, Pin},
    sync::{
        atomic::{AtomicU64, Ordering::Relaxed},
        Arc, Mutex,
    },
    task::{Context, Poll},
    time::Duration,
};

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::{
    io::{AsyncRead, AsyncWrite, ReadBuf},
    net::TcpStream,
    sync::mpsc,
    time::Instant,
};
use tokio_tungstenite::{
    tungstenite::{client::IntoClientRequest, http::StatusCode, Error, Message},
    MaybeTlsStream, WebSocketStream,
};

use super::Library;

const EVENT: &str = "space_live";
/// Editors say they are still open every 20 seconds. With none left the connection closes.
const UNUSED: Duration = Duration::from_secs(90);
/// The service answers every beat, so silence past this is a dead connection. Its pings stop at the edge.
const SILENT: Duration = Duration::from_secs(75);
const BEAT: Duration = Duration::from_secs(20);
/// A message this long is announced, since nothing else gets through until it has.
const LONG: usize = 64 * 1024;
const ANSWER: Duration = Duration::from_secs(15);

/// What `hello` names: how rooms work, which `pageForm.mjs` counts. For when no window has said it yet.
pub(super) const ROOMS: u64 = 1;

type Socket = WebSocketStream<MaybeTlsStream<Counted>>;

/// How many bytes came and went. A whole canvas is one message, and can take minutes.
#[derive(Default)]
struct Flow {
    read: AtomicU64,
    written: AtomicU64,
}

struct Counted {
    stream: TcpStream,
    flow: Arc<Flow>,
}

impl AsyncRead for Counted {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        let before = buf.filled().len();
        let done = Pin::new(&mut self.stream).poll_read(cx, buf);
        self.flow.read.fetch_add((buf.filled().len() - before) as u64, Relaxed);
        done
    }
}

impl AsyncWrite for Counted {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<io::Result<usize>> {
        let done = Pin::new(&mut self.stream).poll_write(cx, buf);
        if let Poll::Ready(Ok(count)) = &done {
            self.flow.written.fetch_add(*count as u64, Relaxed);
        }
        done
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_shutdown(cx)
    }
}

/// Sends one message however long it takes, as long as some of it keeps going out.
async fn sent(socket: &mut Socket, flow: &Flow, text: String) -> bool {
    let mut send = pin!(socket.send(Message::text(text)));
    let (mut written, mut moved) = (flow.written.load(Relaxed), Instant::now());
    loop {
        match tokio::time::timeout(Duration::from_secs(5), &mut send).await {
            Ok(done) => return done.is_ok(),
            Err(_) => {
                let now = flow.written.load(Relaxed);
                if now != written {
                    (written, moved) = (now, Instant::now());
                } else if moved.elapsed() > SILENT {
                    return false;
                }
            }
        }
    }
}

#[derive(Default)]
pub(super) struct Live(Mutex<State>);

#[derive(Default)]
struct State {
    /// Counts connections, so an editor can tell the one it entered on from the next.
    connection: u64,
    outgoing: Option<mpsc::UnboundedSender<String>>,
    running: bool,
    used: Option<Instant>,
}

impl Live {
    fn held(&self) -> std::sync::MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

impl Library {
    /// Passes an editor's messages on and answers which connection took them, or none while there is
    /// no connection. Asking is also what opens one.
    pub(super) fn say(self: &Arc<Self>, version: u64, messages: &[Value]) -> Option<u64> {
        let mut state = self.live.held();
        state.used = Some(Instant::now());
        if !state.running {
            state.running = true;
            let library = self.clone();
            tokio::spawn(async move { library.stay_live(version).await });
        }
        let outgoing = state.outgoing.as_ref()?;
        for message in messages {
            outgoing.send(message.to_string()).ok()?;
        }
        Some(state.connection)
    }

    async fn stay_live(self: Arc<Self>, version: u64) {
        let mut wait = 1;
        loop {
            {
                let mut state = self.live.held();
                let unused = state.used.is_none_or(|used| used.elapsed() > UNUSED);
                if unused || !self.current() {
                    state.running = false;
                    return;
                }
            }
            let lasted = Instant::now();
            if let Err(error) = self.connected(version).await {
                let _ = self.sink.emit(EVENT, json!({ "workspace": self.workspace, "error": error }));
                self.canvases.down(Some(&error));
            }
            wait = if lasted.elapsed() > SILENT { 1 } else { (wait * 2).min(30) };
            tokio::time::sleep(Duration::from_secs(wait)).await;
        }
    }

    /// One connection, from hello to its end. An error is the service's reason for refusing it.
    async fn connected(self: &Arc<Self>, version: u64) -> Result<(), String> {
        let (mut socket, flow) = match tokio::time::timeout(ANSWER, self.dial()).await {
            Ok(Ok(dialed)) => dialed,
            _ => return Ok(()),
        };
        let hello = json!({ "t": "hello", "workspace": self.workspace, "member": self.member, "version": version });
        if socket.send(Message::text(hello.to_string())).await.is_err() {
            return Ok(());
        }
        loop {
            match tokio::time::timeout(ANSWER, socket.next()).await {
                Ok(Some(Ok(Message::Text(text)))) => {
                    let message: Value = serde_json::from_str(&text).unwrap_or_default();
                    if message["t"] == "hello" {
                        break;
                    }
                    return Err(message["message"].as_str().unwrap_or("The workspace refused this.").into());
                }
                Ok(Some(Ok(Message::Ping(_) | Message::Pong(_)))) => {}
                _ => return Ok(()),
            }
        }
        let (outgoing, mut messages) = mpsc::unbounded_channel();
        let connection = {
            let mut state = self.live.held();
            state.connection += 1;
            state.outgoing = Some(outgoing);
            state.connection
        };
        let tell = |up: bool| self.sink.emit(EVENT, json!({ "workspace": self.workspace, "connection": connection, "up": up }));
        let _ = tell(true);
        self.canvases.up();
        let (mut heard, mut beat) = (Instant::now(), Instant::now());
        let mut read = flow.read.load(Relaxed);
        let mut tick = tokio::time::interval(Duration::from_secs(5));
        loop {
            tokio::select! {
                message = socket.next() => {
                    match message {
                        Some(Ok(Message::Text(text))) => match serde_json::from_str(&text) {
                            Ok(message) => self.hear(connection, message),
                            Err(error) => eprintln!("[shared spaces] a message could not be read: {error}"),
                        },
                        Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                        Some(Ok(_)) => {}
                    }
                }
                message = messages.recv() => {
                    let Some(message) = message else { break };
                    if message.len() > LONG && !sent(&mut socket, &flow, json!({ "t": "alive", "sending": message.len() }).to_string()).await {
                        break;
                    }
                    if !sent(&mut socket, &flow, message).await {
                        break;
                    }
                    // Nothing was read meanwhile.
                    heard = Instant::now();
                }
                _ = tick.tick() => {
                    let now = flow.read.load(Relaxed);
                    if now != read {
                        (read, heard) = (now, Instant::now());
                    }
                    if beat.elapsed() > BEAT {
                        beat = Instant::now();
                        if !sent(&mut socket, &flow, json!({ "t": "alive" }).to_string()).await {
                            break;
                        }
                    }
                    let unused = self.live.held().used.is_none_or(|used| used.elapsed() > UNUSED);
                    if heard.elapsed() > SILENT || unused || !self.current() {
                        let _ = socket.close(None).await;
                        break;
                    }
                }
            }
        }
        self.live.held().outgoing = None;
        let _ = tell(false);
        self.canvases.down(None);
        Ok(())
    }

    fn hear(&self, connection: u64, message: Value) {
        if message["t"] == "alive" {
            return;
        }
        // Somebody wrote something, so the lists need not wait for the next look.
        if message["t"] == "head" {
            let revision = message["revision"].as_u64();
            let moved = std::mem::replace(&mut self.held().revision, revision) != revision;
            if moved {
                self.changed();
            }
            return;
        }
        let Some(message) = self.canvases.heard(message) else { return };
        let _ = self.sink.emit(EVENT, json!({ "workspace": self.workspace, "connection": connection, "message": message }));
    }

    /// The edge can turn away this computer's IPv6 address and take its IPv4 one, as `Link::send` allows for.
    async fn dial(&self) -> Result<(Socket, Arc<Flow>), Error> {
        if !self.link.pinned() {
            match self.dial_over(false).await {
                Err(Error::Http(answer)) if answer.status() == StatusCode::FORBIDDEN => {}
                answer => return answer,
            }
        }
        self.dial_over(true).await
    }

    async fn dial_over(&self, ipv4: bool) -> Result<(Socket, Arc<Flow>), Error> {
        let url = self.link.socket("/spaces/live");
        let mut request = url.as_str().into_client_request()?;
        let bearer = format!("Bearer {}", self.link.token).parse().map_err(|_| std::io::Error::other("unusable login"))?;
        request.headers_mut().insert("authorization", bearer);
        let uri = request.uri();
        let secure = uri.scheme_str() == Some("wss");
        let host = uri.host().unwrap_or_default().to_owned();
        let port = uri.port_u16().unwrap_or(if secure { 443 } else { 80 });
        let found: Vec<SocketAddr> = tokio::net::lookup_host((host, port)).await?.filter(|at| !ipv4 || at.is_ipv4()).collect();
        let stream = TcpStream::connect(found.as_slice()).await?;
        // A keystroke is a small packet that must not wait for the next one.
        stream.set_nodelay(true)?;
        let connector = if secure { Some(crate::machines::tls().map_err(std::io::Error::other)?) } else { None };
        let flow = Arc::<Flow>::default();
        let stream = Counted { stream, flow: flow.clone() };
        Ok((tokio_tungstenite::client_async_tls_with_config(request, stream, None, connector).await?.0, flow))
    }
}
