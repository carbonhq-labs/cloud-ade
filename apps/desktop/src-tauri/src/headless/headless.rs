//! `carbon browser` on a server: Chrome for Testing's `chrome-headless-shell`,
//! one process per session, driven over the DevTools pipe. The verbs are
//! `automation.rs`, shared with the Mac; this module answers the functions it
//! reads and nothing else. See HEADLESS-PLAN.md.
//!
//! **The pipe, never a debugging port.** A port on localhost is open to every
//! account on the machine and a VPS is often shared, while DevTools reads
//! files and cookies and drives the page. `--remote-debugging-pipe` is fd 3
//! in and fd 4 out on Unix, and an inherited HANDLE pair on Windows. The
//! messages are NUL-delimited JSON, and only this process holds the ends.
//!
//! **Every tab arrives through `Target.attachedToTarget`.** Auto-attach is on
//! at the browser level with `flatten`, so one pipe carries every page under
//! its own CDP session, a popup included, and each is paused until its
//! domains are enabled — or its first load's events go by unseen.
//!
//! **Nothing is emitted.** A `browser_tabs` from here would reach the Mac's
//! frontend under the remote session's id, which is the key the Mac's *own*
//! tabs for that session are held under: the server's list would replace the
//! reader's strip.

#[path = "../browser/automation.rs"]
pub mod automation;
#[path = "download.rs"]
mod download;
#[path = "cookies.rs"]
mod cookies;

use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Write};
#[cfg(unix)]
use std::os::fd::AsRawFd;
use std::path::{Path, PathBuf};
#[cfg(unix)]
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};
#[cfg(unix)]
use tokio::io::AsyncReadExt;
use tokio::sync::{oneshot, Semaphore};

#[cfg(windows)]
#[path = "windows.rs"]
mod platform;
#[cfg(windows)]
use platform::{spawn_chromium, Child};
#[cfg(unix)]
type Child = tokio::process::Child;

/// One tab as `automation.rs` reads it.
#[derive(Default)]
pub struct TabInfo {
    pub busy: bool,
    pub id: i32,
    pub url: String,
    pub title: String,
    pub active: bool,
    pub discarded: bool,
}

struct Tab {
    id: i32,
    session: String,
    /// The page target, once Chromium named one; `None` while discarded.
    target: Option<String>,
    /// The flattened CDP session the tab is driven through, from its attach.
    cdp: Option<String>,
    url: String,
    title: String,
    loading: bool,
}

impl Tab {
    /// Its page is gone; the entry stays, to reopen on its url.
    fn discard(&mut self) {
        self.target = None;
        self.cdp = None;
        self.loading = false;
    }
}

/// One session's Chromium.
struct Chrome {
    /// Minted per launch, so a reader outliving its process cannot touch the
    /// next one's tabs.
    generation: u64,
    /// Set up by `launch`, which closes every page it finds: a tab opened sooner would be lost.
    ready: bool,
    out: mpsc::Sender<Vec<u8>>,
    _child: Child,
    /// Last driven, for the discard.
    seen: Instant,
    /// Tabs asked for and not yet attached, oldest first: an attach with no
    /// opener is the oldest of them.
    creating: VecDeque<i32>,
}

static TABS: Mutex<Vec<Tab>> = Mutex::new(Vec::new());
static ACTIVE: LazyLock<Mutex<HashMap<String, i32>>> = LazyLock::new(Default::default);
static CHROMES: LazyLock<Mutex<HashMap<String, Chrome>>> = LazyLock::new(Default::default);
static NEXT_TAB: AtomicI32 = AtomicI32::new(1);
static GENERATION: AtomicU64 = AtomicU64::new(1);
/// Ids of this module's own calls. `automation.rs` counts up from 1 under
/// the same pipe, so these start well clear of it and a reply is routed by
/// which side of the line its id falls.
const OWN: i32 = 1 << 30;
static NEXT_CALL: AtomicI32 = AtomicI32::new(OWN);
/// Each held with the generation it was written to, so a process exiting
/// fails its own calls and never a successor's.
static CALLS: LazyLock<Mutex<HashMap<i32, (u64, oneshot::Sender<Result<Value, String>>)>>> =
    LazyLock::new(Default::default);
/// One launch at a time.
static LAUNCH: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
/// Held by a session while its Chromium is got ready, so two verbs arriving together start one, and a
/// wait for the keyring holds up no other session. Each keeps its last failure: whoever waited through
/// it takes it, rather than waiting out one of its own.
static STARTS: LazyLock<Mutex<HashMap<String, Starting>>> = LazyLock::new(Default::default);
type Starting = Arc<tokio::sync::Mutex<Option<(Instant, String)>>>;
/// The canvas renderer's last failed start, so each command does not wait out another. Kept until any
/// Chromium starts. Agent browsers never read it: whoever mends one should not be told an old failure.
static CANVAS_DOWN: Mutex<Option<Down>> = Mutex::new(None);
/// This machine's Chromium answered "No usable sandbox" once; see `launch`.
static NO_SANDBOX: AtomicBool = AtomicBool::new(false);

/// The Mac's `DEFAULT_VIEWPORT`, so `snapshot` and `click` read the laptop
/// layout a screenshot shows.
const WINDOW: &str = "--window-size=1440,900";
/// A session's browser unused this long is closed and its tabs kept by url.
/// The Mac's reason — one renderer reached 5.7GB in 20h — and a VPS has less.
const DISCARD_AFTER: Duration = Duration::from_secs(30 * 60);
const TIMEOUT: Duration = Duration::from_secs(30);
/// How long an edit waits for a cold start before QuickJS takes it.
const EDIT_WAIT: Duration = Duration::from_secs(2);
/// A start that failed fast once may have met a passing fault, and another try costs little.
const RETRY_SOON: Duration = Duration::from_secs(3);
/// One that failed twice in a row, or never answered, is likely to do so again.
const RETRY_LATER: Duration = Duration::from_secs(5 * 60);
/// How long the desktop keyring may take to give its key. One that is locked asks in a dialog, which
/// a server may have no screen for, and Chromium holds every page request until it is answered.
const KEYRING_WAIT: Duration = Duration::from_secs(10);

// --- What `carbon browser` reads ----------------------------------------------

fn browser_dir() -> PathBuf {
    crate::store::home_override()
        .unwrap_or_else(|| std::env::home_dir().unwrap_or_default().join(".carbon"))
        .join("browser")
}

fn tabs_of(session: &str) -> Vec<TabInfo> {
    let active = active_id(session);
    TABS.lock()
        .unwrap()
        .iter()
        .filter(|t| t.session == session)
        .map(|t| TabInfo {
            busy: t.loading,
            id: t.id,
            url: t.url.clone(),
            title: t.title.clone(),
            active: active == Some(t.id),
            discarded: t.target.is_none() && !t.loading,
        })
        .collect()
}

use tabs_of as reusable_tabs;

fn reader_tab(_session: &str) -> Option<i32> {
    None
}

fn active_id(session: &str) -> Option<i32> {
    ACTIVE.lock().unwrap().get(session).copied()
}

fn set_active(session: &str, id: Option<i32>) {
    let mut active = ACTIVE.lock().unwrap();
    match id {
        Some(id) => active.insert(session.to_string(), id),
        None => active.remove(session),
    };
}

fn session_of(tab: i32) -> Option<String> {
    TABS.lock().unwrap().iter().find(|t| t.id == tab).map(|t| t.session.clone())
}

fn tab_state(tab: i32) -> Option<(String, String, bool)> {
    TABS.lock()
        .unwrap()
        .iter()
        .find(|t| t.id == tab)
        .map(|t| (t.url.clone(), t.title.clone(), t.loading))
}

fn touch(tab: i32) {
    if let Some(session) = session_of(tab) {
        if let Some(chrome) = CHROMES.lock().unwrap().get_mut(&session) {
            chrome.seen = Instant::now();
        }
    }
}

/// Reopens a discarded tab on its url under the same id, launching the
/// session's Chromium first where the discard took it, and waits for the page.
async fn awake(tab: i32) -> Result<(), String> {
    let Some((session, url, live)) = TABS
        .lock()
        .unwrap()
        .iter()
        .find(|t| t.id == tab)
        .map(|t| (t.session.clone(), t.url.clone(), t.cdp.is_some() || t.loading))
    else {
        return Err(format!("tab {tab} closed"));
    };
    if live && alive(&session) {
        return Ok(());
    }
    let url = if url.is_empty() { "about:blank".to_string() } else { url };
    create_tab(&session, &url, Some(tab)).await?;
    automation::wait_loaded(tab).await
}

fn send_cdp(tab: i32, _id: i32, mut message: Value, _since: Option<u64>) -> Result<(), String> {
    let (session, cdp) = TABS
        .lock()
        .unwrap()
        .iter()
        .find(|t| t.id == tab)
        .and_then(|t| Some((t.session.clone(), t.cdp.clone()?)))
        .ok_or("that tab is gone")?;
    message["sessionId"] = json!(cdp);
    write(&session, &message).map(|_| ()).map_err(|_| "that tab is gone".to_string())
}

