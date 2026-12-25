//! Tells Carbon's own extension which tabs there are, and does what the other
//! extensions ask of them through it.

use super::super::{EXTENSION, activate, automation, browser_close, emit, extension_windows, load, web_since, LoadTarget};
use super::{bridge, popup, LOADED};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

/// What Chromium calls each tab's page. It is also its main frame's id, which
/// is how a tab is asked for it.
static TARGETS: Mutex<Option<HashMap<i32, String>>> = Mutex::new(None);
/// The tab numbers extensions use, for tabs that show an extension's own page.
/// Chromium tells Carbon's extension every other tab's.
static NUMBERS: Mutex<Option<HashMap<i32, i64>>> = Mutex::new(None);
/// A session's window number, by its place.
static WINDOWS: Mutex<Vec<String>> = Mutex::new(Vec::new());
/// The session last on screen: still "the current window" while the pane is
/// shut.
static FRONT: Mutex<Option<String>> = Mutex::new(None);
static WAITING: AtomicBool = AtomicBool::new(false);
static PUSHING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
/// A burst of changes, a page loading, is told once.
const SETTLE: Duration = Duration::from_millis(40);

fn any() -> bool {
    LOADED.lock().unwrap().as_ref().is_some_and(|loaded| !loaded.is_empty())
}

/// The session whose browser the reader is looking at, or last was.
pub fn front() -> Option<String> {
    let (all, shown) = extension_windows();
    shown.or_else(|| FRONT.lock().unwrap().clone()).or_else(|| all.into_iter().next().map(|w| w.session))
}

/// The session in front, and the tab it shows.
pub fn in_front() -> (Option<String>, Option<i32>) {
    let session = front();
    let window = extension_windows().0.into_iter().find(|w| Some(&w.session) == session.as_ref());
    let tab = window.and_then(|w| w.tabs.into_iter().find(|t| t.active)).map(|t| t.id);
    (session, tab)
}

/// The name Carbon's extension knows a tab by.
pub async fn name_of(tab: Option<i32>) -> Option<String> {
    target_of(tab?).await
}

/// Something about the tabs changed. Costs nothing with no extension installed.
pub fn changed() {
    if !any() || WAITING.swap(true, Ordering::AcqRel) {
        return;
    }
    tauri::async_runtime::spawn(async {
        tokio::time::sleep(SETTLE).await;
        WAITING.store(false, Ordering::Release);
        if let Err(e) = push().await {
            eprintln!("cef: could not tell extensions about the tabs: {e}");
        }
    });
}

pub fn forget(tab: i32) {
    if let Some(targets) = TARGETS.lock().unwrap().as_mut() {
        targets.remove(&tab);
    }
    if let Some(numbers) = NUMBERS.lock().unwrap().as_mut() {
        numbers.remove(&tab);
    }
}

/// Asks the page, whose shim knows. None while it is still loading.
async fn number_of(tab: i32) -> Option<i64> {
    if let Some(known) = NUMBERS.lock().unwrap().as_ref().and_then(|n| n.get(&tab).copied()) {
        return Some(known);
    }
    let asked = json!({ "expression": "globalThis.carbonShim?.()", "awaitPromise": true, "returnByValue": true });
    let answer = tokio::time::timeout(Duration::from_secs(2), automation::cdp(tab, "Runtime.evaluate", asked)).await.ok()?.ok()?;
    let number = answer["result"]["value"].as_i64()?;
    NUMBERS.lock().unwrap().get_or_insert_default().insert(tab, number);
    Some(number)
}

async fn target_of(tab: i32) -> Option<String> {
    if let Some(known) = TARGETS.lock().unwrap().as_ref().and_then(|t| t.get(&tab).cloned()) {
        return Some(known);
    }
    let tree = automation::cdp(tab, "Page.getFrameTree", json!({})).await.ok()?;
    let target = tree["frameTree"]["frame"]["id"].as_str()?.to_owned();
    TARGETS.lock().unwrap().get_or_insert_default().insert(tab, target.clone());
    Some(target)
}

fn tab_at(target: &str) -> Result<i32, String> {
    let targets = TARGETS.lock().unwrap();
    targets.iter().flatten().find(|(_, t)| *t == target).map(|(tab, _)| *tab).ok_or_else(|| "That tab closed.".into())
}

fn number(session: &str) -> usize {
    let mut windows = WINDOWS.lock().unwrap();
    let place = windows.iter().position(|w| w == session).unwrap_or_else(|| {
        windows.push(session.to_owned());
        windows.len() - 1
    });
    // Clear of 0, which code tends to take for "none".
    place + 1
}

