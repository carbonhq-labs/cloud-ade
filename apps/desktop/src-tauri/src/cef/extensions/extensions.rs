//! Chrome Web Store extensions in Carbon's browser. A Mac's alone for now.
//!
//! `store` downloads a package, `package` checks and unpacks it, `registry`
//! keeps the list, and `pipe` hands it to a running Chromium. At every launch
//! the list goes on Chromium's command line, since it forgets extensions when
//! it quits.

use super::{browser_dir, emit, load as open_tab, LoadTarget, EXTENSION};
use package::{newer, Details};
use registry::{Entry, Next, Registry};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, OnceLock};
use std::time::Duration;

#[path = "access.rs"]
mod access;
#[path = "bridge.rs"]
mod bridge;
#[path = "fit.rs"]
mod fit;
#[path = "hosts.rs"]
mod hosts;
#[path = "package.rs"]
mod package;
#[path = "pipe.rs"]
mod pipe;
#[path = "popup.rs"]
mod popup;
#[path = "registry.rs"]
mod registry;
#[path = "store.rs"]
mod store;
#[path = "tabs.rs"]
mod tabs;

pub use pipe::reserve;
pub use popup::live as popup_live;
pub use tabs::{changed as tabs_changed, forget as tab_closed};

const CHECK_EVERY: Duration = Duration::from_secs(5 * 60 * 60);
/// After the first tab, so an update never competes with it.
const CHECK_AFTER: Duration = Duration::from_secs(60);

static REGISTRY: LazyLock<Registry> = LazyLock::new(|| Registry::at(browser_dir().join("extensions")));
/// What Chromium is started with.
static LAUNCH: OnceLock<Vec<PathBuf>> = OnceLock::new();
/// Ids Chromium has now, on or off. None until it runs.
static LOADED: Mutex<Option<HashSet<String>>> = Mutex::new(None);
/// The package last looked at with its `seal`, so what is added is what the
/// reader saw.
static LOOKED: Mutex<Option<(String, Vec<u8>)>> = Mutex::new(None);
/// One install, removal or update at a time.
static BUSY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Held while Chromium starts.
pub type Starting = tokio::sync::MutexGuard<'static, ()>;

/// Waits for a change under way. The app's main thread runs inside a runtime,
/// where a bare `blocking_lock` panics.
fn hold() -> Starting {
    tokio::task::block_in_place(|| BUSY.blocking_lock())
}

/// Readies the list for this launch, before Chromium starts. Nothing on it can
/// change until `started` lets go of the answer: one turned off or removed
/// meanwhile would run on the pages Carbon opens with. Main thread, which
/// nobody who holds `BUSY` before then waits for.
pub fn prepare(profile: &Path) -> Starting {
    let starting = hold();
    if !pipe::reserved() {
        eprintln!("cef: descriptors 3 and 4 were taken, so extensions are off");
        return starting;
    }
    hosts::link(&browser_dir());
    match REGISTRY.launch(profile) {
        Ok(dirs) => drop(LAUNCH.set(dirs)),
        Err(e) => eprintln!("cef: {e}"),
    }
    starting
}

/// The switches extensions need, as name and value.
pub fn switches() -> Vec<(&'static str, String)> {
    if !pipe::reserved() {
        return Vec::new();
    }
    let dirs = LAUNCH.get().into_iter().flatten().map(|dir| dir.to_string_lossy());
    vec![
        ("remote-debugging-pipe", String::new()),
        ("enable-unsafe-extension-debugging", String::new()),
        // The pipe would otherwise tell every site a robot is at the wheel.
        ("disable-blink-features", "AutomationControlled".into()),
        ("load-extension", dirs.collect::<Vec<_>>().join(",")),
    ]
}