async fn open_url(session: &str, url: String, target: automation::OpenTarget) -> Result<i32, String> {
    let tab = target.choose(session, &url)?;
    if let Some(tab) = tab.filter(|&t| live(t)) {
        // An unreachable server still answers a page, Chromium's own
        // error page, as on the Mac; `errorText` is not a refusal.
        automation::cdp(tab, "Page.navigate", json!({ "url": url })).await?;
        return Ok(tab);
    }
    let id = create_tab(session, &url, tab).await?;
    set_active(session, Some(id));
    Ok(id)
}

/// Back, forward, reload or stop.
async fn nav(tab: i32, verb: &str) -> Result<(), String> {
    match verb {
        "back" | "forward" => {
            let history = automation::cdp(tab, "Page.getNavigationHistory", json!({})).await?;
            let at = history["currentIndex"].as_i64().unwrap_or(0) + if verb == "back" { -1 } else { 1 };
            if let Some(entry) = usize::try_from(at).ok().and_then(|i| history["entries"].get(i)) {
                automation::cdp(tab, "Page.navigateToHistoryEntry", json!({ "entryId": entry["id"] })).await?;
            }
        }
        "stop" => {
            automation::cdp(tab, "Page.stopLoading", json!({})).await?;
        }
        "hard_reload" => {
            automation::cdp(tab, "Page.reload", json!({ "ignoreCache": true })).await?;
        }
        _ => {
            automation::cdp(tab, "Page.reload", json!({})).await?;
        }
    }
    Ok(())
}

async fn close_tab(session: &str, id: i32) -> Result<(), String> {
    let target = TABS
        .lock()
        .unwrap()
        .iter()
        .find(|t| t.id == id && t.session == session)
        .map(|t| t.target.clone())
        .ok_or_else(|| format!("no tab {id}"))?;
    remove_tab(session, id);
    if let Some(target) = target {
        let _ = call(session, None, "Target.closeTarget", json!({ "targetId": target })).await;
    }
    Ok(())
}

pub(crate) use download::prepare_canvas_renderer;

/// Chromium's DevTools pipe buffers 100 MiB a message and stops reading at a longer one, which
/// hangs every later call too. The rest is for the envelope and the other arguments.
pub(crate) const MAX_ARGS: usize = (100 << 20) - (64 << 10);

/// Whether these strings can be `render_canvas` arguments.
pub(crate) fn fits_canvas_renderer(args: &[&str]) -> bool {
    args.iter().map(|s| quoted_twice(s)).sum::<usize>() <= MAX_ARGS
}

/// A string's length inside a DevTools message: quoted into the expression, then with it again.
fn quoted_twice(s: &str) -> usize {
    s.bytes()
        .map(|b| match b {
            b'"' | b'\\' => 4,
            8 | 9 | 10 | 12 | 13 => 3,
            0..0x20 => 7,
            _ => 1,
        })
        .sum()
}

static CANVAS_PROFILE: LazyLock<String> = LazyLock::new(|| uuid::Uuid::new_v4().to_string());

/// Canvases rendered at once, each in a tab of the one warm Chromium. This bounds its memory;
/// `lock_document` is what keeps one canvas's commands in order.
const CANVAS_SLOTS: u32 = 3;
/// Every further 16 MiB of document takes another slot, since a renderer's memory grows with it.
const CANVAS_SLOT_BYTES: usize = 16 << 20;
static CANVAS_RENDERS: Semaphore = Semaphore::const_new(CANVAS_SLOTS as usize);
/// Held while an image or PDF is made. Memory peaks there, with the output's pixels rather than the
/// document's size, so slots cannot bound it.
static CANVAS_CAPTURE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// An image still being made by now lets the next one start: it may be stuck, and only its own time
/// limit would tell.
const CAPTURE_TURN: Duration = Duration::from_secs(10);
/// A Chromium whose browser process is silent this long is frozen. A page at work never keeps that
/// process from answering, but a document on its way there does: 1.4s for 90 MB on a busy machine.
const FROZEN_AFTER: Duration = Duration::from_secs(10);

/// A start of the canvas renderer that failed, and the binary it was tried with.
struct Down {
    at: Instant,
    wait: Duration,
    binary: Option<Installed>,
    why: String,
}

/// Differs once the binary is installed again.
#[derive(PartialEq)]
struct Installed {
    len: u64,
    modified: Option<std::time::SystemTime>,
    created: Option<std::time::SystemTime>,
    /// Set by the system alone, so a copy that keeps the old times still moves it.
    #[cfg(unix)]
    changed: (i64, i64),
}

fn installed(exe: &Path) -> Option<Installed> {
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;
    let file = exe.metadata().ok()?;
    Some(Installed {
        len: file.len(),
        modified: file.modified().ok(),
        created: file.created().ok(),
        #[cfg(unix)]
        changed: (file.ctime(), file.ctime_nsec()),
    })
}

/// Why the canvas renderer is not worth starting yet.
fn canvas_down(exe: &Path) -> Option<String> {
    let down = CANVAS_DOWN.lock().unwrap();
    let down = down.as_ref().filter(|d| d.at.elapsed() < d.wait && d.binary == installed(exe))?;
    if down.wait == RETRY_SOON {
        return Some(format!("{}. Carbon tries again in a few seconds.", down.why));
    }
    let minutes = down.wait.saturating_sub(down.at.elapsed()).as_secs().div_ceil(60);
    Some(format!("{}. Carbon tries again in {minutes} min, or once Chromium is reinstalled.", down.why))
}

/// Why a canvas did not render.
#[derive(Debug)]
pub(crate) enum Unrendered {
    /// Chromium died, froze or never started, which says nothing about the command.
    Lost(String),
    /// The page did not answer in time: it is stuck, or the command asks too much of it.
    TimedOut(String),
    /// The command's own error.
    Refused(String),
}

fn canvas_slots(args: &Value) -> u32 {
    let bytes: usize = args.as_array().into_iter().flatten().filter_map(Value::as_str).map(str::len).sum();
    u32::try_from(1 + bytes / CANVAS_SLOT_BYTES).unwrap_or(u32::MAX).min(CANVAS_SLOTS)
}

/// Whether the canvas renderer is on disk and runs, or starts within `EDIT_WAIT`. Never downloads it.
pub(crate) async fn canvas_renderer_starts() -> bool {
    if !download::on_disk().await {
        return false;
    }
    // In a task of its own, so a slow start still finishes for the next command.
    let (tx, started) = oneshot::channel();
    crate::spawn(async move {
        let _ = tx.send(chrome_for(&CANVAS_PROFILE).await.is_ok());
    });
    matches!(tokio::time::timeout(EDIT_WAIT, started).await, Ok(Ok(true)))
}

/// Start the canvas renderer, downloading it first where it is missing.
pub(crate) async fn start_canvas_renderer() -> Result<(), String> {
    prepare_canvas_renderer().await?;
    chrome_for(&CANVAS_PROFILE).await
}

/// Run one of the engine's entry points in a blank tab isolated from agent browsing sessions.
/// Saves nothing, so a command whose Chromium was lost can be run again elsewhere.
pub(crate) async fn render_canvas(engine: &str, entry: &str, args: &Value, size: [u16; 2], capture: Option<&str>) -> Result<String, Unrendered> {
    tokio::select! {
        result = render_in_tab(engine, entry, args, size, capture) => result,
        never = close_when_frozen() => never,
    }
}

