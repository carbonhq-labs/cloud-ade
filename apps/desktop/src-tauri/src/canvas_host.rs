//! Runs `carbon-canvas`, the process that serves Design's editor for the canvases open on this
//! machine, and passes requests to it. It is started by the first canvas and ends with this server.
//!
//! A JSON object a line on its stdin and stdout; see `apps/canvas/crates/carbon-canvas`.

use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, LazyLock, Mutex as StdMutex, PoisonError,
    },
};

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    sync::{mpsc, oneshot, Mutex},
};

use crate::{canvas_library as library, sink::Sink, store};

/// Where the editor of an open canvas is, and what it takes to be let in.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Opened {
    /// The canvas's file as `canvas_file` events name it.
    #[serde(default)]
    pub(crate) path: PathBuf,
    pub(crate) design: String,
    pub(crate) port: u16,
    pub(crate) token: String,
}

type Waiting = Arc<StdMutex<Option<HashMap<u64, oneshot::Sender<Value>>>>>;

struct Running {
    lines: mpsc::UnboundedSender<String>,
    /// `None` once the process is gone, so nobody waits for an answer that cannot come.
    waiting: Waiting,
}

static RUNNING: Mutex<Option<Running>> = Mutex::const_new(None);
/// Held while a canvas's file moves, so one is never opened at a path it is about to leave.
pub(crate) static MOVING: tokio::sync::RwLock<()> = tokio::sync::RwLock::const_new(());
static NEXT: AtomicU64 = AtomicU64::new(1);
/// The ports of canvases opened since the process started. Nothing else may be reached through here.
static PORTS: LazyLock<StdMutex<HashSet<u16>>> = LazyLock::new(Default::default);

fn held<T>(mutex: &StdMutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Whether an open canvas is served on this port.
pub(crate) fn serves(port: u16) -> bool {
    held(&PORTS).contains(&port)
}

/// The program, beside this one in a release and in the canvas workspace in a checkout.
fn program() -> Result<PathBuf> {
    if let Some(path) = std::env::var_os("CARBON_CANVAS_BIN") {
        return Ok(path.into());
    }
    let name = format!("carbon-canvas{}", std::env::consts::EXE_SUFFIX);
    let exe = std::env::current_exe().ok();
    // Windows keeps the headless server one folder below the app.
    let beside = exe.iter().flat_map(|exe| exe.ancestors().skip(1).take(2)).map(|dir| dir.join(&name));
    let checkout = cfg!(debug_assertions).then(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../../canvas/target"));
    checkout
        .iter()
        .flat_map(|target| ["release", "debug"].map(|profile| target.join(profile).join(&name)))
        .chain(beside)
        .filter_map(|path| Some((path.metadata().ok()?.modified().ok()?, path)))
        .max()
        .map(|(_, path)| path)
        .context("Carbon's canvas editor is missing from this installation. Reinstall or update Carbon on this machine.")
}

async fn start(sink: &Sink) -> Result<Running> {
    let home = store::get_home_app_dir().await?.join("canvas");
    let mut command = crate::binpath::command(program()?);
    command
        .arg(format!("--home={}", home.display()))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped());
    // In a group of its own and never killed: its stdin closing, however this server ends, lets it save first.
    #[cfg(unix)]
    {
        crate::local_servers::own_files_only(&mut command);
        command.process_group(0);
    }
    let mut child = command.spawn().context("Carbon's canvas editor could not be started")?;
    let mut stdin = child.stdin.take().context("no stdin")?;
    let stdout = child.stdout.take().context("no stdout")?;
    let (lines, mut queued) = mpsc::unbounded_channel::<String>();
    let waiting: Waiting = Arc::new(StdMutex::new(Some(HashMap::new())));
    tokio::spawn(async move {
        while let Some(mut line) = queued.recv().await {
            line.push('\n');
            if stdin.write_all(line.as_bytes()).await.is_err() {
                break;
            }
        }
    });
    let (answers, sink) = (waiting.clone(), sink.clone());
    tokio::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let Ok(said) = serde_json::from_str::<Value>(&line) else { continue };
            match said["id"].as_u64() {
                Some(id) => {
                    let asked = held(&answers).as_mut().and_then(|w| w.remove(&id));
                    if let Some(asked) = asked {
                        let _ = asked.send(said);
                    }
                }
                None => {
                    let _ = sink.emit("canvas_file", &said);
                }
            }
        }
        held(&answers).take();
        held(&PORTS).clear();
        let _ = child.wait().await;
        let _ = sink.emit("canvas_file", json!({ "event": "closed" }));
    });
    Ok(Running { lines, waiting })
}