/// Chromium is up.
pub fn started(starting: Starting) {
    if !pipe::reserved() {
        return;
    }
    pipe::listen(tabs::heard);
    // Off the paths it was given: one whose files are missing was not.
    *LOADED.lock().unwrap() = Some(LAUNCH.get().into_iter().flatten().filter_map(|dir| id_in(dir)).map(str::to_owned).collect());
    note_filler();
    // Nobody hears of tabs until it is up, and it sleeps unless spoken to.
    tabs::changed();
    tauri::async_runtime::spawn(async move {
        settle().await;
        drop(starting);
        changed();
        tokio::time::sleep(CHECK_AFTER).await;
        loop {
            if let Err(e) = update_all().await {
                eprintln!("cef: could not check extensions for updates: {e}");
            }
            tokio::time::sleep(CHECK_EVERY).await;
        }
    });
}

/// The extension whose files these are. None for Carbon's own.
fn id_in(dir: &Path) -> Option<&str> {
    dir.parent()?.file_name()?.to_str().filter(|id| package::is_id(id))
}

/// Clears what those removed earlier stored, where it could not be done then.
async fn settle() {
    for id in REGISTRY.leaving().unwrap_or_default() {
        note_uncleared(&id, clean(&id).await);
    }
}

/// Tried again at the next launch, as the list still names it.
fn note_uncleared(id: &str, cleaned: Result<(), String>) {
    if let Err(e) = cleaned {
        eprintln!("cef: could not clear what extension {id} stored: {e}");
    }
}

/// Takes one out of the running Chromium, which deletes what it stored too.
async fn uninstall(id: &str) -> Result<(), String> {
    let ask = || pipe::ask("Extensions.uninstall", json!({ "id": id }), None);
    let launched = LAUNCH.get().into_iter().flatten().find(|dir| id_in(dir).is_some_and(|given| given == id));
    if let (Err(e), dir) = (ask().await, launched) {
        // Chromium uninstalls none it was started with, until the same files
        // are loaded over it. Off first, so it does not run again for that.
        let dir = dir.ok_or(e)?;
        bridge::set_enabled(id, false).await?;
        pipe::ask("Extensions.loadUnpacked", json!({ "path": dir.to_string_lossy() }), None).await?;
        ask().await?;
    }
    LOADED.lock().unwrap().as_mut().map(|loaded| loaded.remove(id));
    Ok(())
}

/// Deletes what a removed extension stored. Until that worked the list goes on
/// naming it, and it can't be added again.
async fn clean(id: &str) -> Result<(), String> {
    match LOADED.lock().unwrap().as_ref() {
        None => return Err("the browser hasn’t started".into()),
        Some(loaded) if loaded.contains(id) => return Err("it is still running".into()),
        Some(_) => {}
    }
    // A cleared profile holds nothing of it, and the old one is deleted whole.
    if stranded() {
        return Ok(());
    }
    registry::forget(&super::profile::dir(), id).map_err(|e| e.to_string())?;
    bridge::forget(id).await?;
    REGISTRY.forgotten(id)
}

/// Since a clear, tabs are on a profile the pipe cannot add to.
fn stranded() -> bool {
    super::MAIN.get() != Some(&super::profile::dir())
}

/// Browsing data was cleared: whatever the extensions still hold of it goes
/// too, and they start afresh with the next launch. After the profile moved,
/// which is how `load` knows it came too late.
pub fn cleared() {
    popup::dismiss();
    let Some(loaded) = LOADED.lock().unwrap().as_mut().map(std::mem::take) else { return };
    tauri::async_runtime::spawn(async move {
        for id in loaded {
            if let Err(e) = uninstall(&id).await {
                eprintln!("cef: extension {id} runs on after a clear: {e}");
            }
        }
        changed();
    });
}

fn changed() {
    note_filler();
    emit("browser_extensions_changed", json!({}));
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Extension {
    id: String,
    name: String,
    description: String,
    version: String,
    icon: Option<String>,
    enabled: bool,
    /// On, and running only once Carbon has restarted.
    waiting: bool,
    access: Vec<String>,
    /// What an update would be able to do, while it waits to be agreed to.
    asks: Option<Vec<String>>,
    /// Names the package a yes is about: the one looked at, or that update.
    seal: Option<String>,
    /// Its settings page.
    options: Option<String>,
    /// For a password manager alone.
    fills: Option<Fills>,
}

/// Who offers to save and fill passwords on pages.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum Fills {
    /// The reader has not said, and Carbon does until then.
    Ask,
    Yes,
    No,
}

