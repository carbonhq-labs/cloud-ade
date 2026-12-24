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

use super::{automation, browser_dir, emit, icon_of, on_main, session_of, shared_context};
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
use vault::{origin_of, Agents, Change, Draft, Summary, Vault};

#[path = "codes.rs"]
mod codes;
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
            LOCKED.store(opened.is_err(), Ordering::Relaxed);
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

/// Drops what is held for a tab whose browser closed.
pub fn forget(tab: i32) {
    if let Some(pages) = PAGES.lock().unwrap().as_mut() {
        pages.remove(&tab);
    }
}

/// Whether a password Carbon filled is still in the tab's page, where an agent
/// reading it would see the value.
pub fn holds(tab: i32) -> bool {
    PAGES.lock().unwrap().as_ref().and_then(|p| p.get(&tab)).is_some_and(|p| p.signin.filled)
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
        let icon = icon_of(tab);
        page(tab, |p| p.signin.icon(icon));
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
    if origin_of(&held.origin).as_deref() != Some(held.origin.as_str()) {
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
        page(tab, |p| p.signin.offer = Some(held));
    }
    offered
}

/// Tells the pane what this tab has to offer: a login to keep, or saved ones
/// for the form on screen.
async fn tell(tab: i32) {
    let Some(session) = session_of(tab) else { return };
    let (origin, fields) = page(tab, |p| (p.signin.origin.clone(), p.signin.fields));
    let logins = if fields == Fields::None {
        Vec::new()
    } else {
        let site = origin.clone();
        let mut logins = quietly(move |v| v.for_origin(&site)).await.unwrap_or_default();
        logins.retain(|l| fields != Fields::Code || l.has_code);
        logins
    };
    let offered = page(tab, |p| p.signin.offer.as_ref().map(|o| (o.origin.clone(), o.username.clone(), o.provider.clone())));
    let offer = match offered {
        None => None,
        Some((site, username, provider)) => {
            let (o, u) = (site.clone(), username.clone());
            let known = provider.is_none()
                && quietly(move |v| v.for_origin(&o).iter().any(|l| l.username == u && l.provider.is_none())).await.unwrap_or(false);
            Some(json!({ "origin": site, "username": username, "update": known, "provider": provider }))
        }
    };
    emit("browser_signin", json!({ "sessionId": session, "tab": tab, "origin": origin, "fields": fields, "logins": logins, "offer": offer }));
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Answer {
    Save { username: String },
    Never,
    Dismiss,
    Fill { id: Uuid },
}

/// The reader's answer to what the pane offered for a tab.
#[tauri::command]
pub async fn browser_password_answer(tab: i32, answer: Answer) -> Result<(), String> {
    match answer {
        Answer::Fill { id } => fill(tab, id).await?,
        Answer::Dismiss => page(tab, |p| p.signin.offer = None),
        Answer::Save { username } => {
            let Some(held) = page(tab, |p| p.signin.offer.take()) else { return Ok(()) };
            let kept = vault(move |v| {
                let username = username.trim();
                let saved = match &held.provider {
                    Some(provider) => v.put_provider(&held.origin, username, provider, &held.page, now()),
                    None => v.put(&held.origin, username, &held.password, &held.page, now()),
                };
                Ok(saved.err().map(|e| (held, e)))
            })
            .await?;
            // Back on offer, or a full disk would lose the only copy.
            if let Some((held, error)) = kept {
                page(tab, |p| p.signin.offer = Some(held));
                return Err(error);
            }
        }
        Answer::Never => {
            let Some(held) = page(tab, |p| p.signin.offer.take()) else { return Ok(()) };
            vault(move |v| v.never(&held.origin)).await?;
        }
    }
    tell(tab).await;
    Ok(())
}

async fn fill(tab: i32, id: Uuid) -> Result<(), String> {
    const MOVED: &str = "That page changed. Try again.";
    let (world, origin) = page(tab, |p| (p.world, p.signin.origin.clone()));
    let world = world.ok_or(MOVED)?;
    let (login, code) = vault(move |v| Ok(v.for_fill(id, &origin).map(|l| (l, v.code(id, now()))))).await?.ok_or(MOVED)?;
    let given = json!({
        "origin": login.origin, "username": login.username, "password": login.password, "code": code.map(|c| c.code),
    });
    // Set first, so no agent's verb lands between the fill and its reply.
    page(tab, |p| p.signin.filled = true);
    let filled = automation::cdp(
        tab,
        "Runtime.evaluate",
        json!({ "contextId": world, "expression": format!("__carbon.fill({given})"), "returnByValue": true }),
    )
    .await
    .ok()
    .and_then(|r| r["result"]["value"].as_str().map(str::to_string));
    // Said again, in case the page was still reporting the empty field.
    page(tab, |p| p.signin.filled = filled.as_deref() == Some("password"));
    filled.ok_or(MOVED)?;
    let icon = icon_of(tab);
    vault(move |v| v.touch(id, false, &icon, now())).await
}

/// The login an approved hand-off named, for the origin it was approved on.
/// The page then has a few seconds to send it before it is taken out again.
pub async fn hand_off(tab: i32, id: Uuid, origin: String) -> Result<serde_json::Value, String> {
    let icon = icon_of(tab);
    let (login, code) = vault(move |v| {
        let found = v.for_fill(id, &origin).filter(|l| l.agents != Agents::Never).map(|l| (l, v.code(id, now())));
        if found.is_some() {
            v.touch(id, true, &icon, now())?;
        }
        Ok(found)
    })
    .await?
    .ok_or("That saved login isn’t for this site, or agents may not use it.")?;
    page(tab, |p| p.signin.filled = true);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(5)).await;
        if holds(tab) {
            if let Some(world) = page(tab, |p| p.world) {
                let clear = json!({ "contextId": world, "expression": "__carbon.clear()" });
                let _ = automation::cdp(tab, "Runtime.evaluate", clear).await;
            }
            page(tab, |p| p.signin.filled = false);
        }
    });
    Ok(json!({ "username": login.username, "password": login.password, "code": code.map(|c| c.code) }))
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
        *OPEN.lock().unwrap() = None;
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
    let (logins, cookies, unread) = tauri::async_runtime::spawn_blocking(move || {
        let (dir, service, account) = import::locate(&support, &browser, &profile)?;
        let key = import::derive(&keys::safe_storage(&service, account, &browser)?);
        let (logins, a) = import::logins(&dir, &key, now())?;
        let (cookies, b) = import::cookies(&dir, &key)?;
        Ok::<_, String>((logins, cookies, a + b))
    })
    .await
    .map_err(|e| e.to_string())??;
    let found = logins.len();
    let passwords = vault(move |v| v.import(logins)).await?;
    let asked = cookies.len();
    let cookies = set_cookies(cookies).await?;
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

/// Puts cookies in the shared profile and answers how many it took.
async fn set_cookies(cookies: Vec<Imported>) -> Result<usize, String> {
    let (done, mut set) = tokio::sync::mpsc::unbounded_channel();
    let (sent, asked) = tokio::sync::oneshot::channel();
    on_main(move || {
        let _ = sent.send((|| {
            super::ensure_ready()?;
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
