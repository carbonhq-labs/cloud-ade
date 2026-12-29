//! Reaches the machine behind a hosted Cloud thread. Carbon Cloud hands its
//! owner a private HTTPS address, which takes a cookie on every request, so
//! the app talks to a loopback port here that adds it. The rest of the app
//! then treats the machine as any other server.

use super::{client, session_for};
use crate::cloud::{Forward, Refused};
use serde::Deserialize;
use serde_json::json;
use std::sync::Arc;
use tokio::io::{copy_bidirectional, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinSet;

const CONNECT: &str = "Couldn’t connect to Cloud. Try again.";
const HEAD: usize = 64 * 1024;

#[derive(Deserialize)]
struct Address {
    url: String,
    access: String,
    token: String,
}

#[derive(Deserialize)]
struct Reading {
    state: String,
    address: Option<Address>,
}

#[derive(Clone, Debug, PartialEq)]
struct Target {
    host: String,
    port: u16,
    secure: bool,
    access: String,
}

/// A test Cloud on this computer has no certificate, so a dev build alone may
/// use one. Never where a login is sent.
fn loopback(url: &reqwest::Url) -> bool {
    cfg!(debug_assertions) && url.host_str() == Some("127.0.0.1") && url.port().is_some()
}

fn origin(configured: Option<&str>) -> Option<String> {
    let base = configured?.trim_end_matches('/');
    let url = reqwest::Url::parse(base).ok()?;
    let safe = url.scheme() == "https" || (url.scheme() == "http" && loopback(&url));
    (safe && url.origin().ascii_serialization() == base).then(|| base.to_owned())
}

/// Only the machine provider's own hosts, so an answer can never point the
/// app, and what it sends there, anywhere else.
fn target(address: &Address) -> Option<Target> {
    let url = reqwest::Url::parse(&address.url).ok()?;
    let host = url.host_str()?.to_owned();
    let secure = match url.scheme() {
        "wss" if host.ends_with(".on.boat.dev") && url.port().is_none() => true,
        "ws" if loopback(&url) => false,
        _ => return None,
    };
    let clean = |s: &str| !s.is_empty() && s.len() <= 1024 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.~".contains(&b));
    (clean(&address.access) && clean(&address.token)).then(|| Target {
        port: url.port_or_known_default().unwrap_or(443),
        host,
        secure,
        access: address.access.clone(),
    })
}

/// `thread` is `<workspace>/<project>/<task>`, the task empty until its
/// machine exists.
pub(crate) async fn open(thread: &str) -> Result<Forward, Refused> {
    let ids: Vec<_> = thread.split('/').collect();
    let [workspace, project, task] = ids[..] else { return Err(Refused::Stop(CONNECT.into())) };
    if task.is_empty() {
        return Err(Refused::Stop("Starting on Cloud…".into()));
    }
    let base = origin(option_env!("VITE_CARBON_CLOUD_URL")).ok_or_else(|| Refused::Stop(CONNECT.into()))?;
    let session = session_for(&base).await.map_err(Refused::Stop)?;
    let answer = client()
        .map_err(Refused::Stop)?
        .post(format!("{base}/desktop/read"))
        .bearer_auth(session.as_str())
        .json(&json!({ "workspace": workspace, "project": project, "id": task, "connect": true }))
        .send()
        .await
        .map_err(|_| Refused::Retry(CONNECT.into()))?;
    if answer.status().is_client_error() {
        return Err(Refused::Stop("Cloud refused this thread. Check your plan and sign-in.".into()));
    }
    let reading: Reading = answer.json().await.map_err(|_| Refused::Retry(CONNECT.into()))?;
    if !matches!(reading.state.as_str(), "running" | "starting") {
        return Err(Refused::Stop("This thread’s machine is asleep.".into()));
    }
    let address = reading.address.ok_or_else(|| Refused::Retry("Waiting for the Cloud machine.".into()))?;
    let target = target(&address).ok_or_else(|| Refused::Stop(CONNECT.into()))?;
    serve(target, address.token).await.map_err(Refused::Retry)
}

async fn serve(target: Target, token: String) -> Result<Forward, String> {
    let tls = match target.secure {
        true => Some(crate::machines::tls_config()?),
        false => None,
    };
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.map_err(|_| CONNECT)?;
    let port = listener.local_addr().map_err(|_| CONNECT)?.port();
    // Dropping the set ends the listener, and the connections it holds with it.
    let mut keep = JoinSet::new();
    keep.spawn(async move {
        let target = Arc::new(target);
        let mut open = JoinSet::new();
        loop {
            tokio::select! {
                accepted = listener.accept() => {
                    let Ok((socket, _)) = accepted else { return };
                    let (target, tls) = (target.clone(), tls.clone());
                    open.spawn(async move { let _ = relay(socket, &target, tls).await; });
                }
                Some(_) = open.join_next() => {}
            }
        }
    });
    Ok(Forward { url: format!("ws://127.0.0.1:{port}"), token, _keep: Box::new(keep) })
}

/// The request head with the machine's own host and cookie. Anything but a
/// WebSocket closes after one answer, so no later request goes out unread.
fn rewrite(head: &str, target: &Target) -> Option<String> {
    let mut lines = head.split("\r\n");
    let mut out = format!("{}\r\n", lines.next().filter(|l| l.ends_with(" HTTP/1.1"))?);
    let mut upgrade = false;
    for line in lines.filter(|l| !l.is_empty()) {
        let (name, value) = line.split_once(':')?;
        match name.to_ascii_lowercase().as_str() {
            "host" | "origin" | "cookie" => continue,
            "upgrade" => upgrade = value.trim().eq_ignore_ascii_case("websocket"),
            "connection" if !value.to_ascii_lowercase().contains("upgrade") => continue,
            _ => {}
        }
        out += line;
        out += "\r\n";
    }
    out += &format!("Host: {}\r\nCookie: _port_auth={}\r\n", target.host, target.access);
    if !upgrade {
        out += "Connection: close\r\n";
    }
    Some(out + "\r\n")
}

async fn relay(mut near: TcpStream, target: &Target, tls: Option<Arc<rustls::ClientConfig>>) -> std::io::Result<()> {
    let bad = |why: &str| std::io::Error::other(why.to_owned());
    let mut seen = Vec::new();
    let end = loop {
        if let Some(at) = seen.windows(4).position(|w| w == b"\r\n\r\n") {
            break at + 4;
        }
        if seen.len() > HEAD || near.read_buf(&mut seen).await? == 0 {
            return Err(bad("request"));
        }
    };
    let head = std::str::from_utf8(&seen[..end]).ok().and_then(|h| rewrite(h, target)).ok_or_else(|| bad("request"))?;
    let far = TcpStream::connect((target.host.as_str(), target.port)).await;
    let Ok(far) = far else {
        return near.write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
    };
    far.set_nodelay(true)?;
    near.set_nodelay(true)?;
    match tls {
        Some(config) => {
            let name = rustls::pki_types::ServerName::try_from(target.host.clone()).map_err(|_| bad("host"))?;
            let far = tokio_rustls::TlsConnector::from(config).connect(name, far).await?;
            join(near, far, &head, &seen[end..]).await
        }
        None => join(near, far, &head, &seen[end..]).await,
    }
}

async fn join(mut near: TcpStream, mut far: impl AsyncRead + AsyncWrite + Unpin, head: &str, rest: &[u8]) -> std::io::Result<()> {
    far.write_all(head.as_bytes()).await?;
    far.write_all(rest).await?;
    far.flush().await?;
    copy_bidirectional(&mut near, &mut far).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn address(url: &str, access: &str) -> Address {
        Address { url: url.into(), access: access.into(), token: "ab12".into() }
    }

    #[test]
    fn only_the_machine_providers_hosts() {
        let good = target(&address("wss://amber-fox-7317.on.boat.dev", "t0ken_-")).unwrap();
        assert_eq!((good.host.as_str(), good.port, good.secure), ("amber-fox-7317.on.boat.dev", 443, true));
        for url in [
            "wss://on.boat.dev.evil.test",
            "wss://evil-on.boat.dev",
            "https://amber-fox-7317.on.boat.dev",
            "ws://amber-fox-7317.on.boat.dev",
            "wss://amber-fox-7317.on.boat.dev:22",
            "ws://192.168.1.4:7317",
        ] {
            assert_eq!(target(&address(url, "t")), None, "{url}");
        }
        assert_eq!(target(&address("wss://a.on.boat.dev", "t\r\nX: y")), None);
    }

    #[test]
    fn only_https_or_a_dev_cloud_on_this_computer() {
        assert!(origin(Some("https://cloud.example.org/")).is_some());
        assert_eq!(origin(Some("http://127.0.0.1:4100")).is_some(), cfg!(debug_assertions));
        for url in ["http://cloud.example.org", "https://user@cloud.example.org", "http://localhost.evil.test:80"] {
            assert_eq!(origin(Some(url)), None);
        }
    }

    #[test]
    fn the_machine_sees_its_own_host_and_cookie() {
        let target = target(&address("wss://a.on.boat.dev", "secret")).unwrap();
        let sent = rewrite("GET /file?path=x HTTP/1.1\r\nhost: 127.0.0.1:9\r\nOrigin: tauri://localhost\r\nCookie: a=b\r\nConnection: keep-alive\r\nRange: bytes=0-\r\n\r\n", &target).unwrap();
        assert_eq!(sent, "GET /file?path=x HTTP/1.1\r\nRange: bytes=0-\r\nHost: a.on.boat.dev\r\nCookie: _port_auth=secret\r\nConnection: close\r\n\r\n");
        let socket = rewrite("GET / HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n", &target).unwrap();
        assert!(socket.contains("Connection: Upgrade\r\n") && !socket.contains("close"));
        assert!(rewrite("nonsense\r\n\r\n", &target).is_none());
    }

    #[tokio::test]
    async fn a_body_crosses_whole_and_dropping_the_forward_closes_the_port() {
        let machine = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = machine.local_addr().unwrap().port();
        let served = tokio::spawn(async move {
            let (mut socket, _) = machine.accept().await.unwrap();
            let mut seen = Vec::new();
            while !seen.ends_with(b"the end") {
                assert!(socket.read_buf(&mut seen).await.unwrap() > 0);
            }
            socket.write_all(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\ngot it").await.unwrap();
            seen
        });
        let to = target(&address(&format!("ws://127.0.0.1:{port}"), "secret")).unwrap();
        let forward = serve(to, "token".into()).await.unwrap();
        let near = forward.url.strip_prefix("ws://").unwrap().to_owned();
        let mut body = vec![b'x'; 1_000_000];
        body.extend_from_slice(b"the end");
        let _ = rustls::crypto::ring::default_provider().install_default();
        let answer = reqwest::Client::builder().no_proxy().build().unwrap().post(format!("http://{near}/upload")).body(body).send().await.unwrap();
        assert_eq!(answer.text().await.unwrap(), "got it");
        let seen = served.await.unwrap();
        assert!(seen.len() > 1_000_000 && String::from_utf8_lossy(&seen[..400]).contains("_port_auth=secret"));
        drop(forward);
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        assert!(TcpStream::connect(near).await.is_err());
    }
}