/// Password managers in the Web Store: 1Password, Bitwarden, Dashlane, Enpass,
/// iCloud Passwords, KeePassXC, Keeper, LastPass, NordPass, Proton Pass and
/// RoboForm.
const MANAGERS: [&str; 11] = [
    "aeblfdkhhhdcdjpifhhbdiojplfjncoa",
    "nngceckbapebfimnlniiiahkandclblb",
    "fdjamakpfbbddfjaooikfcpapjohcfmg",
    "kmcfomidfpdkfieipokbalgegidffkal",
    "pejdijmoenmkgeppbflobdenhhabjlaj",
    "oboonakemofpalcgghocfoadofidjkkk",
    "bfogiafebfohielmmehodmfbbebbbpei",
    "hdokiejnpimakedhajhdlcegeplioahd",
    "eiaeiblijfjekdanodkjadfinkhbfgcd",
    "ghmbeldphafepmbegfdlkpapadhbakde",
    "pnlccmojcmeohlpggmfnbbiapkmbliob",
];

/// Whether an extension that is running fills passwords, so that Carbon does
/// not offer to as well.
static FILLED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn fills_passwords() -> bool {
    FILLED.load(std::sync::atomic::Ordering::Relaxed)
}

fn note_filler() {
    let running = |id: &str| LOADED.lock().unwrap().as_ref().is_some_and(|loaded| loaded.contains(id));
    let filled = REGISTRY.read().is_ok_and(|all| all.iter().any(|e| e.enabled && e.fills == Some(true) && running(&e.id)));
    if FILLED.swap(filled, std::sync::atomic::Ordering::Relaxed) != filled {
        super::passwords::refresh();
    }
}

/// The address of one of an extension's pages, given as its manifest does.
fn page_of(id: &str, path: &str) -> Option<String> {
    let root = reqwest::Url::parse(&format!("{EXTENSION}//{id}/")).ok()?;
    let page = root.join(path).ok()?;
    page.as_str().starts_with(root.as_str()).then(|| page.into())
}

impl From<Entry> for Extension {
    fn from(entry: Entry) -> Self {
        let waiting = entry.enabled && LOADED.lock().unwrap().as_ref().is_some_and(|loaded| !loaded.contains(&entry.id));
        let (asks, seal) = entry.next.filter(|n| !n.agreed).map(|n| (n.entry.access.lines(), n.seal)).unzip();
        Self {
            waiting,
            access: entry.access.lines(),
            asks,
            seal,
            options: entry.options.and_then(|path| page_of(&entry.id, &path)),
            fills: MANAGERS.contains(&entry.id.as_str()).then_some(match entry.fills {
                None => Fills::Ask,
                Some(true) => Fills::Yes,
                Some(false) => Fills::No,
            }),
            id: entry.id,
            name: entry.name,
            description: entry.description,
            version: entry.version,
            icon: entry.icon,
            enabled: entry.enabled,
        }
    }
}

/// What is installed, by name.
#[tauri::command]
pub async fn browser_extensions() -> Result<Vec<Extension>, String> {
    let mut all: Vec<Extension> = REGISTRY.read()?.into_iter().map(Extension::from).collect();
    all.sort_by_key(|e| e.name.to_lowercase());
    Ok(all)
}

/// Downloads an extension and says what it is and what it may do. Nothing is
/// installed.
#[tauri::command]
pub async fn browser_extension_look(id: String) -> Result<Extension, String> {
    if !pipe::reserved() {
        return Err("Extensions are off because another program holds what they need. Quit Carbon, then open it from the Dock.".into());
    }
    let package = store::download(&id).await?;
    let (package, seal, details) = read(id.clone(), package).await?;
    *LOOKED.lock().unwrap() = Some((seal.clone(), package));
    Ok(Extension { seal: Some(seal), ..Entry::new(&id, details).into() })
}