/// Closes the canvas Chromium once it stops answering, which fails every command on it at once.
async fn close_when_frozen() -> ! {
    loop {
        let running = CHROMES.lock().unwrap().get(CANVAS_PROFILE.as_str()).filter(|c| c.ready).map(|c| c.generation);
        if let Some(generation) = running {
            let answer = call(&CANVAS_PROFILE, None, "Browser.getVersion", json!({}));
            if tokio::time::timeout(FROZEN_AFTER, answer).await.is_err() {
                eprintln!("[headless] the canvas Chromium stopped answering; closing it");
                gone(&CANVAS_PROFILE, generation);
            }
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}

/// A call on a canvas's page, told apart by its time when it ran out, since a command's own error may
/// say anything.
async fn on_page(call: impl std::future::Future<Output = automation::Reply>) -> Result<Value, Unrendered> {
    let asked = tokio::time::Instant::now();
    call.await.map_err(|e| {
        if asked.elapsed() >= TIMEOUT {
            Unrendered::TimedOut(format!("Chromium did not finish this canvas within {}s. Nothing was saved.", TIMEOUT.as_secs()))
        } else if e.starts_with(automation::UNREADABLE) {
            // Chromium's failure, not the command's, so it is run elsewhere as after a crash. Words
            // are enough here: an error that only quotes these is given again by the second run.
            Unrendered::Lost(format!("{e}. Nothing was saved."))
        } else {
            Unrendered::Refused(e)
        }
    })
}

async fn render_in_tab(engine: &str, entry: &str, args: &Value, size: [u16; 2], capture: Option<&str>) -> Result<String, Unrendered> {
    let mut slots = CANVAS_RENDERS.acquire_many(canvas_slots(args)).await.map_err(|e| Unrendered::Lost(e.to_string()))?;
    let tab = NEXT_TAB.fetch_add(1, Ordering::SeqCst);
    let result = async {
        create_tab(&CANVAS_PROFILE, "about:blank", Some(tab)).await.map_err(Unrendered::Lost)?;
        touch(tab);
        tokio::time::timeout(TIMEOUT, async {
            while !live(tab) {
                // Chromium exited first, so this tab never attaches.
                if tab_state(tab).is_none_or(|(_, _, loading)| !loading) {
                    return Err("Chromium exited before the canvas opened");
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            Ok(())
        }).await.map_err(|_| Unrendered::Lost("Canvas renderer did not attach".into()))?.map_err(|e| Unrendered::Lost(e.into()))?;
        on_page(automation::cdp(tab, "Emulation.setDeviceMetricsOverride", json!({
            "width": size[0], "height": size[1], "deviceScaleFactor": 1, "mobile": false,
        }))).await?;
        // about:blank is in quirks mode, which lays small text out shorter, and its tabs are twice as wide as the app's.
        let setup = r#"(() => {
            document.open();
            document.write('<!doctype html>');
            document.close();
            document.documentElement.style.tabSize = '4';
            const meta = document.createElement('meta');
            meta.httpEquiv = 'Content-Security-Policy';
            meta.content = "default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data: blob:; media-src data: blob:; CAPTURE_POLICY";
            document.head.append(meta);
            // about:blank has secure random bytes but lacks the secure-context UUID convenience method.
            crypto.randomUUID ??= () => {
                const bytes = crypto.getRandomValues(new Uint8Array(16));
                bytes[6] = (bytes[6] & 15) | 64;
                bytes[8] = (bytes[8] & 63) | 128;
                return bytes.toHex().replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5');
            };
            document.body.style.margin = '0';
            document.documentElement.style.height = '100%';
        })()"#;
        let policy = if capture.is_some() {
            "frame-src about:; script-src 'unsafe-inline' blob:;"
        } else {
            ""
        };
        on_page(automation::eval(tab, &setup.replace("CAPTURE_POLICY", policy))).await?;
        if capture.is_some() {
            on_page(automation::eval(tab, include_str!("../canvas_capture.generated.js"))).await?;
        }

        on_page(automation::eval(tab, engine)).await?;
        let value = on_page(automation::eval(tab, &format!("CanvasAgent.{entry}(...{args})"))).await?;
        if let Some(format) = capture {
            // Waited for out here, so the wait never counts against a call's own time limit.
            let turn = CANVAS_CAPTURE.lock().await;
            let made = async {
                if format == "pdf" {
                    return on_page(automation::cdp(tab, "Page.printToPDF", json!({
                        "printBackground": true, "preferCSSPageSize": true, "displayHeaderFooter": false
                    }))).await;
                }
                on_page(automation::cdp(tab, "Emulation.setDefaultBackgroundColorOverride",
                    json!({"color":{"r":0,"g":0,"b":0,"a":0}}))).await?;
                on_page(automation::cdp(tab, "Page.captureScreenshot", json!({
                    "format":"png", "captureBeyondViewport":true,
                    "clip":{"x":0,"y":0,"width":value["width"],"height":value["height"],"scale":1}
                }))).await
            };
            tokio::pin!(made);
            let reply = match tokio::time::timeout(CAPTURE_TURN, &mut made).await {
                Ok(reply) => reply?,
                Err(_) => {
                    drop(turn);
                    drop(slots.split(slots.num_permits() - 1));
                    made.await?
                }
            };
            let bytes = reply["data"].as_str().ok_or_else(|| Unrendered::Refused("Missing canvas file".into()))?;
            return Ok(json!({"data":{"bytes":bytes},"repaired":value["repaired"]}).to_string());
        }
        value.as_str().map(str::to_owned).ok_or_else(|| Unrendered::Refused("Missing Canvas renderer result".into()))
    }.await;
    // A page that closed under its command refuses nothing.
    let result = result.map_err(|e| match e {
        Unrendered::TimedOut(_) => e,
        _ if !live(tab) => Unrendered::Lost("Chromium closed while working on this canvas. Nothing was saved, so you can run the command again.".into()),
        _ => e,
    });
    let _ = close_tab(&CANVAS_PROFILE, tab).await;
    result
}

/// What `carbon artifact preview` saw of a page.
pub(crate) struct ArtifactShot {
    /// Base64 PNG.
    pub png: String,
    /// The page's whole height in CSS pixels, past any cut.
    pub height: u32,
    pub clipped: bool,
    /// `(error, text)` per line the page logged or threw.
    pub console: Vec<(bool, String)>,
}

/// The tallest preview. A taller page is cut there and says so.
pub(crate) const ARTIFACT_MAX_HEIGHT: u32 = 8000;
/// The window's height while the page lays out, small so it never pads a short page.
const ARTIFACT_PROBE_HEIGHT: u32 = 100;
/// Time for a chart's entry animation to finish before the picture.
const ARTIFACT_SETTLE_MS: u32 = 400;

/// Writes `page` into a blank tab of the canvas renderer, offline, and photographs it at `width`.
/// `page` carries its own Content-Security-Policy, and offline is the second wall: a page that
/// navigates itself away reaches nothing and fails the preview. `background` stands in for the chat
/// behind a transparent page.
pub(crate) async fn render_artifact(page: &str, width: u32, background: [u8; 3]) -> Result<ArtifactShot, String> {
    start_canvas_renderer().await?;
    tokio::select! {
        result = artifact_in_tab(page, width, background) => result,
        never = close_when_frozen() => never,
    }
}

async fn artifact_in_tab(page: &str, width: u32, background: [u8; 3]) -> Result<ArtifactShot, String> {
    let _slot = CANVAS_RENDERS.acquire().await.map_err(|e| e.to_string())?;
    let tab = NEXT_TAB.fetch_add(1, Ordering::SeqCst);
    let result = async {
        create_tab(&CANVAS_PROFILE, "about:blank", Some(tab)).await?;
        touch(tab);
        tokio::time::timeout(TIMEOUT, async {
            while !live(tab) {
                if tab_state(tab).is_none_or(|(_, _, loading)| !loading) {
                    return Err("Chromium exited before the preview opened".to_string());
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            Ok(())
        }).await.map_err(|_| "The preview renderer did not attach".to_string())??;
        automation::cdp(tab, "Network.enable", json!({})).await?;
        automation::cdp(tab, "Network.emulateNetworkConditions", json!({
            "offline": true, "latency": 0, "downloadThroughput": -1, "uploadThroughput": -1,
        })).await?;
        automation::cdp(tab, "Emulation.setDeviceMetricsOverride", json!({
            "width": width, "height": ARTIFACT_PROBE_HEIGHT, "deviceScaleFactor": 1, "mobile": false,
        })).await?;
        let [r, g, b] = background;
        automation::cdp(tab, "Emulation.setDefaultBackgroundColorOverride", json!({"color": {"r": r, "g": g, "b": b, "a": 1}})).await?;
        let page = serde_json::to_string(page).map_err(|e| e.to_string())?;
        // A page script that throws is logged, not answered, so only a stuck one fails this.
        automation::eval(tab, &format!("document.open(); document.write({page}); document.close(); 0"))
            .await
            .map_err(|e| artifact_failure("load", &e))?;
        // `scrollHeight` never reads below the window, so a page shorter than it is measured by its box.
        let measured = automation::eval(tab, &format!(r#"new Promise(done => {{
            const root = document.documentElement;
            const ready = document.fonts ? document.fonts.ready : Promise.resolve();
            ready.then(() => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() =>
                done(Math.ceil(root.scrollHeight > innerHeight ? root.scrollHeight : root.getBoundingClientRect().height)))),
                {ARTIFACT_SETTLE_MS}));
        }})"#)).await.map_err(|e| artifact_failure("settle", &e))?;
        let height = measured.as_u64().and_then(|h| u32::try_from(h).ok()).unwrap_or(0).max(1);
        let shown = height.min(ARTIFACT_MAX_HEIGHT);
        let reply = automation::cdp(tab, "Page.captureScreenshot", json!({
            "format": "png", "captureBeyondViewport": true,
            "clip": {"x": 0, "y": 0, "width": width, "height": shown, "scale": 1},
        })).await?;
        let png = reply["data"].as_str().ok_or("Chromium returned no picture")?.to_string();
        Ok(ArtifactShot { png, height, clipped: height > shown, console: automation::take_console(tab) })
    }.await;
    automation::take_console(tab);
    let _ = close_tab(&CANVAS_PROFILE, tab).await;
    result
}