async fn push() -> Result<(), String> {
    let _one = PUSHING.lock().await;
    let unknown = send().await?;
    if unknown.is_empty() {
        return Ok(());
    }
    // A page brought up ahead of time takes over under a name of its own.
    TARGETS.lock().unwrap().iter_mut().for_each(|targets| targets.retain(|_, target| !unknown.contains(target)));
    send().await.map(drop)
}

/// Sends every tab, and answers with the names Chromium did not know.
async fn send() -> Result<Vec<String>, String> {
    let (all, shown) = extension_windows();
    let front = {
        let mut front = FRONT.lock().unwrap();
        if shown.is_some() {
            *front = shown;
        }
        front.clone()
    };
    let mut windows = Vec::new();
    for window in all {
        let mut tabs = Vec::new();
        for tab in window.tabs {
            let Some(target) = target_of(tab.id).await else { continue };
            let number = if tab.url.starts_with(EXTENSION) { number_of(tab.id).await } else { None };
            tabs.push(json!({ "target": target, "number": number, "active": tab.active, "url": tab.url, "title": tab.title, "icon": tab.icon, "loading": tab.loading }));
        }
        let focused = front.as_deref() == Some(&window.session);
        windows.push(json!({ "id": number(&window.session), "focused": focused, "width": window.width, "height": window.height, "tabs": tabs }));
    }
    let unknown = bridge::run(format!("carbon.tabs({})", Value::from(windows))).await?;
    Ok(unknown.as_array().into_iter().flatten().filter_map(|t| t.as_str().map(str::to_owned)).collect())
}

/// Something Chromium said: Carbon's extension asking for one of these.
pub fn heard(message: Value) {
    if message["method"] != "Runtime.bindingCalled" {
        return;
    }
    let Some(session) = message["sessionId"].as_str().map(str::to_owned) else { return };
    let Some(asked) = message["params"]["payload"].as_str().and_then(|p| serde_json::from_str::<Value>(p).ok()) else { return };
    tauri::async_runtime::spawn(async move {
        let (value, error) = match answer(&asked).await {
            Ok(value) => (value, Value::Null),
            Err(error) => (Value::Null, json!(error)),
        };
        let _ = bridge::run_in(&session, &format!("carbon.answer({}, {value}, {error})", asked["id"])).await;
    });
}

async fn answer(asked: &Value) -> Result<Value, String> {
    let target = || tab_at(asked["target"].as_str().unwrap_or(""));
    let session = |tab| super::super::session_of(tab).ok_or("That tab closed.");
    match asked["op"].as_str().unwrap_or("") {
        "create" => {
            let front = front().ok_or("No browser is open in Carbon.")?;
            let (url, active) = (asked["url"].as_str().unwrap_or("about:blank").to_owned(), asked["active"] != false);
            let own = url.starts_with(EXTENSION);
            // It waits on the main thread's answer.
            let tab = tauri::async_runtime::spawn_blocking(move || load(front, url, LoadTarget::Reader(None), active)).await.map_err(|e| e.to_string())??;
            if active {
                popup::dismiss();
            }
            for _ in 0..50 {
                let target = target_of(tab).await;
                if let Some(target) = target.filter(|_| !own || NUMBERS.lock().unwrap().iter().flatten().any(|(known, _)| *known == tab)) {
                    push().await?;
                    return Ok(json!({ "target": target }));
                }
                if own {
                    number_of(tab).await;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            Err("Chromium did not open a tab.".into())
        }
        "close" => {
            let tab = target()?;
            browser_close(session(tab)?, tab).map(|()| Value::Null)
        }
        "activate" => {
            let tab = target()?;
            activate(session(tab)?, tab, false)?;
            popup::dismiss();
            push().await.map(|()| Value::Null)
        }
        "capture" => {
            let mut wanted = json!({ "format": asked["format"] });
            if asked["quality"].is_number() {
                wanted["quality"] = asked["quality"].clone();
            }
            // The page it asked about may have given way, and no extension
            // gets a picture of another's page.
            const GONE: &str = "No active web contents to capture.";
            let tab = target()?;
            let front = front();
            let in_front = extension_windows().0.iter().any(|w| Some(&w.session) == front.as_ref() && w.tabs.iter().any(|t| t.id == tab && t.active));
            let before = web_since(tab).filter(|_| in_front).ok_or(GONE)?;
            let taken = automation::cdp(tab, "Page.captureScreenshot", wanted).await?;
            if web_since(tab) == Some(before) { Ok(taken) } else { Err(GONE.into()) }
        }
        "popup" => {
            emit("browser_extension_popup", json!({ "id": asked["extension"] }));
            Ok(Value::Null)
        }
        other => Err(format!("Carbon does not know how to {other}.")),
    }
}