/// Checks a package off the async threads: it is hashed and signed whole.
/// Answers with its seal too.
async fn read(id: String, package: Vec<u8>) -> Result<(Vec<u8>, String, Details), String> {
    let check = move || {
        let details = package::open(&package, &id)?.details()?;
        let seal = package::seal(&package);
        Ok((package, seal, details))
    };
    tauri::async_runtime::spawn_blocking(check).await.map_err(|e| e.to_string())?
}

/// Installs the package `browser_extension_look` last showed, which `seal`
/// names.
#[tauri::command]
pub async fn browser_extension_add(id: String, seal: String) -> Result<(), String> {
    let _one = BUSY.lock().await;
    // Added from another pane meanwhile. Unpacking again would take the files
    // from under the one running.
    if REGISTRY.read()?.iter().any(|e| e.id == id) {
        return Ok(());
    }
    // Before its package is taken, so adding it can be tried again.
    if REGISTRY.leaving()?.contains(&id) {
        clean(&id).await.map_err(|e| format!("Carbon couldn’t clear what it stored before you removed it: {e}. Restart Carbon, then add it again."))?;
    }
    let looked = LOOKED.lock().unwrap().take_if(|(seen, _)| *seen == seal);
    let (_, package) = looked.ok_or("Open the extension’s page again, then add it.")?;
    let (package, _, details) = read(id.clone(), package).await?;
    let dir = unpack(id.clone(), details.version.clone(), package).await?;
    let entry = Entry::new(&id, details);
    let name = entry.name.clone();
    // On the list first: one that runs and is on none can't be removed.
    let mut done = REGISTRY.add(entry);
    if done.is_ok() && LOADED.lock().unwrap().is_some() && !stranded() {
        done = load(&id, &dir).await.map_err(|e| format!("Chromium didn’t accept {name}: {e}"));
        if done.is_err() {
            REGISTRY.remove(&id)?;
        }
    }
    if done.is_err() {
        let _ = std::fs::remove_dir_all(&dir);
    }
    changed();
    done
}

async fn unpack(id: String, version: String, package: Vec<u8>) -> Result<PathBuf, String> {
    let write = move || {
        let dir = REGISTRY.files(&id, &version);
        // Left from one removed since the launch, which Chromium let go of.
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.parent().unwrap_or(&dir)).map_err(|e| format!("Could not unpack the extension: {e}"))?;
        package::open(&package, &id)?.unpack(&dir)?;
        Ok(dir)
    };
    tauri::async_runtime::spawn_blocking(write).await.map_err(|e| e.to_string())?
}

