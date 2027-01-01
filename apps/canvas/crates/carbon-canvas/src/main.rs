//! `carbon-canvas`: runs Design's editor on canvas files for Carbon's server, which starts it and
//! talks to it over stdin and stdout, a JSON object a line. It ends when stdin does.
//!
//! In: `{"id":1,"do":"open","path":"/…/Home.canvas.json"}`. Out: `{"id":1,"ok":{…}}` or
//! `{"id":1,"error":"…"}`, and `{"event":"saved","path":"…"}` whenever something happens.

#![forbid(unsafe_code)]

mod canvas;
mod file;
mod live;
mod patch;
mod ports;

use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use canvas::{Canvas, Heard, Say};
use file::Unread;
use live::Me;
use serde::Deserialize;
use serde_json::{Value, json};

/// A canvas nobody watches or works on is closed after this long. The next use opens it again.
const IDLE: Duration = Duration::from_secs(10 * 60);

/// The licenses of everything inside, which ask to travel with it.
const LICENSES: &[&str] = &[
    include_str!("../../../ATTRIBUTIONS.md"),
    "\n\n# Sheet\n\n", include_str!("../../../LICENSE"),
    "\n\n# Rune\n\n", include_str!("../../../notices/LICENSE-rune"),
    "\n\n# Rune's text engine\n\n", include_str!("../../../notices/LICENSE-rune-text"),
    "\n\n# Paper Shaders\n\n", include_str!("../../design-shaders/data/LICENSE-paper-shaders"),
    "\n\n# Grafta\n\n", include_str!("../../../vendor/grafta-figfile/LICENSE"),
    "\n\n# Allo\n\n", include_str!("../../../notices/allo-license.txt"),
    "\n\n# Editor fonts\n\n", include_str!("../../../apps/design/fonts/OFL.txt"),
    "\n\n# Canvas fonts\n\n", include_str!("../../design-render/fonts/OFL.txt"),
    "\n\n# Hugeicons\n\n", include_str!("../../design-icons/data/LICENSE-hugeicons.md"),
    "\n\n# Lucide\n\n", include_str!("../../design-icons/data/LICENSE-lucide"),
    "\n\n# Phosphor\n\n", include_str!("../../design-icons/data/LICENSE-phosphor"),
    "\n\n# Agent icons\n\n", include_str!("../../../apps/design/icons/agents/README.md"),
    "\n\n# Devicon\n\n", include_str!("../../../apps/design/icons/agents/LICENSE-Devicon"),
    "\n\n# LobeHub icons\n\n", include_str!("../../../apps/design/icons/agents/LICENSE-LobeHub"),
    "\n\n# UI kits\n\n", include_str!("../../design-kits/LICENSE-bundled.txt"),
];

#[derive(Deserialize)]
struct Request {
    id: u64,
    #[serde(flatten)]
    ask: Ask,
}

