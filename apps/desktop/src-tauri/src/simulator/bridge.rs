//! The app's end of a simulator's video: a WebSocket to the server the session
//! lives on, opened here since the webview is given no server's address or
//! token.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::Instant;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tauri::ipc::{Channel, InvokeResponseBody};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;

use super::engine::Video;

struct Watch {
    window: String,
    input: mpsc::UnboundedSender<String>,
}

static WATCHES: LazyLock<Mutex<HashMap<String, Watch>>> = LazyLock::new(Mutex::default);

/// Opens a session's simulator. `frames` gets its screen's size as JSON, or
/// `{"err"}`, then each frame as the server framed it, and `{"closed": true}`
/// at the end. Not `async`, so it is on record before the `simulator_unwatch`
/// of a tab opened and left at once.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn simulator_watch(
    window: tauri::Window,
    id: String,
    server: String,
    session_id: String,
    video: Video,
    frames: Channel<InvokeResponseBody>,
) -> Result<(), String> {
    let (url, token) = crate::servers::live(&server)?;
    let far = server != crate::servers::LOCAL;
    let hello = json!({ "token": token, "session": session_id, "video": video, "far": far });
    let (input, typed) = mpsc::unbounded_channel::<String>();
    {
        let window = window.label().to_string();
        WATCHES.lock().unwrap().insert(id.clone(), Watch { window, input });
    }
    tauri::async_runtime::spawn(async move {
        let last = match relay(&url, hello, far, typed, &frames).await {
            Ok(()) => json!({ "closed": true }),
            Err(why) => json!({ "err": why }),
        };
        WATCHES.lock().unwrap().remove(&id);
        let _ = frames.send(InvokeResponseBody::Json(last.to_string()));
    });
    Ok(())
}

/// Ends a window's viewers as it loads another page: a reloaded one never says
/// it left, and its video would keep the simulator on.
pub fn page_left(window: &str) {
    WATCHES.lock().unwrap().retain(|_, watch| watch.window != window);
}

/// Passes frames one way and input the other until either end leaves. Over a
/// network it also asks for a sign of life: a Mac that slept or changed
/// networks holds a socket that never ends and never speaks again.
async fn relay(
    url: &str,
    hello: Value,
    far: bool,
    mut typed: mpsc::UnboundedReceiver<String>,
    frames: &Channel<InvokeResponseBody>,
) -> Result<(), String> {
    let (mut socket, size) = super::stream::watch(url, hello).await?;
    let _ = frames.send(InvokeResponseBody::Json(size));
    let mut ping = tokio::time::interval(crate::servers::PING);
    let mut heard = Instant::now();
    loop {
        tokio::select! {
            _ = ping.tick(), if far => {
                if heard.elapsed() > crate::servers::SILENCE || socket.send(Message::Ping(Default::default())).await.is_err() {
                    break;
                }
                continue;
            }
            frame = socket.next() => match frame {
                Some(Ok(Message::Binary(bytes))) => {
                    if frames.send(InvokeResponseBody::Raw(bytes.to_vec())).is_err() {
                        break;
                    }
                }
                Some(Ok(Message::Text(size))) => {
                    let _ = frames.send(InvokeResponseBody::Json(size.to_string()));
                }
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                _ => break,
            },
            // `None` once `simulator_unwatch` has dropped the sender.
            ask = typed.recv() => {
                let Some(ask) = ask else { break };
                if socket.send(Message::text(ask)).await.is_err() {
                    break;
                }
                continue;
            }
        }
        heard = Instant::now();
    }
    let _ = socket.close(None).await;
    Ok(())
}

/// One touch, key or button for a simulator being watched, as JSON.
#[tauri::command]
pub fn simulator_input(id: String, input: String) {
    if let Some(watch) = WATCHES.lock().unwrap().get(&id) {
        let _ = watch.input.send(input);
    }
}

#[tauri::command]
pub fn simulator_unwatch(id: String) {
    WATCHES.lock().unwrap().remove(&id);
}