/// Hands an unpacked extension to the running Chromium. Where that fails,
/// Chromium has none of it.
async fn load(id: &str, dir: &Path) -> Result<(), String> {
    // As at a launch: Carbon's own is there for it to ask, and the shim is
    // this build's, which one turned off then did not get.
    bridge::run("true".into()).await?;
    fit::write_shim(dir).map_err(|e| format!("Carbon couldn’t ready its files: {e}"))?;
    let answer = pipe::ask("Extensions.loadUnpacked", json!({ "path": dir.to_string_lossy() }), None).await;
    let given = answer.as_ref().ok().and_then(|a| a["id"].as_str()).unwrap_or(id).to_owned();
    let done = answer.and_then(|_| if given == id { Ok(()) } else { Err("it loaded under another id".into()) });
    let kept = {
        let mut loaded = LOADED.lock().unwrap();
        // Cleared while it loaded: it waits for the next launch, as the rest do.
        let kept = done.is_ok() && !stranded();
        loaded.as_mut().filter(|_| kept).map(|loaded| loaded.insert(id.to_owned()));
        kept
    };
    if !kept {
        let _ = pipe::ask("Extensions.uninstall", json!({ "id": given }), None).await;
    }
    tabs::changed();
    done
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Action {
    Enable { on: bool },
    Remove,
    /// The reader accepts what the update `seal` names asks for.
    Agree { seal: String },
    /// Whether it fills passwords on pages, rather than Carbon.
    Fill { on: bool },
}

#[tauri::command]
pub async fn browser_extension_action(id: String, action: Action) -> Result<(), String> {
    let _one = BUSY.lock().await;
    let loaded = LOADED.lock().unwrap().as_ref().map(|loaded| loaded.contains(&id));
    match action {
        Action::Enable { on } => {
            let entry = REGISTRY.read()?.into_iter().find(|e| e.id == id).ok_or("That extension is gone.")?;
            REGISTRY.update(&id, |e| e.enabled = on)?;
            let done = match loaded {
                Some(true) => bridge::set_enabled(&id, on).await,
                Some(false) if on && !stranded() => load(&id, &REGISTRY.files(&id, &entry.version)).await,
                _ => Ok(()),
            };
            if let Err(e) = done {
                REGISTRY.update(&id, |e| e.enabled = entry.enabled)?;
                return Err(e);
            }
        }
        Action::Remove => {
            if loaded == Some(true) {
                uninstall(&id).await?;
            }
            REGISTRY.remove(&id)?;
            note_uncleared(&id, clean(&id).await);
        }
        Action::Fill { on } => REGISTRY.fill(&id, on)?,
        Action::Agree { seal } => {
            let mut agreed = false;
            REGISTRY.update(&id, |e| {
                if let Some(next) = e.next.as_mut().filter(|n| n.seal == seal) {
                    next.agreed = true;
                    agreed = true;
                }
            })?;
            if !agreed {
                changed();
                return Err("A newer update came meanwhile. Read what it asks for, then allow it.".into());
            }
        }
    }
    changed();
    Ok(())
}

/// One extension as the puzzle button lists it, for the tab in front.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Button {
    id: String,
    name: String,
    icon: Option<String>,
    /// What it says of itself, where that is more than its name.
    title: Option<String>,
    badge: Option<String>,
    color: Option<Vec<u8>>,
    /// Pressing it does something here.
    enabled: bool,
    options: Option<String>,
}

/// What an extension's worker says of its button.
#[derive(Default, Deserialize)]
struct Said {
    /// It has a button at all.
    acts: bool,
    popup: Option<String>,
    panel: Option<String>,
    title: Option<String>,
    badge: Option<String>,
    color: Option<Vec<u8>>,
    enabled: bool,
}

/// Asks its worker about the tab `target` names, or reads the manifest where
/// it has none.
async fn button_of(entry: &Entry, target: &Option<String>) -> Said {
    let asked = bridge::run(format!("carbon.button({}, {})", json!(entry.id), json!(target)));
    let said = tokio::time::timeout(Duration::from_secs(2), asked).await;
    let said = said.ok().and_then(Result::ok).and_then(|said| serde_json::from_value(said).ok());
    said.unwrap_or_else(|| Said {
        acts: false,
        popup: entry.popup.as_deref().and_then(|path| page_of(&entry.id, path)),
        enabled: true,
        ..Said::default()
    })
}

fn running() -> Result<Vec<Entry>, String> {
    let loaded = LOADED.lock().unwrap().clone().unwrap_or_default();
    Ok(REGISTRY.read()?.into_iter().filter(|e| e.enabled && loaded.contains(&e.id)).collect())
}

/// The running extensions' buttons, by name.
#[tauri::command]
pub async fn browser_extension_buttons() -> Result<Vec<Button>, String> {
    let running = running()?;
    let target = tabs::name_of(tabs::in_front().1).await;
    let asked: Vec<_> = running
        .into_iter()
        .map(|entry| {
            let target = target.clone();
            tauri::async_runtime::spawn(async move {
                let said = button_of(&entry, &target).await;
                Button {
                    enabled: said.enabled && (said.acts || said.popup.is_some() || said.panel.is_some()),
                    title: said.title.filter(|title| *title != entry.name),
                    badge: said.badge,
                    color: said.color,
                    options: entry.options.and_then(|path| page_of(&entry.id, &path)),
                    id: entry.id,
                    name: entry.name,
                    icon: entry.icon,
                }
            })
        })
        .collect();
    let mut buttons = Vec::new();
    for button in asked {
        buttons.push(button.await.map_err(|e| e.to_string())?);
    }
    buttons.sort_by_key(|b| b.name.to_lowercase());
    Ok(buttons)
}

