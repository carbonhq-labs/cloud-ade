//! Saved passwords in Carbon's browser. A Mac's alone for now.
//!
//! A script beside each page (`watch.js`) says when a sign-in form is there and
//! what was sent off; `signin` decides what that means; `vault` keeps the
//! logins; `import` brings in another browser's.
//!
//! **No event carries a password.** The frontend and the agents hear of a site
//! and a username. The value goes from the vault to the page, or, once macOS
//! has checked who is asking, to the clipboard or the vault's own panel.
//!
//! **The lock covers looking at the vault, not using it**: filling a page and
//! answering an agent's card stay one click.
//!
//! **Nothing is filled until the reader says so**, unlike Chrome, which fills
//! as a page loads: here an agent may be reading the same page.

use super::{automation, browser_dir, emit, on_main, session_of, shared_context};
use cef::*;
use import::Cookie as Imported;
use serde::{Deserialize, Serialize};
use serde_json::json;
use signin::{Fields, Heard, Held, Signin};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};
use uuid::Uuid;
use vault::{origin_of, Agents, Change, Draft, Replaces, Summary, Vault};

#[path = "codes.rs"]
mod codes;
#[path = "icon.rs"]
mod icon;
#[path = "import.rs"]
mod import;
#[path = "keys.rs"]
mod keys;
#[path = "signin.rs"]
mod signin;
#[path = "vault.rs"]
mod vault;

const WATCH_JS: &str = include_str!("watch.js");

struct Watched {
    signin: Signin,
    /// The script's world in the page on screen.
    world: Option<i64>,
}

static PAGES: Mutex<Option<HashMap<i32, Watched>>> = Mutex::new(None);
static VAULT: Mutex<Option<Vault>> = Mutex::new(None);
/// The Keychain said no. A page showing a sign-in form must not ask again;
/// the reader pressing something may.
static LOCKED: AtomicBool = AtomicBool::new(false);

fn page<R>(tab: i32, f: impl FnOnce(&mut Watched) -> R) -> R {
    let mut pages = PAGES.lock().unwrap();
    f(pages.get_or_insert_with(HashMap::new).entry(tab).or_insert_with(|| Watched { signin: Signin::default(), world: None }))
}

fn now() -> u64 {
    chrono::Utc::now().timestamp_millis().try_into().unwrap_or(0)
}

/// Runs `f` on the vault, opening it first. On a thread that may wait: the
/// Keychain can stop to ask the reader.
async fn vault<R: Send + 'static>(f: impl FnOnce(&mut Vault) -> Result<R, String> + Send + 'static) -> Result<R, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut held = VAULT.lock().unwrap();
        if held.is_none() {
            let dir = browser_dir();
            let opened = Vault::open(dir.join("carbon-passwords.bin"), &*keys::store(&dir));
            // Another Carbon having it passes by itself.
            LOCKED.store(opened.as_ref().is_err_and(|e| e != vault::BUSY), Ordering::Relaxed);
            *held = Some(opened?);
        }
        f(held.as_mut().unwrap())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The same for what a page asks on its own, which stays quiet about failing.
async fn quietly<R: Send + 'static>(f: impl FnOnce(&mut Vault) -> R + Send + 'static) -> Option<R> {
    if LOCKED.load(Ordering::Relaxed) {
        return None;
    }
    vault(|v| Ok(f(v))).await.ok()
}

/// Puts the script in a tab's new page. Main thread, as the page commits.
pub fn watch(tab: i32, url: &str) {
    let eligible = origin_of(url).is_some();
    page(tab, |p| {
        p.signin.moved();
        p.world = None;
    });
    tauri::async_runtime::spawn(async move {
        tell(tab).await;
        if eligible {
            let _ = follow(tab).await;
        } else {
            // No script here to say the password form is gone.
            tokio::time::sleep(Duration::from_secs(1)).await;
            hear(tab, Heard::Gone { origin: String::new(), door: false }).await;
        }
    });
}

/// Tells every pane again, since who offers on pages changed.
pub fn refresh() {
    let tabs: Vec<i32> = PAGES.lock().unwrap().iter().flat_map(|pages| pages.keys().copied()).collect();
    tauri::async_runtime::spawn(async move {
        for tab in tabs {
            tell(tab).await;
        }
    });
}

/// Drops what is held for a tab whose browser closed.
pub fn forget(tab: i32) {
    if let Some(pages) = PAGES.lock().unwrap().as_mut() {
        pages.remove(&tab);
    }
}

