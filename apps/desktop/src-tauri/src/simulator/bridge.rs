//! The app's end of a simulator's video: a WebSocket to the server the session
//! lives on, opened here since the webview is given no server's address or
//! token.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tauri::ipc::{Channel, InvokeResponseBody};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;

use super::engine::Video;

struct Watch {
    /// The page load it belongs to: a reloaded webview never says it left.
    page: String,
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
    page: String,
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
        let mut watches = WATCHES.lock().unwrap();
        watches.retain(|_, w| w.window != window || w.page == page);
        watches.insert(id.clone(), Watch { page, window, input });
    }
    tauri::async_runtime::spawn(async move {
        let last = match relay(&url, hello, typed, &frames).await {
            Ok(()) => json!({ "closed": true }),
            Err(why) => json!({ "err": why }),
        };
        WATCHES.lock().unwrap().remove(&id);
        let _ = frames.send(InvokeResponseBody::Json(last.to_string()));
    });
    Ok(())
}

/// Passes frames one way and input the other until either end leaves.
async fn relay(
    url: &str,
    hello: Value,
    mut typed: mpsc::UnboundedReceiver<String>,
    frames: &Channel<InvokeResponseBody>,
) -> Result<(), String> {
    let (mut socket, size) = super::stream::watch(url, hello).await?;
    let _ = frames.send(InvokeResponseBody::Json(size));
    loop {
        tokio::select! {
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
            }
        }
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
