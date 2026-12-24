//! The process that shows one simulator: `carbon --simulator-engine <udid>`,
//! whose other side is `native/engine.m`. Requests go down its stdin as JSON
//! lines, and frames come back tagged and length-prefixed.

use std::collections::HashMap;
use std::process::Stdio;
use std::sync::atomic::{AtomicU32, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{broadcast, mpsc, oneshot, watch};

pub const ARG: &str = "--simulator-engine";

/// Runs the engine in this process and never returns. Called before anything
/// else starts, since it takes over the main thread.
#[cfg(target_os = "macos")]
pub fn run_if_asked() {
    extern "C" {
        fn carbon_simulator_engine(udid: *const std::ffi::c_char) -> !;
    }
    let mut args = std::env::args().skip(1);
    if args.next().as_deref() != Some(ARG) {
        return;
    }
    let udid = std::ffi::CString::new(args.next().unwrap_or_default()).unwrap_or_default();
    unsafe { carbon_simulator_engine(udid.as_ptr()) }
}

const DESCRIPTION: u8 = 1;
pub const KEY: u8 = 2;
pub const DELTA: u8 = 3;
const JPEG: u8 = 4;
const EVENT: u8 = 5;
const REPLY: u8 = 6;
const IMAGE: u8 = 7;

/// A frame as a viewer gets it: the tag, then its bytes.
pub type Frame = Arc<[u8]>;

/// What a viewer can draw. JPEG is for a webview with no video decoder.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Video {
    H264,
    Jpeg,
}

enum Answer {
    Json(Result<Value, String>),
    Image(Vec<u8>),
}

pub struct Engine {
    lines: mpsc::UnboundedSender<String>,
    waiting: Mutex<HashMap<u32, oneshot::Sender<Answer>>>,
    next: AtomicU32,
    video: broadcast::Sender<Frame>,
    viewers: Mutex<Vec<(u32, Video, bool)>>,
    /// The screen in pixels, always as the device is held upright.
    pub screen: watch::Sender<(u32, u32)>,
    pub gone: watch::Sender<bool>,
}