/// `None` while what Carbon filled is still in the tab's page, where an agent
/// reading or picturing it would get the value. Two equal answers mean it was
/// never there in between.
pub fn open_since(tab: i32) -> Option<u64> {
    PAGES.lock().unwrap().as_ref().and_then(|p| p.get(&tab)).map_or(Some(0), |p| p.signin.open_since())
}

/// Clears up after an import the last quit cut short, and locks the vault
/// before the Mac sleeps, so waking never shows what was on screen.
pub fn init() {
    use objc2_app_kit::{NSWorkspace, NSWorkspaceWillSleepNotification};
    std::thread::spawn(|| std::fs::remove_dir_all(import_dir()));
    let block = block2::RcBlock::new(|_: std::ptr::NonNull<objc2_foundation::NSNotification>| lock());
    let center = NSWorkspace::sharedWorkspace().notificationCenter();
    // SAFETY: AppKit's own name, no object filter, and the posting thread.
    let observer = unsafe {
        center.addObserverForName_object_queue_usingBlock(Some(NSWorkspaceWillSleepNotification), None, None, &block)
    };
    std::mem::forget(observer);
}

/// Takes back what must not outlive the app. Threads end with the process and
/// run no destructor, so what they would have cleaned up is done here.
pub fn quit() {
    keys::clear_copied();
    let _ = std::fs::remove_dir_all(import_dir());
}

fn import_dir() -> PathBuf {
    browser_dir().join("importing")
}

/// Listens to one page until it is left, which ends the question it holds.
async fn follow(tab: i32) -> Result<(), String> {
    let tree = automation::cdp(tab, "Page.getFrameTree", json!({})).await?;
    let world = automation::cdp(
        tab,
        "Page.createIsolatedWorld",
        json!({ "frameId": tree["frameTree"]["frame"]["id"], "worldName": "carbon" }),
    )
    .await?["executionContextId"]
        .as_i64()
        .ok_or("no world")?;
    automation::cdp(tab, "Runtime.evaluate", json!({ "contextId": world, "expression": WATCH_JS })).await?;
    page(tab, |p| p.world = Some(world));
    loop {
        let next = json!({ "contextId": world, "expression": "__carbon.next()", "awaitPromise": true, "returnByValue": true });
        let mut reply = automation::cdp_whenever(tab, "Runtime.evaluate", next).await?;
        match serde_json::from_value(reply["result"]["value"].take()) {
            // The last page's word on what it holds says nothing of this one.
            Ok(Heard::Fields { .. }) if page(tab, |p| p.world) != Some(world) => {}
            Ok(heard) => hear(tab, heard).await,
            // Null: a newer listener took over.
            Err(_) => return Ok(()),
        }
    }
}

async fn hear(tab: i32, heard: Heard) {
    let sent = matches!(heard, Heard::Submit { .. } | Heard::Provider { .. });
    let quiet = sent || matches!(heard, Heard::Name { .. });
    let through = page(tab, |p| p.signin.hear(heard));
    if sent {
        // Beside the listening, which a slow icon must not hold up.
        tauri::async_runtime::spawn(async move {
            let icon = icon::of(tab).await;
            page(tab, |p| p.signin.icon(icon));
        });
    }
    for held in through {
        if judge(tab, held).await {
            break;
        }
    }
    if !quiet {
        tell(tab).await;
    }
}

/// Offers to keep a sign-in, where there is something to keep.
async fn judge(tab: i32, held: Held) -> bool {
    if super::extensions::fills_passwords() || origin_of(&held.origin).as_deref() != Some(held.origin.as_str()) {
        return false;
    }
    let Some((held, change)) = quietly(move |v| {
        let change = match &held.provider {
            Some(provider) => v.judge_provider(&held.origin, provider),
            None => v.judge(&held.origin, &held.username, &held.password),
        };
        (held, change)
    })
    .await
    else {
        return false;
    };
    let offered = change != Change::Nothing && session_of(tab).is_some();
    if offered {
        page(tab, |p| p.signin.put_up(held));
    }
    offered
}