/// Sends one request and waits for its answer, starting the process where none runs.
async fn ask(mut request: Value, sink: &Sink) -> Result<Value> {
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    request["id"] = id.into();
    let answer = {
        let mut running = RUNNING.lock().await;
        if running.as_ref().is_none_or(|r| held(&r.waiting).is_none()) {
            *running = Some(start(sink).await?);
        }
        let running = running.as_ref().expect("just started");
        let (tx, rx) = oneshot::channel();
        held(&running.waiting).as_mut().context("Carbon's canvas editor stopped while it started")?.insert(id, tx);
        running.lines.send(request.to_string())?;
        rx
    };
    let mut said = answer.await.context("Carbon's canvas editor stopped. Try again.")?;
    if let Some(error) = said["error"].as_str() {
        bail!("{error}");
    }
    if said["legacy"] == true {
        return Ok(json!({ "legacy": true }));
    }
    Ok(said["ok"].take())
}


async fn convert(raw: String) -> Result<Value> {
    tokio::task::spawn_blocking(move || crate::canvas_convert::convert(&raw)).await?
}

/// Sends a request about a canvas file, with its conversion where it is one from before Design.
async fn ask_of(path: &Path, mut request: Value, sink: &Sink) -> Result<Value> {
    request["path"] = json!(path);
    let answer = ask(request.clone(), sink).await?;
    if answer["legacy"] != true {
        return Ok(answer);
    }
    request["converted"] = convert(tokio::fs::read_to_string(path).await?).await?;
    ask(request, sink).await
}

/// Opens a canvas file. One from before Design changes on disk at the first edit, not here.
async fn open_path(path: PathBuf, sink: &Sink) -> Result<Opened> {
    let mut opened: Opened = serde_json::from_value(ask_of(&path, json!({ "do": "open" }), sink).await?)?;
    held(&PORTS).insert(opened.port);
    opened.path = path;
    Ok(opened)
}

async fn open_file(project: &str, folder: &str, name: &str, archived: bool, sink: &Sink) -> Result<Opened> {
    let _still = MOVING.read().await;
    open_path(library::document_path(&library::document_root(project.to_owned()).await?, folder, name, archived)?, sink).await
}

/// Opens a canvas of an attached project, or answers where the open one is.
pub(crate) async fn open(project_path: String, folder: String, name: String, archived: bool, sink: &Sink) -> Result<Opened, crate::Fail> {
    Ok(open_file(&project_path, &folder, &name, archived, sink).await?)
}

/// Saves a canvas and closes it, before its file is moved. Nothing to do for one that is not open.
pub(crate) async fn close(path: &Path, sink: &Sink) -> Result<()> {
    if RUNNING.lock().await.as_ref().is_some_and(|r| held(&r.waiting).is_some()) {
        ask(json!({ "do": "close", "path": path }), sink).await?;
    }
    Ok(())
}

/// Runs one of Design's agent tools on a canvas and saves what it changed.
pub(crate) async fn tool(project: &str, folder: &str, canvas: &str, session: &str, name: &str, arguments: Value, sink: &Sink) -> Result<Value> {
    let Opened { path, .. } = open_file(project, folder, canvas, false, sink).await?;
    ask(json!({ "do": "tool", "path": path, "session": session, "client": "Carbon", "name": name, "arguments": arguments }), sink).await
}

/// One at a time, so a library of many canvases leaves the rest of the machine to its work.
static DRAWING: Mutex<()> = Mutex::const_new(());

/// A small picture of a canvas as a `data:` address, or nothing for one that shows nothing. Kept
/// until the file changes.
pub(crate) async fn thumbnail(project_path: String, folder: String, name: String, archived: bool, sink: &Sink) -> Result<Option<String>, crate::Fail> {
    let _still = MOVING.read().await;
    let path = library::document_path(&library::document_root(project_path).await?, &folder, &name, archived)?;
    Ok(draw(&path, sink).await?)
}

fn drawn_name(path: &Path) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(path.as_os_str().as_encoded_bytes()).iter().take(12).map(|byte| format!("{byte:02x}")).collect()
}