/// A failed preview step in words an agent can act on.
fn artifact_failure(step: &str, error: &str) -> String {
    if error.contains("navigated") {
        "The page navigated away, which the chat blocks. Keep everything in one page, with no redirects or links that load in place.".into()
    } else if error.contains("timed out") {
        format!("The page did not {step} within {}s. Look for a script that never ends.", automation::TIMEOUT.as_secs())
    } else {
        format!("The page did not {step}: {error}")
    }
}

async fn activate_tab(session: &str, id: i32) -> Result<(), String> {
    if session_of(id).as_deref() == Some(session) {
        set_active(session, Some(id));
    }
    Ok(())
}

/// CSS `zoom` on the document. ponytail: resets on navigation, where the
/// Mac's level is kept per host; CDP exposes no browser zoom to set instead.
async fn set_zoom(tab: i32, percent: u32) -> Result<(), String> {
    let zoom = percent as f64 / 100.0;
    automation::eval(tab, &format!("document.documentElement.style.zoom = '{zoom}'; true")).await?;
    Ok(())
}

/// Nothing to bring out of hiding: focus is emulated from the attach, so
/// every page takes input as the focused one would.
async fn reveal_for_input(_tab: i32) -> Result<(), String> {
    Ok(())
}

fn relayout() -> Result<(), String> {
    Ok(())
}

/// No pane to cover. Still numbered, since a recording's number is what
/// `film` checks it is still running for.
async fn cover(_session: &str, _tab: i32) -> u64 {
    static SHOT: AtomicU64 = AtomicU64::new(0);
    SHOT.fetch_add(1, Ordering::Relaxed) + 1
}

async fn uncover(_session: &str, _tab: i32, _shot: u64) {}

fn emit(_event: &str, _payload: Value) {}

/// Passwords are saved in the app's own browser alone.
fn open_since(_tab: i32) -> Option<u64> {
    Some(0)
}

fn on_extension(_tab: i32) -> bool {
    false
}

async fn password_for(_tab: i32, _id: uuid::Uuid, _origin: &str, _kind: &str, _alone: bool) -> Result<Value, String> {
    Err("Saved passwords are only in the browser on your Mac.".into())
}

// --- The session's Chromium -------------------------------------------------

fn alive(session: &str) -> bool {
    CHROMES.lock().unwrap().contains_key(session)
}

fn live(tab: i32) -> bool {
    TABS.lock().unwrap().iter().any(|t| t.id == tab && t.cdp.is_some())
}

/// Writes one message to the session's Chromium and answers which launch of
/// it took the message.
fn write(session: &str, message: &Value) -> Result<u64, ()> {
    let mut bytes = serde_json::to_vec(message).map_err(|_| ())?;
    bytes.push(0);
    let chromes = CHROMES.lock().unwrap();
    let chrome = chromes.get(session).ok_or(())?;
    chrome.out.send(bytes).map_err(|_| ())?;
    Ok(chrome.generation)
}

/// One call of this module's own, answered through `CALLS`.
async fn call(session: &str, cdp: Option<&str>, method: &str, params: Value) -> Result<Value, String> {
    let id = NEXT_CALL.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = oneshot::channel();
    let mut message = json!({ "id": id, "method": method, "params": params });
    if let Some(cdp) = cdp {
        message["sessionId"] = json!(cdp);
    }
    // Filed before the write, under the launch it goes to, so neither a quick
    // reply nor a quick exit can land before the entry does.
    let generation = CHROMES.lock().unwrap().get(session).map(|c| c.generation);
    let Some(generation) = generation else { return Err("Chromium is not running".into()) };
    CALLS.lock().unwrap().insert(id, (generation, tx));
    if write(session, &message).is_err() {
        CALLS.lock().unwrap().remove(&id);
        return Err("Chromium is not running".into());
    }
    match tokio::time::timeout(TIMEOUT, rx).await {
        Ok(Ok(reply)) => reply,
        Ok(Err(_)) => Err("Chromium exited before answering".into()),
        Err(_) => {
            CALLS.lock().unwrap().remove(&id);
            Err(format!("{method} timed out after {}s", TIMEOUT.as_secs()))
        }
    }
}

/// A call whose answer nobody reads — sent from the reader thread, which
/// cannot wait on one.
fn fire(session: &str, cdp: &str, method: &str, params: Value) {
    let id = NEXT_CALL.fetch_add(1, Ordering::Relaxed);
    let _ = write(session, &json!({ "id": id, "sessionId": cdp, "method": method, "params": params }));
}

/// Asks the session's Chromium for a page at `url`, as tab `id` when waking a
/// discarded one. The tab is listed at once, loading, so `new_tab` finds it
/// and `wait_loaded` waits for its page; the attach fills in the rest.
async fn create_tab(session: &str, url: &str, id: Option<i32>) -> Result<i32, String> {
    chrome_for(session).await?;
    let id = id.unwrap_or_else(|| NEXT_TAB.fetch_add(1, Ordering::SeqCst));
    {
        let mut tabs = TABS.lock().unwrap();
        match tabs.iter_mut().find(|t| t.id == id) {
            Some(t) => {
                t.loading = true;
                t.target = None;
                t.cdp = None;
            }
            None => tabs.push(Tab {
                id,
                session: session.to_string(),
                target: None,
                cdp: None,
                url: url.to_string(),
                title: String::new(),
                loading: true,
            }),
        }
    }
    if let Some(chrome) = CHROMES.lock().unwrap().get_mut(session) {
        chrome.creating.push_back(id);
    }
    match call(session, None, "Target.createTarget", json!({ "url": url })).await {
        Ok(reply) => {
            let target = reply["targetId"].as_str().unwrap_or_default().to_string();
            if let Some(t) = TABS.lock().unwrap().iter_mut().find(|t| t.id == id) {
                t.target.get_or_insert(target);
            }
            Ok(id)
        }
        Err(e) => {
            if let Some(chrome) = CHROMES.lock().unwrap().get_mut(session) {
                chrome.creating.retain(|&c| c != id);
            }
            if let Some(t) = TABS.lock().unwrap().iter_mut().find(|t| t.id == id) {
                t.loading = false;
            }
            Err(format!("Chromium did not open a tab: {e}"))
        }
    }
}

/// Takes a tab's entry out. The active tab passes to the last one left, the
/// Mac's rule.
fn remove_tab(session: &str, id: i32) {
    // Before the entry goes, so it can still read the page the tab ended on.
    automation::forget(id);
    let remaining = {
        let mut tabs = TABS.lock().unwrap();
        tabs.retain(|t| t.id != id);
        tabs.iter().rev().find(|t| t.session == session).map(|t| t.id)
    };
    if active_id(session) == Some(id) {
        set_active(session, remaining);
    }
}

fn start_of(session: &str) -> Starting {
    let mut starts = STARTS.lock().unwrap();
    // A failure is for those waiting, and they hold it.
    starts.retain(|_, s| Arc::strong_count(s) > 1);
    starts.entry(session.to_string()).or_default().clone()
}

/// The session's Chromium, launched if it is not running.
async fn chrome_for(session: &str) -> Result<(), String> {
    let ready = || CHROMES.lock().unwrap().get(session).is_some_and(|c| c.ready);
    if ready() {
        return Ok(());
    }
    // The id names the profile directory.
    if session.is_empty() || !session.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
        return Err(format!("{session:?} is not a session id"));
    }
    let asked = Instant::now();
    let canvas = session == CANVAS_PROFILE.as_str();
    if canvas {
        if let Some(why) = canvas_down(&download::binary().await?) {
            return Err(why);
        }
    }
    let starting = start_of(session);
    let mut failed = starting.lock().await;
    if ready() {
        return Ok(());
    }
    if let Some((_, why)) = failed.as_ref().filter(|(at, _)| *at > asked) {
        return Err(why.clone());
    }
    let exe = download::binary().await?;
    preflight(&exe).await?;
    start_sweep();
    let profile = browser_dir().join(if canvas { "canvas-renderer" } else { session });
    std::fs::create_dir_all(&profile).map_err(|e| format!("could not create {}: {e}", profile.display()))?;
    let key = if canvas { Ok(CookieKey::built_in()) } else { cookie_key(&exe, &profile).await };
    let key = match key {
        Ok(key) => key,
        Err(why) => {
            *failed = Some((Instant::now(), why.clone()));
            return Err(why);
        }
    };
    let mut launched = {
        let _one = LAUNCH.lock().await;
        let binary = installed(&exe);
        let asked = tokio::time::Instant::now();
        let launched = start(session, &exe, &profile, key).await;
        let mut down = CANVAS_DOWN.lock().unwrap();
        match &launched {
            Ok(()) => *down = None,
            Err(why) if canvas => {
                let again = asked.elapsed() >= TIMEOUT || down.as_ref().is_some_and(|d| d.binary == binary);
                let wait = if again { RETRY_LATER } else { RETRY_SOON };
                *down = Some(Down { at: Instant::now(), wait, binary, why: why.clone() });
            }
            Err(_) => {}
        }
        launched
    };
    if launched.is_ok() && key == CookieKey::Keyring {
        launched = take_key(session).await;
    }
    if let Err(why) = &launched {
        *failed = Some((Instant::now(), why.clone()));
    }
    launched
}