#[derive(Deserialize)]
#[serde(tag = "do", rename_all = "camelCase")]
enum Ask {
    /// Opens a canvas, or answers with the one already open.
    /// `shared` is who works on a canvas that belongs to a workspace.
    Open { path: PathBuf, #[serde(default)] converted: Option<Value>, #[serde(default)] shared: Option<Me> },
    /// What the workspace's service said of an open shared canvas.
    Hear { path: PathBuf, heard: Heard },
    /// Whether a shared canvas's copy holds anything the service has not written down. It need not be open.
    Waits { path: PathBuf, shared: Me },
    /// Writes what is waiting. Nothing to do for a canvas that is not open.
    Flush { path: PathBuf },
    Close { path: PathBuf },
    /// Draws the canvas small into the file `to`, without opening it.
    Thumbnail { path: PathBuf, to: PathBuf, #[serde(default)] converted: Option<Value> },
    /// Runs an agent's tool on an open canvas.
    Tool { path: PathBuf, session: String, #[serde(default)] client: String, name: String, #[serde(default)] arguments: Value },
    /// The tools agents have, and how to use them.
    Tools,
}

type Slot = Arc<Mutex<Option<Arc<Canvas>>>>;

struct Host {
    home: PathBuf,
    canvases: Mutex<HashMap<PathBuf, Slot>>,
    say: Say,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> { mutex.lock().unwrap_or_else(PoisonError::into_inner) }

impl Host {
    /// Held while a canvas opens, so two requests for it never open it twice.
    fn slot(&self, path: &Path) -> Slot { lock(&self.canvases).entry(path.to_owned()).or_default().clone() }

    fn answer(&self, ask: Ask) -> Result<Value, Unread> {
        Ok(match ask {
            Ask::Open { path, converted, shared } => {
                let slot = self.slot(&path);
                let mut held = lock(&slot);
                let canvas = match &*held {
                    Some(canvas) => canvas.clone(),
                    None => held.insert(Canvas::open(&path, &self.home, converted, shared, self.say.clone())?).clone(),
                };
                canvas.touch();
                json!({ "design": canvas.id, "port": canvas.port, "token": canvas.token, "live": live::VERSION })
            }
            Ask::Flush { path } => {
                if let Some(canvas) = &*lock(&self.slot(&path)) { canvas.flush()?; }
                Value::Null
            }
            Ask::Close { path } => {
                let slot = self.slot(&path);
                let mut held = lock(&slot);
                if let Some(canvas) = &*held { canvas.close()?; }
                *held = None;
                Value::Null
            }
            Ask::Thumbnail { path, to, converted } => {
                canvas::thumbnail(&path, &self.home, converted, &to)?;
                Value::Null
            }
            Ask::Hear { path, heard } => {
                let canvas = lock(&self.slot(&path)).clone().ok_or_else(|| "This canvas is not open.".to_owned())?;
                canvas.hear(heard)?;
                Value::Null
            }
            Ask::Waits { path, shared } => {
                let open = lock(&self.slot(&path)).clone();
                match open {
                    Some(canvas) => canvas.waits()?,
                    None => canvas::waits(&path, &shared)?,
                }.into()
            }
            Ask::Tool { path, session, client, name, arguments } => {
                let canvas = lock(&self.slot(&path)).clone().ok_or_else(|| "This canvas is not open.".to_owned())?;
                let answer = canvas.call(&session, &client, &name, arguments)?;
                // An agent reads the file next, or commits it, so its edit is in it by now.
                canvas.flush()?;
                answer
            }
            Ask::Tools => json!({ "tools": canvas::tools() }),
        })
    }

    fn sweep(&self) {
        let open: Vec<_> = lock(&self.canvases).iter().map(|(p, s)| (p.clone(), s.clone())).collect();
        for (path, slot) in open {
            // One being opened or used right now is not idle.
            let Ok(mut held) = slot.try_lock() else { continue };
            if held.as_ref().is_some_and(|c| c.idle() > IDLE && c.close().is_ok()) {
                *held = None;
                (self.say)(json!({ "event": "closed", "path": path }));
            }
        }
    }

    fn close_all(&self) {
        let open: Vec<_> = lock(&self.canvases).values().cloned().collect();
        for canvas in open.iter().filter_map(|slot| lock(slot).take()) {
            if let Err(why) = canvas.close() { eprintln!("[carbon-canvas] {}: {why}", canvas.path.display()); }
        }
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    // Kits are drawn in a process of their own, which is this program again.
    if args.iter().any(|a| a == design_kits::engine::WORKER) { std::process::exit(design_kits::engine::worker()); }
    if args.iter().any(|a| a == "--licenses") {
        // Whoever pipes this into a pager may close it early.
        let _ = std::io::stdout().write_all(LICENSES.concat().as_bytes());
        return;
    }
    let Some(home) = args.iter().find_map(|a| a.strip_prefix("--home=")).map(PathBuf::from) else {
        eprintln!("usage: carbon-canvas --home=FOLDER | --licenses");
        std::process::exit(2);
    };
    // Left by a process that was killed. One server owns this folder, so nothing in it is in use.
    let _ = std::fs::remove_dir_all(home.join("open"));
    if let Err(why) = std::fs::create_dir_all(&home) {
        eprintln!("[carbon-canvas] {} could not be made ({why})", home.display());
        std::process::exit(1);
    }
    design_kits::store::share(home.join("ui-kits"));
    let out = Mutex::new(std::io::stdout());
    let say: Say = Arc::new(move |line| {
        let mut out = lock(&out);
        let _ = writeln!(out, "{line}").and_then(|()| out.flush());
    });
    let host = Arc::new(Host { home, canvases: Mutex::default(), say });
    let sweeping = host.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(30));
        sweeping.sweep();
    });
    for line in std::io::stdin().lock().lines().map_while(Result::ok).filter(|l| !l.trim().is_empty()) {
        let Request { id, ask } = match serde_json::from_str(&line) {
            Ok(request) => request,
            Err(why) => {
                let id = serde_json::from_str::<Value>(&line).ok().and_then(|v| v["id"].as_u64());
                (host.say)(json!({ "id": id, "error": format!("This request could not be read ({why}).") }));
                continue;
            }
        };
        let host = host.clone();
        std::thread::spawn(move || {
            (host.say)(match host.answer(ask) {
                Ok(ok) => json!({ "id": id, "ok": ok }),
                Err(Unread::Legacy) => json!({ "id": id, "legacy": true }),
                Err(Unread::Broken(error)) => json!({ "id": id, "error": error }),
            });
        });
    }
    host.close_all();
}