/// Deletes the pictures drawn of the canvases in a folder that is about to go.
pub(crate) async fn forget_drawn(folder: &Path) {
    let Ok(home) = store::get_home_app_dir().await else { return };
    let _turn = DRAWING.lock().await;
    let mut gone = HashSet::new();
    if let Ok(mut files) = tokio::fs::read_dir(folder).await {
        while let Ok(Some(entry)) = files.next_entry().await {
            gone.insert(drawn_name(&entry.path()));
        }
    }
    if gone.is_empty() {
        return;
    }
    let Ok(mut drawn) = tokio::fs::read_dir(home.join("canvas/thumbnails")).await else { return };
    while let Ok(Some(entry)) = drawn.next_entry().await {
        if entry.file_name().to_string_lossy().split(['-', '.']).next().is_some_and(|own| gone.contains(own)) {
            let _ = tokio::fs::remove_file(entry.path()).await;
        }
    }
}

/// The picture of the canvas in this file, the way `thumbnail` answers it.
pub(crate) async fn draw(path: &Path, sink: &Sink) -> Result<Option<String>> {
    use base64::Engine;
    let home = store::get_home_app_dir().await?.join("canvas/thumbnails");
    let own = drawn_name(path);
    let picture = {
        let _turn = DRAWING.lock().await;
        // An edit still on its way to the file is one the reader has seen on the board.
        flush(path, sink).await?;
        let meta = tokio::fs::metadata(path).await?;
        let changed = meta.modified()?.duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis();
        let kept = home.join(format!("{own}-{changed}-{}.png", meta.len()));
        match tokio::fs::read(&kept).await {
            Ok(bytes) => bytes,
            Err(_) => {
                tokio::fs::create_dir_all(&home).await?;
                let fresh = home.join(format!("{own}.part"));
                ask_of(path, json!({ "do": "thumbnail", "to": fresh }), sink).await?;
                let mut old = tokio::fs::read_dir(&home).await?;
                while let Some(entry) = old.next_entry().await? {
                    if entry.file_name().to_string_lossy().starts_with(&format!("{own}-")) {
                        let _ = tokio::fs::remove_file(entry.path()).await;
                    }
                }
                tokio::fs::rename(&fresh, &kept).await?;
                tokio::fs::read(&kept).await?
            }
        }
    };
    Ok((!picture.is_empty()).then(|| format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(picture))))
}

/// The bytes of a canvas's file, with what its editor has not written yet.
pub(crate) async fn text(project_path: String, folder: String, name: String, sink: &Sink) -> Result<String, crate::Fail> {
    let _still = MOVING.read().await;
    let path = library::document_path(&library::document_root(project_path).await?, &folder, &name, false)?;
    flush(&path, sink).await?;
    Ok(tokio::fs::read_to_string(path).await.context("The canvas could not be read")?)
}

async fn flush(path: &Path, sink: &Sink) -> Result<()> {
    if RUNNING.lock().await.as_ref().is_some_and(|r| held(&r.waiting).is_some()) {
        ask(json!({ "do": "flush", "path": path }), sink).await?;
    }
    Ok(())
}

/// Canvases shared in a Carbon Cloud workspace. The service keeps the text; this machine edits a
/// copy of it, beside the text both last agreed on, and joins the two when they part.
pub(crate) mod shared {
    use super::*;

    static SYNCING: Mutex<()> = Mutex::const_new(());