/// Has Chromium ask for the keyring's key now: on its own it asks on its first page, and the keyring
/// may lock before. No other verb uses it until then.
async fn take_key(session: &str) -> Result<(), String> {
    let read = call(session, None, "Storage.getCookies", json!({}));
    let read = tokio::time::timeout(KEYRING_WAIT, read).await.unwrap_or_else(|_| Err(keyring_locked()));
    let mut chromes = CHROMES.lock().unwrap();
    if let Err(why) = read {
        chromes.remove(session);
        return Err(why);
    }
    chromes.get_mut(session).ok_or("Chromium exited")?.ready = true;
    Ok(())
}

/// The key a profile's cookies are saved with.
#[derive(Clone, Copy, PartialEq)]
enum CookieKey {
    /// Chromium's own choice, the only one off Linux.
    Default,
    /// The one built into Chromium, which every version reads whatever the desktop offers.
    BuiltIn,
    /// The desktop keyring's. A Chromium that starts without it deletes the cookies it can't read.
    Keyring,
}

impl CookieKey {
    fn built_in() -> Self {
        if cfg!(target_os = "linux") { Self::BuiltIn } else { Self::Default }
    }
}

const NEW_SESSION: &str = "A new Carbon session has a browser of its own, with no saved logins, and opens pages without the keyring.";

fn keyring_locked() -> String {
    format!(
        "This session's browser has logins saved with this machine's desktop keyring, and the keyring is locked or not \
         answering. No page was opened, and the logins are kept. Unlock the keyring on this machine, then run the command \
         again. With GNOME Keyring and no screen, run this there in bash and type the keyring's password: {UNLOCK} \
         {NEW_SESSION}"
    )
}

/// The daemon already running takes no password without `--replace`, nor one with a line end.
const UNLOCK: &str = r#"`read -rs p; printf %s "$p" | gnome-keyring-daemon --replace --unlock`."#;

fn giving_up(profile: &Path) -> String {
    format!(
        "To give up this session's saved logins instead, move {} away: that signs it out everywhere, and its browser opens \
         pages again.",
        profile.join("Default/Cookies").display()
    )
}

/// The Chromium that tries the keyring, and the copy it reads. Both go however the check ends.
struct Check<'a> {
    session: String,
    profile: &'a Path,
}

impl Drop for Check<'_> {
    fn drop(&mut self) {
        CHROMES.lock().unwrap().remove(&self.session);
        let _ = std::fs::remove_dir_all(cookies::copied(self.profile));
    }
}

/// Decided by the cookies already there, never by the desktop of the day, so a profile keeps its key.
/// Where they need the keyring's, a Chromium of its own first tries it on a copy of them.
async fn cookie_key(exe: &Path, profile: &Path) -> Result<CookieKey, String> {
    if !cfg!(target_os = "linux") {
        return Ok(CookieKey::Default);
    }
    // What a check that was killed left.
    let _ = std::fs::remove_dir_all(cookies::copied(profile));
    let sealed = cookies::sealed(profile).map_err(|why| {
        format!(
            "Carbon can't tell how the logins in {} were saved: {why}. No page was opened, and they were left as they were. \
             {NEW_SESSION} {}",
            profile.display(),
            giving_up(profile)
        )
    })?;
    if sealed.is_empty() {
        return Ok(CookieKey::BuiltIn);
    }
    let check = Check { session: uuid::Uuid::new_v4().to_string(), profile };
    let copy = cookies::copy(profile).map_err(|e| format!("could not check the saved logins in {}: {e}", profile.display()))?;
    start(&check.session, exe, &copy, CookieKey::Default).await?;
    let read = call(&check.session, None, "Storage.getCookies", json!({}));
    let read = tokio::time::timeout(KEYRING_WAIT, read).await.map_err(|_| keyring_locked())??;
    let kept = read["cookies"].as_array().into_iter().flatten().any(|c| {
        sealed.iter().any(|s| c["name"] == s.name.as_str() && c["domain"] == s.host.as_str())
    });
    if kept {
        return Ok(CookieKey::Keyring);
    }
    Err(format!(
        "This session's browser has logins saved with a desktop keyring that Chromium can't open now. No page was opened, \
         since that would delete them. Start this server where that keyring runs and is unlocked, then run the command \
         again. If the keyring was reset since, nothing can read them any more. {NEW_SESSION} {}",
        giving_up(profile)
    ))
}

async fn start(session: &str, exe: &Path, profile: &Path, key: CookieKey) -> Result<(), String> {
    // Chromium refuses to run as root with its sandbox, and a non-root user on
    // Ubuntu 23.10+ is refused the user namespaces it needs by AppArmor —
    // both measured on a real VPS. So the sandbox is tried where it can work
    // and dropped, once and for the life of the process, where Chromium says
    // it cannot. Without it a renderer exploit runs as this server's user,
    // which is what the agent's own shell already is.
    #[cfg(unix)]
    let root = unsafe { libc::geteuid() } == 0;
    #[cfg(windows)]
    let root = false;
    let sandboxed = !root && !NO_SANDBOX.load(Ordering::Relaxed);
    match launch(session, exe, profile, sandboxed, key).await {
        Err(e) if sandboxed && e.contains("No usable sandbox") => {
            eprintln!("[headless] Chromium has no usable sandbox here; running it without one");
            NO_SANDBOX.store(true, Ordering::Relaxed);
            launch(session, exe, profile, false, key).await
        }
        other => other,
    }
}

async fn launch(session: &str, exe: &Path, profile: &Path, sandboxed: bool, key: CookieKey) -> Result<(), String> {
    let asked = tokio::time::Instant::now();
    let mut flags = Vec::new();
    if !sandboxed {
        flags.push("--no-sandbox");
    }
    if key == CookieKey::BuiltIn {
        flags.push("--password-store=basic");
    }
    let (child, to_chrome, from_chrome, stderr) = spawn_chromium(exe, profile, &flags)?;

    let generation = GENERATION.fetch_add(1, Ordering::Relaxed);
    let (out, outgoing) = mpsc::channel::<Vec<u8>>();
    // Before the reader starts, or a Chromium that exits at once is gone before it is listed and its
    // calls wait out their time.
    CHROMES.lock().unwrap().insert(
        session.to_string(),
        Chrome { generation, ready: false, out, _child: child, seen: Instant::now(), creating: VecDeque::new() },
    );
    std::thread::spawn(move || {
        let mut pipe = to_chrome;
        for message in outgoing {
            if pipe.write_all(&message).is_err() {
                break;
            }
        }
    });
    {
        let owner = session.to_string();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(from_chrome);
            let mut buf = Vec::new();
            loop {
                buf.clear();
                match reader.read_until(0, &mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        if buf.last() == Some(&0) {
                            buf.pop();
                        }
                        // A closed one may have more to say, and its tabs are no longer this session's.
                        if CHROMES.lock().unwrap().get(&owner).is_none_or(|c| c.generation != generation) {
                            break;
                        }
                        hear(&owner, &buf);
                    }
                }
            }
            gone(&owner, generation);
        });
    }

    let ready = async {
        call(session, None, "Browser.getVersion", json!({})).await?;
        // A page Chromium opened on its own would attach as a tab nobody
        // asked for.
        let targets = call(session, None, "Target.getTargets", json!({})).await?;
        for t in targets["targetInfos"].as_array().into_iter().flatten().filter(|t| t["type"] == "page") {
            call(session, None, "Target.closeTarget", json!({ "targetId": t["targetId"] })).await?;
        }
        call(session, None, "Target.setDiscoverTargets", json!({ "discover": true })).await?;
        call(
            session,
            None,
            "Target.setAutoAttach",
            json!({ "autoAttach": true, "waitForDebuggerOnStart": true, "flatten": true }),
        )
        .await
    }
    .await;
    if let Err(e) = ready {
        CHROMES.lock().unwrap().remove(session);
        // Whatever it printed meanwhile was not what stopped it.
        if asked.elapsed() >= TIMEOUT {
            return Err(format!("Chromium did not start: no answer within {}s", TIMEOUT.as_secs()));
        }
        // The stderr reader may still hold the last chunk.
        tokio::time::sleep(Duration::from_millis(100)).await;
        let said = stderr.lock().unwrap().clone();
        let why = said
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .find(|l| l.contains("FATAL") || l.contains("ERROR") || l.contains("error while loading"))
            .or_else(|| said.lines().map(str::trim).filter(|l| !l.is_empty()).last())
            .map(str::to_string)
            .unwrap_or(e);
        return Err(format!("Chromium did not start: {why}"));
    }
    if let Some(chrome) = CHROMES.lock().unwrap().get_mut(session) {
        chrome.ready = key != CookieKey::Keyring;
    }
    Ok(())
}