/// Tells the pane what this tab has to offer: a login to keep, or saved ones
/// for the form on screen.
async fn tell(tab: i32) {
    let Some(session) = session_of(tab) else { return };
    let (origin, fields, seen) = page(tab, |p| (p.signin.origin.clone(), p.signin.fields, p.signin.pages));
    let logins = if fields == Fields::None {
        Vec::new()
    } else {
        let site = origin.clone();
        let mut logins = quietly(move |v| v.for_origin(&site)).await.unwrap_or_default();
        logins.retain(|l| fields != Fields::Code || l.has_code);
        logins
    };
    let offered = page(tab, |p| p.signin.offered().map(|o| (o.id, o.held.origin.clone(), o.held.username.clone(), o.held.provider.clone())));
    let offer = match offered {
        None => None,
        Some((id, site, username, provider)) => {
            let (o, u) = (site.clone(), username.clone());
            let replaces = if provider.is_some() { None } else { quietly(move |v| v.replaces(&o, &u)).await.flatten() };
            Some(json!({ "id": id, "origin": site, "username": username, "replaces": replaces, "provider": provider }))
        }
    };
    // The key button still fills. Only the row under the address goes.
    let quiet = super::extensions::fills_passwords();
    emit("browser_signin", json!({ "quiet": quiet, "sessionId": session, "tab": tab, "origin": origin, "page": seen, "fields": fields, "logins": logins, "offer": offer }));
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Answer {
    /// The first three name the offer they answer.
    /// `replaces` is the saved password the offer said it would update.
    Save { offer: Uuid, username: String, replaces: Option<Replaces> },
    Never { offer: Uuid },
    Dismiss { offer: Uuid },
    Fill { id: Uuid },
}

const ALREADY: &str = "You already have another password saved for this username. Press Update to replace it.";
const REPLACED: &str = "There is a newer sign-in to look at.";

/// The reader's answer to what the pane offered for a tab.
#[tauri::command]
pub async fn browser_password_answer(tab: i32, answer: Answer) -> Result<(), String> {
    match answer {
        Answer::Fill { id } => fill(tab, id).await?,
        Answer::Dismiss { offer } => {
            page(tab, |p| p.signin.take_offer(offer));
        }
        Answer::Save { offer, username, replaces } => {
            // Open before the offer is taken, or a Keychain that says no drops it.
            vault(|_| Ok(())).await?;
            let mut offer = page(tab, |p| p.signin.take_offer(offer)).ok_or(REPLACED)?;
            let kept = vault(move |v| {
                offer.held.username = username.trim().into();
                let held = &offer.held;
                let saved = match &held.provider {
                    Some(provider) => v.put_provider(&held.origin, &held.username, provider, &held.page, now()).map(|()| true),
                    None => v.put(&held.origin, &held.username, &held.password, &held.page, replaces, now()),
                };
                Ok(match saved {
                    Ok(true) => None,
                    Ok(false) => Some((offer, ALREADY.into())),
                    Err(e) => Some((offer, e)),
                })
            })
            .await?;
            // Back on offer, or a full disk would lose the only copy. Told
            // anew, since what it would write over may be another by now.
            if let Some((offer, error)) = kept {
                page(tab, |p| p.signin.put_back(offer));
                tell(tab).await;
                return Err(error);
            }
        }
        Answer::Never { offer } => {
            let offer = page(tab, |p| p.signin.take_offer(offer)).ok_or(REPLACED)?;
            vault(move |v| v.never(&offer.held.origin)).await?;
        }
    }
    tell(tab).await;
    Ok(())
}

const MOVED: &str = "That page changed. Try again.";

/// Makes the page private and names the fill, unless it is no longer the page
/// that was looked at.
fn begin(tab: i32, world: i64) -> Result<u64, String> {
    page(tab, |p| (p.world == Some(world)).then(|| p.signin.begin())).ok_or_else(|| MOVED.into())
}

async fn in_page(tab: i32, world: i64, script: String) -> Result<serde_json::Value, String> {
    let ask = json!({ "contextId": world, "expression": script, "awaitPromise": true, "returnByValue": true });
    Ok(automation::cdp(tab, "Runtime.evaluate", ask).await?["result"]["value"].take())
}

async fn fill(tab: i32, id: Uuid) -> Result<(), String> {
    let (world, origin) = page(tab, |p| (p.world, p.signin.origin.clone()));
    let world = world.ok_or(MOVED)?;
    let (login, code) = vault(move |v| Ok(v.for_fill(id, &origin).map(|l| (l, v.code(id, now()))))).await?.ok_or(MOVED)?;
    // Before anything is put there, so no agent's verb lands in between.
    let fill = begin(tab, world)?;
    let given = json!({
        "id": fill, "origin": login.origin, "username": login.username, "password": login.password, "code": code.map(|c| c.code),
    });
    let answer = in_page(tab, world, format!("__carbon.fill({given})")).await.map_err(|_| MOVED)?;
    if answer["held"] == false {
        page(tab, |p| p.signin.release(fill));
    }
    answer["what"].as_str().ok_or(MOVED)?;
    keep_icon(tab, id);
    vault(move |v| v.touch(id, false, now())).await
}

/// Gives a login used on a tab the icon of the site, beside what waits on it.
fn keep_icon(tab: i32, id: Uuid) {
    tauri::async_runtime::spawn(async move {
        let icon = icon::of(tab).await;
        if !icon.is_empty() {
            let _ = vault(move |v| v.picture(id, icon)).await;
        }
    });
}

/// The part of a login an approved hand-off is for, `password` or `code`, on
/// the origin it was approved on. `alone` is one nobody was asked about, which
/// only Always allows. The page then has a few seconds to send it before it is
/// taken out again.
pub async fn hand_off(tab: i32, id: Uuid, origin: String, kind: String, alone: bool) -> Result<serde_json::Value, String> {
    let world = page(tab, |p| p.world).ok_or(MOVED)?;
    let (login, code) = vault(move |v| {
        let found = v.for_fill(id, &origin).filter(|l| l.agents == Agents::Always || (!alone && l.agents == Agents::Ask)).map(|l| (l, v.code(id, now())));
        if found.is_some() {
            v.touch(id, true, now())?;
        }
        Ok(found)
    })
    .await?
    .ok_or("That saved login isn’t for this site, or agents may not use it.")?;
    let (secret, given) = if kind == "code" {
        let code = code.ok_or("That saved login has no two-factor code.")?.code;
        (json!(code), json!({ "code": code }))
    } else {
        (json!(login.password), json!({ "username": login.username, "password": login.password }))
    };
    keep_icon(tab, id);
    let fill = begin(tab, world)?;
    if in_page(tab, world, format!("__carbon.expect({})", json!({ "id": fill, "secret": secret }))).await.is_err() {
        page(tab, |p| p.signin.release(fill));
        return Err(MOVED.into());
    }
    tauri::async_runtime::spawn(async move {
        // Private until it is seen to be gone. A page that keeps putting it
        // back stays private until it is left.
        for wait in [5, 1, 2, 4, 8] {
            tokio::time::sleep(Duration::from_secs(wait)).await;
            if !page(tab, |p| p.signin.holds(fill)) {
                return;
            }
            if in_page(tab, world, format!("__carbon.clear({fill})")).await.is_ok_and(|held| held == false) {
                return page(tab, |p| p.signin.release(fill));
            }
        }
    });
    Ok(given)
}

/// When the vault was last unlocked or used, on a clock that stops while the
/// Mac sleeps and on one that does not. The two drifting apart is a sleep.
static OPEN: Mutex<Option<(Instant, SystemTime)>> = Mutex::new(None);
const OPEN_FOR: Duration = Duration::from_secs(15 * 60);
const LOCKED_AGAIN: &str = "The vault locked itself. Unlock it and try again.";

fn still_open(awake: Duration, passed: Option<Duration>) -> bool {
    passed.is_some_and(|passed| passed < OPEN_FOR && passed.abs_diff(awake) < Duration::from_secs(5))
}

/// Whether the reader may look in the vault now. `used` keeps it open longer.
fn unlocked(used: bool) -> bool {
    let mut open = OPEN.lock().unwrap();
    let still = open.is_some_and(|(up, wall)| still_open(up.elapsed(), wall.elapsed().ok()));
    if !still {
        *open = None;
    } else if used {
        *open = Some((Instant::now(), SystemTime::now()));
    }
    still
}

/// Locks the vault and has the pane put away whatever it shows of it.
fn lock() {
    *OPEN.lock().unwrap() = None;
    emit("browser_vault_locked", json!({}));
}

/// Says so the moment an open vault locks itself, by time or by sleep.
fn watch_lock() {
    static WATCHING: AtomicBool = AtomicBool::new(false);
    if WATCHING.swap(true, Ordering::AcqRel) {
        return;
    }
    tauri::async_runtime::spawn(async {
        while unlocked(false) {
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        WATCHING.store(false, Ordering::Release);
        // Unlocked again in this very moment: that one needs a watcher too.
        if unlocked(false) {
            watch_lock();
        } else {
            emit("browser_vault_locked", json!({}));
        }
    });
}

/// The logins saved for one site, for the card where an agent asks to sign in.
#[tauri::command]
pub async fn browser_passwords(origin: String) -> Result<Vec<Summary>, String> {
    vault(move |v| Ok(v.for_origin(&origin))).await
}

#[derive(Default, Serialize)]
pub struct Contents {
    open: bool,
    logins: Vec<Summary>,
    never: Vec<String>,
}

/// What the vault holds, and nothing but `open: false` while it is locked.
#[tauri::command]
pub async fn browser_vault(used: bool) -> Result<Contents, String> {
    if !unlocked(used) {
        return Ok(Contents::default());
    }
    vault(|v| Ok(Contents { open: true, logins: v.list(), never: v.never_list().to_vec() })).await
}

/// Has macOS check who is at the Mac, then lets them look.
#[tauri::command]
pub async fn browser_vault_unlock() -> Result<(), String> {
    keys::confirm_owner("open your saved passwords").await?;
    *OPEN.lock().unwrap() = Some((Instant::now(), SystemTime::now()));
    watch_lock();
    Ok(())
}

#[derive(Serialize)]
pub struct Now {
    id: Uuid,
    #[serde(flatten)]
    code: codes::Code,
}

/// Every login's two-factor code now. Asked for again as each runs out, so it
/// never counts as using the vault.
#[tauri::command]
pub async fn browser_vault_codes() -> Result<Vec<Now>, String> {
    if !unlocked(false) {
        return Err(LOCKED_AGAIN.into());
    }
    vault(|v| Ok(v.codes(now()).into_iter().map(|(id, code)| Now { id, code }).collect())).await
}

/// One password, for the panel to show.
#[tauri::command]
pub async fn browser_vault_reveal(id: Uuid) -> Result<String, String> {
    if !unlocked(true) {
        return Err(LOCKED_AGAIN.into());
    }
    vault(move |v| Ok(v.password(id))).await?.map(|p| p.to_string()).ok_or_else(|| GONE.into())
}

const GONE: &str = "That login is no longer saved.";

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Action {
    CopyPassword { id: Uuid },
    CopyCode { id: Uuid },
    Remove { ids: Vec<Uuid> },
    Agents { id: Uuid, agents: Agents },
    /// Offer to save on a site again.
    Allow { origin: String },
    Lock,
}

/// One thing done in the open vault.
#[tauri::command]
pub async fn browser_vault_action(action: Action) -> Result<(), String> {
    if matches!(action, Action::Lock) {
        lock();
        return Ok(());
    }
    if !unlocked(true) {
        return Err(LOCKED_AGAIN.into());
    }
    match action {
        Action::Remove { ids } => vault(move |v| v.remove(&ids)).await,
        Action::Agents { id, agents } => vault(move |v| v.set_agents(id, agents)).await,
        Action::Allow { origin } => vault(move |v| v.allow(&origin)).await,
        Action::CopyPassword { id } => {
            let password = vault(move |v| Ok(v.password(id))).await?.ok_or(GONE)?;
            on_main(move || keys::copy(&password))
        }
        Action::CopyCode { id } => {
            let code = vault(move |v| Ok(v.code(id, now()))).await?.ok_or(GONE)?;
            on_main(move || keys::copy(&code.code))
        }
        Action::Lock => Ok(()),
    }
}

/// Saves a login typed in the open vault and answers its id.
#[tauri::command]
pub async fn browser_vault_save(login: Draft) -> Result<Uuid, String> {
    if !unlocked(true) {
        return Err(LOCKED_AGAIN.into());
    }
    vault(move |v| v.edit(login, now())).await
}

fn support_dir() -> Result<PathBuf, String> {
    std::env::home_dir().map(|home| home.join("Library/Application Support")).ok_or_else(|| "no home folder".into())
}

/// The other browsers on this Mac there is something to import from.
#[tauri::command]
pub async fn browser_import_sources() -> Result<Vec<import::Source>, String> {
    let support = support_dir()?;
    tauri::async_runtime::spawn_blocking(move || import::sources(&support)).await.map_err(|e| e.to_string())
}

#[derive(Serialize)]
pub struct Brought {
    passwords: usize,
    /// Read, and already saved here.
    known: usize,
    cookies: usize,
    /// Passwords and cookies that could not be read or set.
    skipped: usize,
}

/// Brings in another browser's passwords and sign-ins. macOS asks the reader
/// before the first read. A login already saved here is kept as it is.
#[tauri::command]
pub async fn browser_import(browser: String, profile: String) -> Result<Brought, String> {
    let support = support_dir()?;
    // Reading takes as long as macOS's question is on screen.
    let profile_was = super::profile::dir();
    let (logins, cookies, unread) = tauri::async_runtime::spawn_blocking(move || {
        let (dir, service, account) = import::locate(&support, &browser, &profile)?;
        let key = import::derive(&keys::safe_storage(&service, account, &browser)?);
        let (logins, a) = import::logins(&dir, &import_dir(), &key, now())?;
        let (cookies, b) = import::cookies(&dir, &import_dir(), &key)?;
        Ok::<_, String>((logins, cookies, a + b))
    })
    .await
    .map_err(|e| e.to_string())??;
    let found = logins.len();
    let passwords = vault(move |v| v.import(logins)).await?;
    let asked = cookies.len();
    let cookies = set_cookies(cookies, profile_was).await?;
    Ok(Brought { passwords, known: found - passwords, cookies, skipped: unread + asked - cookies })
}

wrap_set_cookie_callback! {
    struct CookieSet {
        done: tokio::sync::mpsc::UnboundedSender<bool>,
    }

    impl SetCookieCallback {
        fn on_complete(&self, success: ::std::os::raw::c_int) {
            let _ = self.done.send(success != 0);
        }
    }
}

const CLEARED: &str = "Your browsing data was cleared during the import, so no sign-ins were added. Your passwords were. Import again to add the sign-ins.";

/// Puts cookies in the shared profile and answers how many it took. None once
/// the reader cleared the profile they were meant for.
async fn set_cookies(cookies: Vec<Imported>, meant_for: PathBuf) -> Result<usize, String> {
    let (done, mut set) = tokio::sync::mpsc::unbounded_channel();
    let (sent, asked) = tokio::sync::oneshot::channel();
    on_main(move || {
        let _ = sent.send((|| {
            super::ensure_ready()?;
            // Here, on the thread a clear runs on, so none lands in between.
            if super::profile::dir() != meant_for {
                return Err(CLEARED.into());
            }
            let manager = shared_context()?.cookie_manager(None).ok_or("Chromium has no cookie store")?;
            for cookie in &cookies {
                let (url, cookie) = for_cef(cookie);
                let mut callback = CookieSet::new(done.clone());
                manager.set_cookie(Some(&CefString::from(url.as_str())), Some(&cookie), Some(&mut callback));
            }
            Ok::<_, String>(())
        })());
    })?;
    asked.await.map_err(|_| "Chromium did not answer")??;
    // Ends when the last callback is dropped, answered or not.
    let mut taken = 0;
    let _ = tokio::time::timeout(Duration::from_secs(30), async {
        while let Some(ok) = set.recv().await {
            taken += usize::from(ok);
        }
    })
    .await;
    on_main(|| super::flush_cookies(false))?;
    Ok(taken)
}

fn for_cef(c: &Imported) -> (String, Cookie) {
    // No leading dot is a cookie for that host alone, which CEF is told by
    // leaving the domain out.
    let host = c.domain.trim_start_matches('.');
    let url = format!("{}://{host}{}", if c.secure { "https" } else { "http" }, c.path);
    let same_site = match c.same_site {
        0 => sys::cef_cookie_same_site_t::CEF_COOKIE_SAME_SITE_NO_RESTRICTION,
        1 => sys::cef_cookie_same_site_t::CEF_COOKIE_SAME_SITE_LAX_MODE,
        2 => sys::cef_cookie_same_site_t::CEF_COOKIE_SAME_SITE_STRICT_MODE,
        _ => sys::cef_cookie_same_site_t::CEF_COOKIE_SAME_SITE_UNSPECIFIED,
    };
    let cookie = Cookie {
        name: c.name.as_str().into(),
        value: c.value.as_str().into(),
        domain: if c.domain.starts_with('.') { c.domain.as_str().into() } else { CefString::default() },
        path: c.path.as_str().into(),
        secure: c.secure.into(),
        httponly: c.http_only.into(),
        has_expires: (c.expires != 0).into(),
        expires: Basetime { val: c.expires },
        same_site: same_site.into(),
        ..Default::default()
    };
    (url, cookie)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_vault_locks_after_a_while_and_after_a_sleep() {
        let secs = Duration::from_secs;
        assert!(still_open(secs(60), Some(secs(60))));
        assert!(!still_open(secs(900), Some(secs(900))), "unused for 15 minutes");
        assert!(!still_open(secs(60), Some(secs(300))), "asleep in between");
        assert!(!still_open(secs(60), None), "the clock was set back");
    }
}