    async fn home(id: &str) -> Result<PathBuf> {
        if id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
            bail!("Unknown shared canvas");
        }
        Ok(store::get_home_app_dir().await?.join("canvas/shared").join(id))
    }

    /// Any version of a canvas in Design's form.
    pub(crate) async fn current(text: &str) -> Result<String> {
        let old = serde_json::from_str::<Value>(text).is_ok_and(|v| v.get("document").is_none() && v["elements"].is_array());
        Ok(if old { convert(text.to_owned()).await?.to_string() } else { text.to_owned() })
    }

    /// Whether the copy already has everything the service holds: only this side has changed since
    /// they last agreed, or both hold the same text.
    fn keeps(ours: &str, agreed: Option<&str>, theirs: &str) -> bool {
        ours == theirs || agreed == Some(theirs)
    }

    /// Takes what the service holds into the copy, and answers with the copy.
    async fn take(id: &str, theirs: &str, sink: &Sink) -> Result<(PathBuf, String)> {
        let home = home(id).await?;
        tokio::fs::create_dir_all(&home).await?;
        let (copy, agreed) = (home.join("Canvas.canvas.json"), home.join("agreed.json"));
        flush(&copy, sink).await?;
        let (ours, base) = (tokio::fs::read_to_string(&copy).await.ok(), tokio::fs::read_to_string(&agreed).await.ok());
        let joined = match (ours, base) {
            (Some(ours), base) if keeps(&ours, base.as_deref(), theirs) => ours,
            (Some(ours), Some(base)) if base != ours => {
                let request = json!({ "do": "join", "base": current(&base).await?, "ours": current(&ours).await?, "theirs": current(theirs).await? });
                let joined = ask(request, sink).await?;
                let joined = joined["content"].as_str().context("The shared canvas could not be joined")?;
                store::write_atomic(&copy, joined).await?;
                joined.to_owned()
            }
            _ => {
                store::write_atomic(&copy, theirs).await?;
                theirs.to_owned()
            }
        };
        store::write_atomic(&agreed, theirs).await?;
        Ok((copy, joined))
    }

    /// Opens the copy of a shared canvas, given what the service holds now.
    pub(crate) async fn open(id: String, body: String, sink: &Sink) -> Result<Opened, crate::Fail> {
        let _turn = SYNCING.lock().await;
        let (copy, _) = take(&id, &body, sink).await?;
        Ok(open_path(copy, sink).await?)
    }

    /// Joins what the service holds now with the copy, and answers with what it should hold next.
    pub(crate) async fn sync(id: String, body: String, sink: &Sink) -> Result<String, crate::Fail> {
        let _turn = SYNCING.lock().await;
        Ok(take(&id, &body, sink).await?.1)
    }

    /// Every copy here, and whether it holds work the service has not taken.
    async fn copies(sink: &Sink) -> Vec<(PathBuf, bool)> {
        let Ok(home) = store::get_home_app_dir().await else { return vec![] };
        let Ok(mut entries) = tokio::fs::read_dir(home.join("canvas/shared")).await else { return vec![] };
        let mut found = Vec::new();
        while let Ok(Some(entry)) = entries.next_entry().await {
            let folder = entry.path();
            if !folder.is_dir() {
                continue;
            }
            let copy = folder.join("Canvas.canvas.json");
            let _ = flush(&copy, sink).await;
            let (ours, agreed) = (tokio::fs::read(&copy).await.ok(), tokio::fs::read(folder.join("agreed.json")).await.ok());
            found.push((folder, ours.is_some() && ours != agreed));
        }
        found
    }

    /// The canvases with edits that never reached the service, such as those made offline.
    pub(crate) async fn unsent(sink: &Sink) -> Result<Vec<String>, crate::Fail> {
        let _turn = SYNCING.lock().await;
        let waiting = copies(sink).await.into_iter().filter(|(_, unsent)| *unsent);
        Ok(waiting.filter_map(|(folder, _)| Some(folder.file_name()?.to_str()?.to_owned())).collect())
    }

    /// Removes the copies the service has all of.
    pub(crate) async fn forget_sent(sink: &Sink) {
        let _turn = SYNCING.lock().await;
        for (folder, unsent) in copies(sink).await {
            if !unsent {
                let _ = tokio::fs::remove_dir_all(folder).await;
            }
        }
    }

    /// Edits waiting to be sent belong to who made them, so nobody else signing in here finds them.
    pub(crate) async fn belong_to(member: &str) -> Result<()> {
        let _turn = SYNCING.lock().await;
        let shared = store::get_home_app_dir().await?.join("canvas/shared");
        let owner = shared.join("member");
        let before = tokio::fs::read_to_string(&owner).await.ok();
        if before.as_deref() != Some(member) {
            if before.is_some() {
                tokio::fs::remove_dir_all(&shared).await?;
            }
            tokio::fs::create_dir_all(&shared).await?;
            store::write_atomic(&owner, member).await?;
        }
        Ok(())
    }

    /// Notes what the service has just taken, so the next join starts there.
    pub(crate) async fn agreed(id: String, body: String) -> Result<(), crate::Fail> {
        let _turn = SYNCING.lock().await;
        Ok(store::write_atomic(&home(&id).await?.join("agreed.json"), body).await?)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn work_the_service_has_not_seen_is_never_replaced() {
            assert!(keeps("mine", Some("old"), "old"));
            assert!(keeps("same", Some("old"), "same"));
            assert!(!keeps("old", Some("old"), "theirs"));
            assert!(!keeps("mine", Some("old"), "theirs"));
        }

        #[tokio::test]
        async fn an_id_cannot_leave_the_shared_folder() {
            for id in ["", "..", "a/b", "../../sessions"] {
                assert!(home(id).await.is_err(), "{id}");
            }
        }

        #[tokio::test]
        async fn a_canvas_from_before_joins_in_the_new_form() {
            let new = r#"{"version":1,"document":{}}"#;
            assert_eq!(current(new).await.unwrap(), new);
            assert!(current(r#"{"version":1,"elements":[]}"#).await.unwrap().contains(r#""document""#));
        }
    }
}

/// The agent tools a canvas takes, with their fields.
pub(crate) async fn tools(sink: &Sink) -> Result<Value> {
    ask(json!({ "do": "tools" }), sink).await
}

/// Lets the process save and end. Its stdin closing is what tells it to.
pub(crate) async fn stop() {
    let Some(running) = RUNNING.lock().await.take() else { return };
    let waiting = running.waiting.clone();
    drop(running);
    for _ in 0..50 {
        if held(&waiting).is_none() {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
}

/// Requests to an open canvas's editor from Carbon on another machine:
/// `/canvas-editor/<port>/…` with the server's token in a header of its own, since the page
/// inside sends the canvas's in `Authorization`.
#[cfg(any(feature = "serve", feature = "desktop"))]
pub(crate) mod route {
    use super::*;
    use http_body_util::{combinators::BoxBody, BodyExt, Full};
    use hyper::{
        body::{Bytes, Incoming},
        header::{HeaderValue, HOST, ORIGIN, REFERER},
        Request, Response, StatusCode,
    };
    use hyper_util::rt::TokioIo;
    use tokio::net::TcpStream;

    pub(crate) const PREFIX: &str = "/canvas-editor/";
    pub(crate) const TOKEN: &str = "x-carbon-token";
    type Body = BoxBody<Bytes, hyper::Error>;

    /// Whether a request line is for this route.
    pub(crate) fn is_route(line: &str) -> bool {
        line.split(' ').nth(1).is_some_and(|target| target.starts_with(PREFIX))
    }

    fn plain(status: StatusCode, text: &str) -> Response<Body> {
        let mut res = Response::new(Full::new(Bytes::from(text.to_owned())).map_err(|never| match never {}).boxed());
        *res.status_mut() = status;
        res
    }

    /// Serves one request and closes, so a pooled client never sends another route down it.
    pub(crate) async fn serve(stream: TcpStream, token: Arc<str>) {
        let service = hyper::service::service_fn(move |req: Request<Incoming>| {
            let token = token.clone();
            async move { Ok::<_, hyper::Error>(forward(req, &token).await) }
        });
        let _ = hyper::server::conn::http1::Builder::new().keep_alive(false).serve_connection(TokioIo::new(stream), service).await;
    }

    async fn forward(mut req: Request<Incoming>, token: &str) -> Response<Body> {
        let given = req.headers_mut().remove(TOKEN);
        if !crate::serve::same_token(given.as_ref().and_then(|v| v.to_str().ok()).unwrap_or_default(), token) {
            return plain(StatusCode::UNAUTHORIZED, "");
        }
        let target = req.uri().path_and_query().map(|p| p.as_str()).unwrap_or_default();
        let Some((port, path)) = target.strip_prefix(PREFIX).and_then(|rest| rest.split_once('/')) else {
            return plain(StatusCode::NOT_FOUND, "");
        };
        let Some(port) = port.parse::<u16>().ok().filter(|p| serves(*p)) else {
            return plain(StatusCode::NOT_FOUND, "This canvas is not open.");
        };
        let Ok(uri) = format!("/{path}").parse() else { return plain(StatusCode::BAD_REQUEST, "") };
        *req.uri_mut() = uri;
        let loopback = format!("127.0.0.1:{port}");
        let headers = req.headers_mut();
        headers.remove(REFERER);
        if headers.remove(ORIGIN).is_some() {
            headers.insert(ORIGIN, HeaderValue::from_str(&format!("http://{loopback}")).expect("ascii"));
        }
        headers.insert(HOST, HeaderValue::from_str(&loopback).expect("ascii"));
        let upstream = match TcpStream::connect(("127.0.0.1", port)).await {
            Ok(upstream) => upstream,
            Err(e) => return plain(StatusCode::BAD_GATEWAY, &e.to_string()),
        };
        let Ok((mut sender, conn)) = hyper::client::conn::http1::handshake(TokioIo::new(upstream)).await else {
            return plain(StatusCode::BAD_GATEWAY, "");
        };
        tokio::spawn(conn);
        match sender.send_request(req).await {
            Ok(res) => res.map(|body| body.boxed()),
            Err(e) => plain(StatusCode::BAD_GATEWAY, &e.to_string()),
        }
    }
}

/// The app's end of [`route`]: an address on this machine for a canvas on another one, since the
/// web view gives the editor a graphics device only on a loopback page.
#[cfg(feature = "desktop")]
pub(crate) mod remote {
    use super::*;
    use futures_util::TryStreamExt;
    use http_body_util::{combinators::BoxBody, BodyExt, Full, Limited, StreamBody};
    use hyper::{
        body::{Bytes, Frame, Incoming},
        header::{CONNECTION, CONTENT_LENGTH, HOST, ORIGIN, TRANSFER_ENCODING},
        Request, Response, StatusCode,
    };
    use hyper_util::rt::TokioIo;
    use tokio::net::TcpListener;

    /// Larger than any picture or font the editor takes.
    const MOST: usize = 128 << 20;
    type Body = BoxBody<Bytes, std::io::Error>;

    static LISTENING: LazyLock<Mutex<HashMap<(String, u16), u16>>> = LazyLock::new(Default::default);

    fn plain(status: StatusCode, text: &str) -> Response<Body> {
        let mut res = Response::new(Full::new(Bytes::from(text.to_owned())).map_err(|never| match never {}).boxed());
        *res.status_mut() = status;
        res
    }

    /// The port on this machine that reaches a canvas `server` serves on `port`.
    #[tauri::command]
    pub async fn canvas_editor_port(server: String, port: u16) -> Result<u16, String> {
        if server == "local" {
            return Ok(port);
        }
        let mut listening = LISTENING.lock().await;
        if let Some(here) = listening.get(&(server.clone(), port)) {
            return Ok(*here);
        }
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.map_err(|e| e.to_string())?;
        let here = listener.local_addr().map_err(|e| e.to_string())?.port();
        listening.insert((server.clone(), port), here);
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let server = server.clone();
                tokio::spawn(async move {
                    let service = hyper::service::service_fn(move |req| {
                        let server = server.clone();
                        async move { Ok::<_, std::convert::Infallible>(forward(req, &server, port, here).await) }
                    });
                    let _ = hyper::server::conn::http1::Builder::new().serve_connection(TokioIo::new(stream), service).await;
                });
            }
        });
        Ok(here)
    }

    async fn forward(req: Request<Incoming>, server: &str, port: u16, here: u16) -> Response<Body> {
        // Another site's page can name this address; only the editor's own page carries these.
        let own = format!("127.0.0.1:{here}");
        let text = |name| req.headers().get(name).map(|v| v.to_str().unwrap_or_default().to_owned());
        if text(HOST).as_deref() != Some(&own) || text(ORIGIN).is_some_and(|o| o != format!("http://{own}")) {
            return plain(StatusCode::FORBIDDEN, "");
        }
        let (base, token) = match crate::servers::http_base(server) {
            Ok(found) => found,
            Err(e) => return plain(StatusCode::BAD_GATEWAY, &e),
        };
        let path = req.uri().path_and_query().map(|p| p.as_str()).unwrap_or("/").to_owned();
        let (parts, body) = req.into_parts();
        let Ok(body) = Limited::new(body, MOST).collect().await else {
            return plain(StatusCode::PAYLOAD_TOO_LARGE, "");
        };
        let mut headers = parts.headers;
        for name in [HOST, CONNECTION, CONTENT_LENGTH, TRANSFER_ENCODING] {
            headers.remove(name);
        }
        let sent = crate::http()
            .request(parts.method, format!("{}{}{port}{path}", base.trim_end_matches('/'), route::PREFIX))
            .headers(headers)
            .header(route::TOKEN, token)
            .body(body.to_bytes())
            .send()
            .await;
        let answer = match sent {
            Ok(answer) => answer,
            Err(e) => return plain(StatusCode::BAD_GATEWAY, &e.to_string()),
        };
        let mut res = Response::builder().status(answer.status());
        for (name, value) in answer.headers() {
            if ![CONNECTION, TRANSFER_ENCODING].contains(name) {
                res = res.header(name, value);
            }
        }
        let body = StreamBody::new(answer.bytes_stream().map_ok(Frame::data).map_err(std::io::Error::other));
        res.body(BodyExt::boxed(body)).unwrap_or_else(|e| plain(StatusCode::BAD_GATEWAY, &e.to_string()))
    }
}