/// Presses an extension's button. True where a popup is on its way, which
/// tells its size with `browser_extension_popup_size`. `press` numbers it, each
/// higher than the last, so an answer that comes late opens nothing over a
/// later press.
#[tauri::command]
pub async fn browser_extension_press(id: String, press: u64) -> Result<bool, String> {
    popup::pressed(press);
    // Its worker is waited on for a while. Meant for the tab on screen now.
    let pressed_on = tabs::in_front();
    let target = tabs::name_of(pressed_on.1).await;
    let entry = running()?.into_iter().find(|e| e.id == id).ok_or("That extension isn’t running.")?;
    let said = button_of(&entry, &target).await;
    let own = |url: &String| url.starts_with(&format!("{EXTENSION}//{id}/"));
    if !popup::wanted(press) || tabs::in_front() != pressed_on {
        return Ok(false);
    }
    let front = pressed_on.0;
    if let Some(url) = said.popup.filter(own) {
        popup::open(press, id, url, front.unwrap_or_default()).await?;
        return Ok(true);
    }
    if let Some(url) = said.panel.filter(own) {
        let front = front.ok_or("Open a page first.")?;
        // It waits on the main thread's answer.
        let open = move || open_tab(front, url, LoadTarget::Reader(None), true).map(drop);
        tauri::async_runtime::spawn_blocking(open).await.map_err(|e| e.to_string())??;
        return Ok(false);
    }
    bridge::run(format!("carbon.click({}, {})", json!(id), json!(target))).await.map(|_| false)
}

/// Where the popup goes, in window points from the top left.
#[derive(Deserialize)]
pub struct Slot {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    radius: f64,
}

/// Puts the popup of a press in the panel's slot, or closes it where there is
/// none.
#[tauri::command]
pub fn browser_extension_popup(press: u64, slot: Option<Slot>) -> Result<(), String> {
    match slot {
        Some(slot) => popup::place(press, slot),
        None => popup::close(press),
    }
}

/// Fetches every update there is. Each waits on disk for the next launch,
/// since swapping one under an open page breaks it there.
async fn update_all() -> Result<(), String> {
    let have = REGISTRY.read()?;
    if have.is_empty() {
        return Ok(());
    }
    let asked: Vec<_> = have.iter().map(|e| (e.id.clone(), latest(e).to_owned())).collect();
    for (id, version) in store::updates(&asked).await? {
        if !asked.iter().any(|(mine, had)| *mine == id && newer(&version, had)) {
            continue;
        }
        if let Err(e) = update(&id).await {
            eprintln!("cef: could not update extension {id}: {e}");
        }
    }
    Ok(())
}

fn latest(entry: &Entry) -> &str {
    entry.next.as_ref().map_or(&entry.version, |next| &next.entry.version)
}

async fn update(id: &str) -> Result<(), String> {
    let (package, seal, details) = read(id.to_owned(), store::download(id).await?).await?;
    let _one = BUSY.lock().await;
    // Read again: the download took a while, and it may be gone or changed.
    let Some(entry) = REGISTRY.read()?.into_iter().find(|e| e.id == id) else { return Ok(()) };
    if !newer(&details.version, latest(&entry)) {
        return Ok(());
    }
    let had = |old: &Entry| !details.access.grew_from(&old.access);
    let agreed = had(&entry) || entry.next.as_ref().is_some_and(|n| n.agreed && had(&n.entry));
    unpack(id.to_owned(), details.version.clone(), package).await?;
    let next = Next { entry: Box::new(Entry::new(id, details)), agreed, seal };
    REGISTRY.update(id, |e| e.next = Some(next))?;
    changed();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_launch_waits_for_a_change_from_inside_the_apps_runtime() {
        crate::runtime::build().block_on(async {
            let change = BUSY.lock().await;
            let done = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let seen = done.clone();
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(50)).await;
                seen.store(true, std::sync::atomic::Ordering::SeqCst);
                drop(change);
            });
            drop(hold());
            assert!(done.load(std::sync::atomic::Ordering::SeqCst));
        });
    }
}