#[cfg(unix)]
fn spawn_chromium(exe: &Path, profile: &Path, flags: &[&str]) -> Result<(Child, std::io::PipeWriter, std::io::PipeReader, Arc<Mutex<String>>), String> {
    let (to_chrome, chrome_reads) = {
        let (r, w) = std::io::pipe().map_err(|e| e.to_string())?;
        (w, r)
    };
    let (chrome_writes, from_chrome) = {
        let (r, w) = std::io::pipe().map_err(|e| e.to_string())?;
        (w, r)
    };
    let (read_fd, write_fd) = (chrome_reads.as_raw_fd(), chrome_writes.as_raw_fd());
    let mut command = tokio::process::Command::new(exe);
    command
        .arg("--remote-debugging-pipe")
        .arg({ let mut arg = std::ffi::OsString::from("--user-data-dir="); arg.push(profile); arg })
        .args([WINDOW, "--no-first-run", "--no-default-browser-check", "--mute-audio"])
        .args(flags)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    // First, or it would take back the pair handed over below.
    crate::local_servers::own_files_only(&mut command);
    // fd 3 is what Chromium reads, fd 4 what it writes. Copied clear of 3 and
    // 4 first, since either end may already sit on one of them; the copies
    // are close-on-exec and the dup2'd pair is not.
    unsafe {
        command.pre_exec(move || {
            let r = libc::fcntl(read_fd, libc::F_DUPFD_CLOEXEC, 10);
            let w = libc::fcntl(write_fd, libc::F_DUPFD_CLOEXEC, 10);
            if r < 0 || w < 0 || libc::dup2(r, 3) < 0 || libc::dup2(w, 4) < 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let mut child = command.spawn().map_err(|e| format!("could not start Chromium: {e}"))?;
    drop((chrome_reads, chrome_writes));

    let stderr = Arc::new(Mutex::new(String::new()));
    if let Some(mut pipe) = child.stderr.take() {
        let stderr = stderr.clone();
        tokio::spawn(async move {
            let mut chunk = [0u8; 2048];
            while let Ok(n @ 1..) = pipe.read(&mut chunk).await {
                let mut said = stderr.lock().unwrap();
                said.push_str(&String::from_utf8_lossy(&chunk[..n]));
                if said.len() > 16384 {
                    let cut = said.len() - 8192;
                    let cut = (cut..said.len()).find(|&i| said.is_char_boundary(i)).unwrap_or(0);
                    said.drain(..cut);
                }
            }
        });
    }
    Ok((child, to_chrome, from_chrome, stderr))
}

/// The reader reached the end of the pipe: Chromium exited. Its tabs are kept
/// as discarded, so a crash costs the page state and nothing an agent holds an
/// id to. A process already replaced or closed is left alone.
fn gone(session: &str, generation: u64) {
    let ours = {
        let mut chromes = CHROMES.lock().unwrap();
        let ours = chromes.get(session).is_some_and(|c| c.generation == generation);
        if ours {
            chromes.remove(session);
        }
        ours
    };
    if ours {
        eprintln!("[headless] Chromium for {session} exited");
        discard_tabs(session);
        // As a tab closing would: a recording stops filming a page that is
        // gone and keeps its frames for `record stop`.
        for id in tabs_of(session).iter().map(|t| t.id) {
            automation::forget(id);
        }
    }
    let mut calls = CALLS.lock().unwrap();
    let dead: Vec<i32> = calls.iter().filter(|(_, (g, _))| *g == generation).map(|(id, _)| *id).collect();
    for id in dead {
        if let Some((_, tx)) = calls.remove(&id) {
            let _ = tx.send(Err("Chromium exited".into()));
        }
    }
}

fn discard_tabs(session: &str) {
    for t in TABS.lock().unwrap().iter_mut().filter(|t| t.session == session) {
        t.discard();
    }
}

/// One message as it came off the pipe. One that can't be read fails the call it answers.
fn hear(session: &str, bytes: &[u8]) {
    let why = match automation::read(bytes) {
        Ok(message) => return dispatch(session, &message),
        Err(why) => why,
    };
    let id = answered(bytes);
    eprintln!("[headless] {why} (call {id:?}, {} bytes)", bytes.len());
    match id {
        Some(id) if id >= OWN => {
            if let Some((_, tx)) = CALLS.lock().unwrap().remove(&id) {
                let _ = tx.send(Err(why));
            }
        }
        Some(id) => automation::refuse(id, why),
        None => {}
    }
}

/// The call an unreadable message answers. Chromium writes the id ahead of everything a page can put
/// in a message, so nothing past it is looked at.
fn answered(bytes: &[u8]) -> Option<i32> {
    let rest = bytes.strip_prefix(b"{\"id\":")?;
    let end = rest.iter().position(|b| matches!(b, b',' | b'}'))?;
    std::str::from_utf8(&rest[..end]).ok()?.parse().ok()
}

/// One message off the pipe. A reply goes to whoever asked; an event updates
/// the tab it names.
fn dispatch(session: &str, message: &Value) {
    if let Some(id) = message["id"].as_i64() {
        let id = id as i32;
        let reply = match message.get("error") {
            Some(e) => Err(e["message"].as_str().unwrap_or("the page refused the command").to_string()),
            None => Ok(message.get("result").cloned().unwrap_or(Value::Null)),
        };
        if id >= OWN {
            if let Some((_, tx)) = CALLS.lock().unwrap().remove(&id) {
                let _ = tx.send(reply);
            } else if let Ok(result) = reply {
                retitle(&result["targetInfo"]);
            }
        } else if let Some(tab) = message["sessionId"].as_str().and_then(tab_by_cdp) {
            automation::answer(tab, id, reply);
        }
        return;
    }
    let params = &message["params"];
    let tab = message["sessionId"].as_str().and_then(tab_by_cdp);
    match message["method"].as_str().unwrap_or_default() {
        "Target.attachedToTarget" => attached(session, params),
        "Target.targetInfoChanged" => retitle(&params["targetInfo"]),
        // Its renderer died, so nothing on that page answers again. The tab is kept as discarded,
        // as when all of Chromium exits, and the dead page closed since a reopened tab gets a new one.
        "Target.targetCrashed" => {
            let Some(target) = params["targetId"].as_str() else { return };
            let id = TABS.lock().unwrap().iter_mut().find(|t| t.target.as_deref() == Some(target)).map(|t| {
                t.discard();
                t.id
            });
            if let Some(id) = id {
                automation::forget(id);
                let id = NEXT_CALL.fetch_add(1, Ordering::Relaxed);
                let _ = write(session, &json!({ "id": id, "method": "Target.closeTarget", "params": { "targetId": target } }));
            }
        }
        // The page closed itself: `window.close()`, a popup done with OAuth.
        "Target.targetDestroyed" => {
            let target = params["targetId"].as_str();
            let id = TABS.lock().unwrap().iter().find(|t| t.target.as_deref() == target && t.cdp.is_some()).map(|t| t.id);
            if let Some(id) = id {
                remove_tab(session, id);
            }
        }
        // The main frame's id is its target's.
        "Page.frameStartedLoading" | "Page.frameStoppedLoading" | "Page.loadEventFired" => {
            let started = message["method"] == "Page.frameStartedLoading";
            let frame = params["frameId"].as_str();
            let target = {
                let mut tabs = TABS.lock().unwrap();
                let Some(t) = tabs.iter_mut().find(|t| Some(t.id) == tab) else { return };
                if frame.is_some() && frame != t.target.as_deref() {
                    return;
                }
                t.loading = started;
                t.target.clone()
            };
            // `targetInfoChanged` lands as the navigation commits, before the
            // page has a `<title>`, and nothing announces one later — so it is
            // asked for once the page has loaded, the reply read in the `id`
            // arm above.
            if message["method"] == "Page.loadEventFired" {
                if let Some(target) = target {
                    let id = NEXT_CALL.fetch_add(1, Ordering::Relaxed);
                    let _ = write(session, &json!({ "id": id, "method": "Target.getTargetInfo", "params": { "targetId": target } }));
                }
            }
        }
        "Runtime.consoleAPICalled" => {
            let Some(tab) = tab else { return };
            let text = params["args"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|a| match &a["value"] {
                    Value::String(s) => s.clone(),
                    Value::Null => a["description"].as_str().unwrap_or("undefined").to_string(),
                    v => v.to_string(),
                })
                .collect::<Vec<_>>()
                .join(" ");
            let error = matches!(params["type"].as_str(), Some("error" | "assert"));
            automation::log(tab, error, text);
        }
        "Runtime.exceptionThrown" => {
            let Some(tab) = tab else { return };
            let details = &params["exceptionDetails"];
            let text = details["exception"]["description"]
                .as_str()
                .or_else(|| details["text"].as_str())
                .unwrap_or("uncaught exception");
            automation::log(tab, true, text.to_string());
        }
        // An open dialog blocks every `Runtime.evaluate` until answered, and
        // nobody is there to answer it.
        "Page.javascriptDialogOpening" => {
            let (Some(tab), Some(cdp)) = (tab, message["sessionId"].as_str()) else { return };
            let kind = params["type"].as_str().unwrap_or("dialog");
            automation::log(tab, false, format!("[{kind}] {} (accepted)", params["message"].as_str().unwrap_or("")));
            fire(session, cdp, "Page.handleJavaScriptDialog", json!({ "accept": true, "promptText": params["defaultPrompt"] }));
        }
        _ => {}
    }
}

/// A target's url and title onto the tab showing it.
fn retitle(info: &Value) {
    let Some(target) = info["targetId"].as_str() else { return };
    if let Some(t) = TABS.lock().unwrap().iter_mut().find(|t| t.target.as_deref() == Some(target)) {
        t.url = info["url"].as_str().unwrap_or_default().to_string();
        t.title = info["title"].as_str().unwrap_or_default().to_string();
    }
}

fn tab_by_cdp(cdp: &str) -> Option<i32> {
    TABS.lock().unwrap().iter().find(|t| t.cdp.as_deref() == Some(cdp)).map(|t| t.id)
}

/// A target paused on its start: a page is filed as a tab — the one asked for,
/// or a popup of its own — its domains enabled, and it is let go.
fn attached(session: &str, params: &Value) {
    let Some(cdp) = params["sessionId"].as_str() else { return };
    let info = &params["targetInfo"];
    if info["type"] != "page" {
        fire(session, cdp, "Runtime.runIfWaitingForDebugger", json!({}));
        return;
    }
    let target = info["targetId"].as_str().unwrap_or_default().to_string();
    let popup = info["openerId"].as_str().is_some();
    let id = {
        let mut chromes = CHROMES.lock().unwrap();
        let creating = chromes.get_mut(session).map(|c| &mut c.creating);
        let mut tabs = TABS.lock().unwrap();
        let known = tabs.iter().find(|t| t.target.as_deref() == Some(target.as_str())).map(|t| t.id);
        let id = match (known, creating) {
            (Some(id), Some(creating)) => {
                creating.retain(|&c| c != id);
                Some(id)
            }
            (Some(id), None) => Some(id),
            (None, Some(creating)) if !popup => creating.pop_front(),
            _ => None,
        };
        let id = id.unwrap_or_else(|| {
            let id = NEXT_TAB.fetch_add(1, Ordering::SeqCst);
            tabs.push(Tab {
                id,
                session: session.to_string(),
                target: None,
                cdp: None,
                url: String::new(),
                title: String::new(),
                loading: true,
            });
            id
        });
        if let Some(t) = tabs.iter_mut().find(|t| t.id == id) {
            t.target = Some(target);
            t.cdp = Some(cdp.to_string());
            t.url = info["url"].as_str().unwrap_or_default().to_string();
            t.title = info["title"].as_str().unwrap_or_default().to_string();
        }
        popup.then_some(id)
    };
    // A popup is the tab the page just opened, as on the Mac.
    if let Some(id) = id {
        set_active(session, Some(id));
    }
    for (method, params) in [
        ("Page.enable", json!({})),
        ("Runtime.enable", json!({})),
        ("Emulation.setFocusEmulationEnabled", json!({ "enabled": true })),
        ("Runtime.runIfWaitingForDebugger", json!({})),
    ] {
        fire(session, cdp, method, params);
    }
}

/// Before the first launch: whether this machine can run Chromium at all, so
/// the agent reads which libraries are missing rather than a crash. `ldd`
/// names every missing library where Chromium's loader names the first; with
/// no fontconfig config Chromium aborts on its first page instead.
async fn preflight(exe: &Path) -> Result<(), String> {
    if !cfg!(target_os = "linux") {
        return Ok(());
    }
    static PASSED: AtomicBool = AtomicBool::new(false);
    if PASSED.load(Ordering::Relaxed) {
        return Ok(());
    }
    let mut missing: Vec<String> = match tokio::process::Command::new("ldd").arg(exe).output().await {
        Ok(out) => String::from_utf8_lossy(&out.stdout)
            .lines()
            .filter(|l| l.contains("not found"))
            .filter_map(|l| l.split_whitespace().next().map(str::to_string))
            .collect(),
        // No `ldd` to ask: Chromium's own loader error will have to do.
        Err(_) => Vec::new(),
    };
    if !Path::new("/etc/fonts/fonts.conf").exists() {
        missing.push("fontconfig".into());
    }
    if missing.is_empty() {
        PASSED.store(true, Ordering::Relaxed);
        return Ok(());
    }
    Err(format!(
        "Chromium needs system libraries this server lacks ({}). Run `carbon setup` there and pick \
         Browser for agents, then try again.",
        missing.join(", ")
    ))
}

/// Every minute, closes the Chromium of each session unused for
/// `DISCARD_AFTER`. Not while recording, being driven or mid-screenshot.
fn start_sweep() {
    static STARTED: AtomicBool = AtomicBool::new(false);
    if STARTED.swap(true, Ordering::Relaxed) {
        return;
    }
    crate::spawn(async {
        loop {
            tokio::time::sleep(Duration::from_secs(60)).await;
            if automation::capturing() {
                continue;
            }
            let idle: Vec<String> = CHROMES
                .lock()
                .unwrap()
                .iter()
                .filter(|(_, c)| c.seen.elapsed() >= DISCARD_AFTER)
                .map(|(s, _)| s.clone())
                .collect();
            for session in idle {
                close_unused(&session);
            }
        }
    });
}

/// Closes a session's Chromium and keeps its tabs as discarded, unless something still uses it.
fn close_unused(session: &str) {
    let recording = tabs_of(session).iter().any(|t| automation::parked(t.id).is_some());
    if recording || automation::driving(session) {
        return;
    }
    // Held through the close, so no render starts on a Chromium about to go.
    let _unused = if session == CANVAS_PROFILE.as_str() {
        let Ok(all) = CANVAS_RENDERS.try_acquire_many(CANVAS_SLOTS) else { return };
        Some(all)
    } else {
        None
    };
    eprintln!("[headless] closing Chromium for {session}, unused for {}m", DISCARD_AFTER.as_secs() / 60);
    CHROMES.lock().unwrap().remove(session);
    discard_tabs(session);
}

/// Closes a session's Chromium and forgets its tabs, for settle and delete.
pub fn close_session(session: &str) {
    automation::drop_recording(session);
    CHROMES.lock().unwrap().remove(session);
    let ids: Vec<i32> = TABS.lock().unwrap().iter().filter(|t| t.session == session).map(|t| t.id).collect();
    TABS.lock().unwrap().retain(|t| t.session != session);
    for id in ids {
        automation::forget(id);
    }
    set_active(session, None);
}

#[cfg(test)]
#[test]
fn a_larger_canvas_takes_more_of_the_renderer() {
    let slots = |bytes: usize| canvas_slots(&json!(["x".repeat(bytes), "{}", "", [1440, 900]]));
    assert_eq!([1 << 10, 10 << 20, 16 << 20, 64 << 20].map(slots), [1, 1, 2, CANVAS_SLOTS]);
}

#[cfg(all(test, unix))]
#[path = "fake_chromium_tests.rs"]
mod fake_chromium_tests;

#[cfg(test)]
#[tokio::test]
#[ignore = "requires Carbon's installed Chromium runtime"]
async fn open_reuses_idle_tab_after_close() {
    use carbon_proto::BrowserAction::{Close, Open, TabNew, Tabs};
    let session = uuid::Uuid::now_v7().to_string();
    let run = |action| automation::run(&session, action, false);
    let (_, first) = run(TabNew { url: None }).await.unwrap();
    let (_, second) = run(TabNew { url: None }).await.unwrap();
    assert_ne!(first["id"], second["id"]);
    run(Close).await.unwrap();
    run(Open { url: "about:blank".into() }).await.unwrap();
    let (_, tabs) = run(Tabs).await.unwrap();
    close_session(&session);
    assert_eq!(tabs.as_array().unwrap().len(), 1, "{tabs}");
    assert_eq!(tabs[0]["id"], first["id"]);
    assert_eq!(tabs[0]["active"], true);
}

#[cfg(test)]
#[tokio::test]
async fn listing_tabs_does_not_claim_the_readers_page() {
    let session = uuid::Uuid::now_v7().to_string();
    let ids = [0, 1].map(|_| NEXT_TAB.fetch_add(1, Ordering::SeqCst));
    TABS.lock().unwrap().extend(ids.map(|id| Tab {
        id,
        session: session.clone(),
        target: None,
        cdp: None,
        url: "https://example.com/".into(),
        title: String::new(),
        loading: false,
    }));
    set_active(&session, Some(ids[0]));
    automation::run(&session, carbon_proto::BrowserAction::Tabs, false).await.unwrap();
    set_active(&session, Some(ids[1]));
    let (_, tabs) = automation::run(&session, carbon_proto::BrowserAction::Tabs, false).await.unwrap();
    close_session(&session);
    assert_eq!(tabs[1]["active"], true, "{tabs}");
}

#[cfg(test)]
#[tokio::test]
#[ignore = "requires Carbon's installed Chromium runtime"]
async fn snapshot_cuts_before_an_emoji_and_leaves_what_fits() {
    use carbon_proto::BrowserAction::{Eval, Snapshot, TabNew};
    let session = uuid::Uuid::now_v7().to_string();
    let run = |action| automation::run(&session, action, false);
    run(TabNew { url: None }).await.unwrap();
    let js = "document.body.innerHTML = '<button></button><button></button><input>'; const [long, own] = document.querySelectorAll('button'); \
        long.textContent = 'a'.repeat(79) + '😀'; own.textContent = 'own \\ud83d'; document.querySelector('input').value = 'b'.repeat(59) + '😀'";
    run(Eval { js: js.into() }).await.unwrap();
    let (text, _) = run(Snapshot { interactive: true, compact: false, selector: None }).await.unwrap();
    close_session(&session);
    let named = [format!("button \"{}\"", "a".repeat(79)), "button \"own \u{fffd}\"".into(), format!("value=\"{}\"", "b".repeat(59))];
    assert!(named.iter().all(|name| text.contains(name)), "{text}");
}

#[cfg(test)]
#[tokio::test]
#[ignore = "requires Carbon's installed Chromium runtime"]
async fn open_reuses_a_discarded_tab_without_requesting_its_old_page() {
    use axum::{routing::get, Router};
    use carbon_proto::BrowserAction::Open;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let old = Arc::new(AtomicBool::new(false));
    let requested = old.clone();
    let app = Router::new()
        .route("/old", get(move || async move { requested.store(true, Ordering::SeqCst); "old" }))
        .route("/new", get(|| async { "new" }));
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let session = uuid::Uuid::now_v7().to_string();
    let id = NEXT_TAB.fetch_add(1, Ordering::SeqCst);
    TABS.lock().unwrap().push(Tab {
        id,
        session: session.clone(),
        target: None,
        cdp: None,
        url: format!("{origin}/old"),
        title: String::new(),
        loading: false,
    });
    let url = format!("{origin}/new");
    let (_, page) = automation::run(&session, Open { url: url.clone() }, false).await.unwrap();
    let tabs = tabs_of(&session);
    close_session(&session);
    server.abort();
    assert_eq!(page["url"], url);
    assert_eq!(tabs.len(), 1);
    assert_eq!(tabs[0].id, id);
    assert!(!old.load(Ordering::SeqCst));
}

#[cfg(test)]
#[tokio::test]
#[ignore = "requires Carbon's installed Chromium runtime and recording support"]
async fn open_does_not_silently_leave_the_recorded_tab() {
    use carbon_proto::BrowserAction::{Open, RecordStart, TabNew, Tabs};
    let session = uuid::Uuid::now_v7().to_string();
    let run = |action| automation::run(&session, action, false);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/", listener.local_addr().unwrap());
    let app = axum::Router::new().route("/", axum::routing::get(|| async { "recording" }));
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let (_, first) = run(TabNew { url: Some(url.clone()) }).await.unwrap();
    run(RecordStart).await.unwrap();
    run(Open { url }).await.unwrap();
    let result = run(Open { url: "about:blank".into() }).await;
    let (_, tabs) = run(Tabs).await.unwrap();
    close_session(&session);
    server.abort();
    assert!(result.unwrap_err().contains("record stop"));
    assert_eq!(tabs.as_array().unwrap().len(), 1);
    assert_eq!(tabs[0]["id"], first["id"]);
    assert_eq!(tabs[0]["active"], true);
}

/// With a bus and a keyring of its own, so this machine's are never asked.
#[cfg(all(test, target_os = "linux"))]
#[tokio::test]
#[ignore = "requires Carbon's installed Chromium runtime, dbus-daemon and gnome-keyring-daemon"]
async fn logins_outlive_every_state_of_the_keyring() {
    use axum::http::{header, HeaderMap};
    use axum::routing::get;
    use carbon_proto::BrowserAction::Open;
    use std::process::{Child, Command};
    const DIR: &str = "CARBON_KEYRING_TEST_DIR";
    let Some(dir) = std::env::var_os(DIR).map(PathBuf::from) else {
        // The bus is named by the environment, which the other tests share.
        let dir = std::env::temp_dir().join(format!("carbon-keyring-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let run = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "headless::logins_outlive_every_state_of_the_keyring", "--ignored"])
            .env(DIR, &dir)
            .env("DBUS_SESSION_BUS_ADDRESS", format!("unix:path={}/bus", dir.display()))
            .output()
            .unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        let said = String::from_utf8_lossy(&run.stdout);
        assert!(run.status.success() && said.contains("1 passed"), "{said}{}", String::from_utf8_lossy(&run.stderr));
        return;
    };

    struct Daemon(Child);
    impl Daemon {
        fn signal(&self, signal: i32) {
            unsafe { libc::kill(self.0.id() as i32, signal) };
        }
    }
    impl Drop for Daemon {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    let config = dir.join("bus.conf");
    std::fs::write(&config, format!(
        r#"<busconfig><type>session</type><listen>unix:path={}/bus</listen><policy context="default">
        <allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>"#,
        dir.display()
    )).unwrap();
    let _bus = Daemon(Command::new("dbus-daemon").arg("--nofork").arg(format!("--config-file={}", config.display())).spawn().unwrap());
    let unlocked = || {
        let mut daemon = Command::new("gnome-keyring-daemon")
            .args(["--foreground", "--components=secrets", "--unlock"])
            .arg(format!("--control-directory={}", dir.display()))
            .env("HOME", &dir)
            .env("XDG_DATA_HOME", dir.join("data"))
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        daemon.stdin.take().unwrap().write_all(b"password").unwrap();
        std::thread::sleep(Duration::from_secs(1));
        Daemon(daemon)
    };

    let sent = Arc::new(Mutex::new(String::new()));
    let seen = sent.clone();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let app = axum::Router::new()
        .route("/login", get(|| async { ([(header::SET_COOKIE, "login=yes; Max-Age=86400")], "signed in") }))
        .route("/", get(move |headers: HeaderMap| async move {
            *seen.lock().unwrap() = headers.get(header::COOKIE).map(|c| c.to_str().unwrap().to_string()).unwrap_or_default();
            "home"
        }));
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let open = async |session: &str, path: &str| {
        sent.lock().unwrap().clear();
        automation::run(session, Open { url: format!("{origin}{path}") }, false).await.map(|_| sent.lock().unwrap().clone())
    };
    // Closed as by a quit, which writes the cookies out.
    let quit = async |session: &str| {
        let _ = call(session, None, "Browser.close", json!({})).await;
        while alive(session) {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        close_session(session);
    };
    let exe = download::binary().await.unwrap();
    let [old, new] = [0, 1].map(|_| uuid::Uuid::now_v7().to_string());
    let profile = |session: &str| browser_dir().join(session);
    // Chromium as the version before this rule started it.
    let before = async |session: &str| {
        std::fs::create_dir_all(profile(session)).unwrap();
        start(session, &exe, &profile(session), CookieKey::Default).await.unwrap();
    };

    let keyring = unlocked();
    before(&old).await;
    open(&old, "/login").await.unwrap();
    quit(&old).await;
    assert_eq!(cookies::sealed(&profile(&old)).unwrap().len(), 1);

    keyring.signal(libc::SIGSTOP);
    let asked = Instant::now();
    let why = open(&old, "/").await.unwrap_err();
    assert!(why.contains("keyring is locked") && asked.elapsed() < Duration::from_secs(15), "{:?} {why}", asked.elapsed());
    open(&new, "/login").await.unwrap();
    quit(&new).await;
    drop(keyring);
    let why = open(&old, "/").await.unwrap_err();
    assert!(why.contains("can't open now"), "{why}");
    assert_eq!(open(&new, "/").await.unwrap(), "login=yes");
    quit(&new).await;

    let _keyring = unlocked();
    for session in [&old, &old, &new] {
        assert_eq!(open(session, "/").await.unwrap(), "login=yes");
        quit(session).await;
    }
    for session in [&old, &new] {
        before(session).await;
        assert_eq!(open(session, "/").await.unwrap(), "login=yes");
        quit(session).await;
        std::fs::remove_dir_all(profile(session)).unwrap();
    }
}

#[cfg(test)]
mod canvas_message_tests {
    use super::*;

    #[test]
    fn a_canvas_is_measured_as_its_message_carries_it() {
        let all: String = (0..0x80u8).map(char::from).chain("é🌱".chars()).collect();
        let twice = json!(json!(all).to_string()).to_string();
        // Less the outer quotes, and the inner pair with its two escapes.
        assert_eq!(quoted_twice(&all), twice.len() - 6);
        assert!(fits_canvas_renderer(&[&"a".repeat(90 << 20), "{}"]));
        assert!(!fits_canvas_renderer(&[&"a".repeat(90 << 20), &"\"".repeat(3 << 20)]));
    }
}
