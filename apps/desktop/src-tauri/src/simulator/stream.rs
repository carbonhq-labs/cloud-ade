//! A simulator's picture and its controls, over a WebSocket of its own
//! (`GET /simulator`). Apart from the app's main connection, where video would
//! hold every reply behind it.

use anyhow::Result;
use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::net::TcpStream;
use tokio::sync::broadcast::error::RecvError;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

use super::engine::{Video, DELTA, KEY};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Hello {
    #[serde(default)]
    token: String,
    session: String,
    video: Video,
    /// Over a network rather than on this Mac, so a smaller picture.
    #[serde(default)]
    far: bool,
}

type Write = SplitSink<WebSocketStream<TcpStream>, Message>;

/// Sends one viewer its video until either side leaves. Opens the simulator
/// where it is off: a viewer connecting is what "show it" means.
pub async fn serve(mut write: Write, mut read: SplitStream<WebSocketStream<TcpStream>>, hello: &str, token: &str) -> Result<()> {
    let hello: Hello = match serde_json::from_str::<Hello>(hello) {
        Ok(hello) if crate::serve::same_token(&hello.token, token) => hello,
        _ => return refuse(write, "wrong token").await,
    };
    let owner = match super::owner(&hello.session).await {
        Ok(owner) => owner,
        Err(why) => return refuse(write, &why).await,
    };
    let (sim, engine) = match super::open(&owner).await {
        Ok(opened) => opened,
        Err(why) => return refuse(write, &why).await,
    };
    let mut viewer = engine.watch(hello.video, hello.far);
    let mut screen = engine.screen.subscribe();
    let mut gone = engine.gone.subscribe();
    let size = |(width, height): (u32, u32)| Message::text(json!({ "width": width, "height": height }).to_string());
    let first = *screen.borrow_and_update();
    write.send(size(first)).await?;

    let input = async {
        while let Some(Ok(frame)) = read.next().await {
            match frame {
                Message::Text(text) => {
                    let ask: Value = serde_json::from_str(&text).unwrap_or_default();
                    handle(&sim, &engine, ask).await;
                }
                Message::Close(_) => break,
                _ => {}
            }
        }
    };
    let output = async {
        // A viewer that fell behind has lost frames the next ones build on, so
        // it waits for a whole picture.
        let mut whole = hello.video == Video::H264;
        loop {
            let frame = tokio::select! {
                frame = viewer.frames.recv() => match frame {
                    Ok(frame) => frame,
                    Err(RecvError::Lagged(_)) => {
                        whole = hello.video == Video::H264;
                        engine.tell(json!({ "op": "keyframe" }));
                        continue;
                    }
                    Err(RecvError::Closed) => break,
                },
                Ok(()) = screen.changed() => {
                    let now = *screen.borrow_and_update();
                    write.send(size(now)).await?;
                    continue;
                }
                () = async { drop(gone.wait_for(|gone| *gone).await) } => break,
            };
            // Another viewer's kind of picture.
            if (frame[0] == JPEG) != (hello.video == Video::Jpeg) {
                continue;
            }
            match frame[0] {
                KEY => whole = false,
                DELTA if whole => continue,
                _ => {}
            }
            write.send(Message::binary(frame.to_vec())).await?;
        }
        Ok::<_, anyhow::Error>(())
    };
    let ended = tokio::select! {
        () = input => Ok(()),
        ended = output => ended,
    };
    let _ = write.close().await;
    ended
}

const JPEG: u8 = 4;

/// The other end, for the app: connects to a server's simulator and answers
/// the socket with the screen's size, which comes first. A boot is waited out,
/// so this can take most of a minute.
#[cfg(feature = "desktop")]
pub async fn watch(url: &str, hello: Value) -> Result<(crate::machines::Socket, String), String> {
    let url = format!("{}/simulator", url.trim_end_matches('/'));
    let mut socket = crate::machines::dial(&url).await?;
    socket.send(Message::text(hello.to_string())).await.map_err(|e| e.to_string())?;
    loop {
        match socket.next().await {
            Some(Ok(Message::Text(text))) => {
                let frame: Value = serde_json::from_str(&text).unwrap_or_default();
                return match frame["err"].as_str() {
                    Some(why) => Err(why.to_string()),
                    None => Ok((socket, text.to_string())),
                };
            }
            Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
            Some(Err(e)) => return Err(e.to_string()),
            _ => return Err("The connection to the simulator closed.".into()),
        }
    }
}

async fn refuse(mut write: Write, why: &str) -> Result<()> {
    write.send(Message::text(json!({ "err": why }).to_string())).await?;
    write.close().await?;
    Ok(())
}

/// One thing the reader did. Only what a hand on the device could do: the
/// engine's other requests are not for a viewer.
async fn handle(sim: &super::Sim, engine: &super::Engine, mut ask: Value) {
    match ask["op"].as_str() {
        Some("touch" | "scroll" | "key" | "keyboard" | "keyframe") => {
            if let Some(ask) = ask.as_object_mut() {
                ask.remove("id");
            }
            engine.tell(ask);
        }
        Some("button") => {
            if let Err(why) = super::act::press(engine, ask["name"].as_str().unwrap_or_default()).await {
                eprintln!("[simulator] {why}");
            }
        }
        Some("rotate") => {
            let orientation = ask["orientation"].as_u64().filter(|o| (1..=4).contains(o)).unwrap_or(1) as u32;
            if engine.ask(json!({ "op": "rotate", "orientation": orientation })).await.is_ok() {
                sim.now().orientation = orientation;
                sim.announce();
            }
        }
        Some("text") => {
            if let Err(why) = super::act::type_text(sim, engine, ask["text"].as_str().unwrap_or_default()).await {
                eprintln!("[simulator] {why}");
            }
        }
        _ => {}
    }
}