impl Engine {
    /// Starts the engine and waits for its screen.
    pub async fn start(udid: &str, developer_dir: &std::path::Path) -> Result<Arc<Self>, String> {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let mut command = tokio::process::Command::new(exe);
        command
            .args([ARG, udid])
            .env("DEVELOPER_DIR", developer_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        let mut child = command.spawn().map_err(|e| format!("Could not start the simulator view: {e}"))?;
        let mut stdin = child.stdin.take().ok_or("no stdin")?;
        let stdout = child.stdout.take().ok_or("no stdout")?;
        let (lines, mut outgoing) = mpsc::unbounded_channel::<String>();
        let engine = Arc::new(Self {
            lines,
            waiting: Mutex::default(),
            next: AtomicU32::new(1),
            video: broadcast::channel(90).0,
            viewers: Mutex::default(),
            screen: watch::channel((0, 0)).0,
            gone: watch::channel(false).0,
        });
        let (ready, started) = oneshot::channel();
        // Weak: the engine going out of use is what ends the process, by
        // closing its stdin.
        let weak = Arc::downgrade(&engine);
        let reader = tokio::spawn(async move {
            let mut ready = Some(ready);
            let mut out = BufReader::with_capacity(256 * 1024, stdout);
            let mut failure = None;
            loop {
                let Ok(length) = out.read_u32().await else { break };
                if length == 0 || length > 64 << 20 {
                    break;
                }
                let mut frame = vec![0; length as usize];
                if out.read_exact(&mut frame).await.is_err() {
                    break;
                }
                let Some(engine) = weak.upgrade() else { break };
                match frame[0] {
                    DESCRIPTION..=JPEG => {
                        let _ = engine.video.send(frame.into());
                    }
                    EVENT => {
                        let event: Value = serde_json::from_slice(&frame[1..]).unwrap_or_default();
                        match event["type"].as_str() {
                            Some("ready") => {
                                if let Some(ready) = ready.take() {
                                    let _ = ready.send(Ok(()));
                                }
                            }
                            Some("failed") => failure = event["message"].as_str().map(str::to_string),
                            Some("screen") => {
                                let size = |key: &str| event[key].as_u64().unwrap_or(0) as u32;
                                engine.screen.send_replace((size("width"), size("height")));
                            }
                            Some("warning") => eprintln!("[simulator] {}", event["message"]),
                            _ => {}
                        }
                    }
                    REPLY => {
                        let mut reply: Value = serde_json::from_slice(&frame[1..]).unwrap_or_default();
                        let id = reply["id"].as_u64().unwrap_or(0) as u32;
                        let answer = match reply["ok"].as_bool() {
                            Some(true) => Ok(reply["result"].take()),
                            _ => Err(reply["error"].as_str().unwrap_or("The simulator did not answer.").to_string()),
                        };
                        engine.answer(id, Answer::Json(answer));
                    }
                    IMAGE if frame.len() > 5 => {
                        let id = u32::from_be_bytes([frame[1], frame[2], frame[3], frame[4]]);
                        engine.answer(id, Answer::Image(frame[5..].to_vec()));
                    }
                    _ => {}
                }
            }
            if let Some(ready) = ready.take() {
                let _ = ready.send(Err(failure.unwrap_or_else(|| "The simulator view stopped before it opened.".into())));
            }
            if let Some(engine) = weak.upgrade() {
                engine.gone.send_replace(true);
                // Dropped, which answers everyone still waiting.
                engine.waiting.lock().unwrap().clear();
            }
            let _ = child.wait().await;
        });
        let reader = reader.abort_handle();
        tokio::spawn(async move {
            while let Some(line) = outgoing.recv().await {
                if stdin.write_all(line.as_bytes()).await.is_err() {
                    return;
                }
            }
            drop(stdin);
            // One stuck in Apple's code never reads that its stdin closed. The
            // reader owns the process, which is killed when it is dropped.
            tokio::time::sleep(Duration::from_secs(5)).await;
            reader.abort();
        });
        match tokio::time::timeout(Duration::from_secs(30), started).await {
            Ok(Ok(Ok(()))) => Ok(engine),
            Ok(Ok(Err(why))) => Err(why),
            _ => Err("The simulator view did not open in time.".into()),
        }
    }

    fn answer(&self, id: u32, answer: Answer) {
        if let Some(waiter) = self.waiting.lock().unwrap().remove(&id) {
            let _ = waiter.send(answer);
        }
    }

    pub fn alive(&self) -> bool {
        !*self.gone.borrow()
    }

    /// Sends a request nobody waits on: a finger moving, a key.
    pub fn tell(&self, request: Value) {
        let _ = self.lines.send(format!("{request}\n"));
    }

    async fn request(&self, mut request: Value, wait: Duration) -> Result<Answer, String> {
        let id = self.next.fetch_add(1, Relaxed);
        request["id"] = json!(id);
        let (tx, rx) = oneshot::channel();
        self.waiting.lock().unwrap().insert(id, tx);
        if !self.alive() {
            self.waiting.lock().unwrap().remove(&id);
        }
        self.tell(request);
        match tokio::time::timeout(wait, rx).await {
            Ok(Ok(answer)) => Ok(answer),
            Ok(Err(_)) => Err("The simulator stopped.".into()),
            Err(_) => {
                self.waiting.lock().unwrap().remove(&id);
                Err("The simulator did not answer in time.".into())
            }
        }
    }

    /// Sends a request and waits for its result.
    pub async fn ask(&self, request: Value) -> Result<Value, String> {
        match self.request(request, Duration::from_secs(30)).await? {
            Answer::Json(answer) => answer,
            Answer::Image(_) => Err("The simulator answered with a picture.".into()),
        }
    }

    /// The screen as a PNG, turned the way the device is held.
    pub async fn picture(&self, max_side: u32, orientation: u32) -> Result<Vec<u8>, String> {
        let request = json!({ "op": "image", "type": "png", "maxSide": max_side, "turn": orientation });
        match self.request(request, Duration::from_secs(15)).await? {
            Answer::Image(bytes) => Ok(bytes),
            Answer::Json(answer) => Err(answer.err().unwrap_or_default()),
        }
    }

    /// Starts sending video to one more viewer, until the returned guard drops.
    pub fn watch(self: &Arc<Self>, video: Video, far: bool) -> Viewer {
        let id = self.next.fetch_add(1, Relaxed);
        let frames = self.video.subscribe();
        self.viewers.lock().unwrap().push((id, video, far));
        self.stream();
        Viewer { id, engine: self.clone(), frames }
    }

    pub fn watched(&self) -> bool {
        !self.viewers.lock().unwrap().is_empty()
    }

    /// One stream serves every viewer, so the farthest one sets its size.
    fn stream(&self) {
        let viewers = self.viewers.lock().unwrap();
        let wants = |video| viewers.iter().any(|v| v.1 == video);
        let far = viewers.iter().any(|v| v.2);
        self.tell(json!({
            "op": "stream",
            "h264": wants(Video::H264),
            "jpeg": wants(Video::Jpeg),
            "maxSide": if far { 1600 } else { 4096 },
            "bitrate": if far { 5_000_000 } else { 0 },
        }));
    }
}

pub struct Viewer {
    id: u32,
    pub engine: Arc<Engine>,
    pub frames: broadcast::Receiver<Frame>,
}

impl Drop for Viewer {
    fn drop(&mut self) {
        self.engine.viewers.lock().unwrap().retain(|v| v.0 != self.id);
        self.engine.stream();
    }
}
