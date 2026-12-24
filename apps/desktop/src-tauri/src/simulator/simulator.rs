//! The iOS simulator of a thread or an Atom (#144): one device each, made as a
//! copy of one the reader picked, shown in their Simulator tab, and driven by
//! its agent through `carbon simulator`. Everything runs where the session
//! does, so a session on a remote Mac has its simulator there. See
//! docs/simulator.md.

mod act;
#[cfg(feature = "desktop")]
pub mod bridge;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub mod engine;
mod keys;
mod run;
mod simctl;
#[cfg(any(feature = "serve", feature = "desktop"))]
pub mod stream;

use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tokio::sync::watch;
use ts_rs::TS;

pub use act::answer;
use engine::Engine;
pub use run::{turn_ended, SimulatorApp};
use simctl::{simctl, Device, Listing, QUICK, SLOW};

use crate::sink::Sink;

pub const CHANGED: &str = "simulator_changed";

/// How long a simulator nobody watches or drives stays on: each holds a couple
/// of gigabytes.
const IDLE: Duration = Duration::from_secs(15 * 60);
/// Past this many running, the one unused longest is shut down for the next.
const MOST_RUNNING: usize = 4;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, TS)]
#[ts(export, export_to = "simulator.ts")]
#[serde(rename_all = "lowercase")]
pub enum SimulatorPhase {
    Off,
    /// Copying the base simulator, once per thread.
    Creating,
    Booting,
    On,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, TS)]
#[ts(export, export_to = "simulator.ts")]
#[serde(rename_all = "lowercase")]
pub enum SimulatorRunPhase {
    /// Nothing has run since the simulator was made.
    Idle,
    Working,
    Running,
    Failed,
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "simulator.ts")]
#[serde(rename_all = "camelCase")]
pub struct SimulatorRun {
    pub phase: SimulatorRunPhase,
    /// What a run is doing now, as a phrase: "Building".
    pub step: Option<String>,
    pub app: Option<String>,
    /// What went wrong: the compiler's own errors where there are any.
    pub error: Option<String>,
    /// When this run began, in ms since the epoch.
    pub started: Option<f64>,
    /// Whether the agent's next change runs it again.
    pub again: bool,
}

impl Default for SimulatorRun {
    fn default() -> Self {
        Self { phase: SimulatorRunPhase::Idle, step: None, app: None, error: None, started: None, again: false }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "simulator.ts")]
#[serde(rename_all = "camelCase")]
pub struct SimulatorDevice {
    pub udid: String,
    pub model: String,
    pub system: String,
    /// The simulator this is a copy of, where the reader picked one.
    pub copy_of: Option<String>,
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "simulator.ts")]
#[serde(rename_all = "camelCase")]
pub struct SimulatorState {
    /// Whose simulator it is: the session, or `atom:<id>` for an Atom, whose
    /// chat gets a new session id when it is reset.
    pub owner: String,
    /// Why this machine has no simulators, where it has none.
    pub unsupported: Option<String>,
    pub phase: SimulatorPhase,
    pub error: Option<String>,
    pub device: Option<SimulatorDevice>,
    /// How the device is held: 1 upright, 2 upside down, 3 and 4 on its side,
    /// its top to the left and to the right.
    #[ts(type = "1 | 2 | 3 | 4")]
    pub orientation: u32,
    pub run: SimulatorRun,
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "simulator.ts")]
#[serde(rename_all = "camelCase")]
pub struct SimulatorBase {
    /// Empty for a new one, copied from nothing.
    pub id: String,
    pub name: String,
    pub detail: String,
    pub selected: bool,
    /// Running, which Xcode will not copy.
    pub running: bool,
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "simulator.ts")]
#[serde(rename_all = "camelCase")]
pub struct SimulatorStill {
    /// The app's bundle id.
    pub app: String,
    /// The screen in points, which `frame` is in too.
    pub width: f64,
    pub height: f64,
    pub elements: Vec<SimulatorElement>,
    /// A PNG as base64.
    pub picture: String,
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "simulator.ts")]
pub struct SimulatorElement {
    pub role: String,
    pub label: String,
    pub value: String,
    /// x, y, width and height.
    pub frame: [f64; 4],
}

/// `simulators.json`: the devices Carbon made, and what each project picked.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Saved {
    devices: BTreeMap<String, Made>,
    projects: BTreeMap<String, Pick>,
}

/// A device Carbon made. The only ones it ever deletes.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Made {
    udid: String,
    copy_of: Option<String>,
    /// The app to run again after a turn, set by the first run.
    app: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Pick {
    base: Option<String>,
    app: Option<String>,
}

/// Where a session's simulator belongs.
#[derive(Debug, Clone)]
struct Owner {
    key: String,
    session: String,
    cwd: String,
    project: String,
    title: String,
}

struct Sim {
    key: String,
    /// Held across everything that starts, stops or replaces the device.
    gate: tokio::sync::Mutex<()>,
    phase: watch::Sender<SimulatorPhase>,
    now: Mutex<Now>,
}

struct Now {
    error: Option<String>,
    device: Option<SimulatorDevice>,
    orientation: u32,
    engine: Option<Arc<Engine>>,
    used: Instant,
    run: SimulatorRun,
    job: Option<run::Job>,
    metro: Option<run::Metro>,
    /// The checkout as the last run built it.
    tree: Option<String>,
    /// What the last snapshot named, for `@e12`.
    seen: Vec<act::Seen>,
}

static SINK: OnceLock<Sink> = OnceLock::new();
static SIMS: LazyLock<Mutex<HashMap<String, Arc<Sim>>>> = LazyLock::new(Mutex::default);
/// Guards the file. Held only to read or rewrite it.
static FILE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Starts the clock that shuts idle simulators down and removes the ones whose
/// thread is gone.
pub fn install(sink: Sink) {
    if !cfg!(target_os = "macos") || SINK.set(sink).is_err() {
        return;
    }
    tokio::spawn(async {
        for tick in 0u64.. {
            tokio::time::sleep(Duration::from_secs(60)).await;
            rest().await;
            if tick % 10 == 0 {
                sweep().await;
            }
        }
    });
}

async fn file() -> Result<PathBuf, String> {
    Ok(crate::store::get_home_app_dir().await.map_err(|e| e.to_string())?.join("simulators.json"))
}

/// Builds, logs and shots, one folder per owner.
async fn folder(key: &str) -> Result<PathBuf, String> {
    let dir = crate::store::app_subdir("simulators").await.map_err(|e| e.to_string())?.join(key.replace(':', "-"));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

async fn saved() -> Result<Saved, String> {
    let _held = FILE.lock().await;
    crate::store::read_json(&file().await?).await.map_err(|e| format!("{e:#}"))
}

async fn save(edit: impl FnOnce(&mut Saved)) -> Result<(), String> {
    let _held = FILE.lock().await;
    let path = file().await?;
    let mut saved: Saved = crate::store::read_json(&path).await.map_err(|e| format!("{e:#}"))?;
    edit(&mut saved);
    let text = serde_json::to_string_pretty(&saved).map_err(|e| e.to_string())?;
    crate::store::write_atomic(&path, text).await.map_err(|e| format!("{e:#}"))
}

async fn atoms_folder() -> Option<PathBuf> {
    Some(crate::store::get_home_app_dir().await.ok()?.join("atoms"))
}

async fn owner(session: &str) -> Result<Owner, String> {
    let item = crate::store::get_session_index_item(session)
        .await
        .map_err(|e| format!("{e:#}"))?
        .ok_or("That thread no longer exists.")?;
    let folder = PathBuf::from(&item.project_path);
    let atom = atoms_folder().await.is_some_and(|atoms| folder.parent() == Some(atoms.as_path()));
    let key = match folder.file_name() {
        Some(id) if atom => format!("atom:{}", id.to_string_lossy()),
        _ => item.session_id.clone(),
    };
    Ok(Owner { key, session: item.session_id, cwd: item.cwd, project: item.project_path, title: item.title })
}

fn sim(key: &str) -> Arc<Sim> {
    SIMS.lock()
        .unwrap()
        .entry(key.to_string())
        .or_insert_with(|| {
            Arc::new(Sim {
                key: key.to_string(),
                gate: tokio::sync::Mutex::new(()),
                phase: watch::channel(SimulatorPhase::Off).0,
                now: Mutex::new(Now {
                    error: None,
                    device: None,
                    orientation: 1,
                    engine: None,
                    used: Instant::now(),
                    run: SimulatorRun::default(),
                    job: None,
                    metro: None,
                    tree: None,
                    seen: Vec::new(),
                }),
            })
        })
        .clone()
}

impl Sim {
    fn now(&self) -> std::sync::MutexGuard<'_, Now> {
        self.now.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn state(&self) -> SimulatorState {
        let now = self.now();
        SimulatorState {
            owner: self.key.clone(),
            unsupported: None,
            phase: *self.phase.borrow(),
            error: now.error.clone(),
            device: now.device.clone(),
            orientation: now.orientation,
            run: now.run.clone(),
        }
    }

    /// Tells every client, which each match on `owner`.
    fn announce(&self) {
        if let Some(sink) = SINK.get() {
            sink.emit(CHANGED, self.state()).ok();
        }
    }

    fn set(&self, phase: SimulatorPhase, error: Option<String>) {
        self.now().error = error;
        self.phase.send_replace(phase);
        self.announce();
    }

    fn touch(&self) {
        self.now().used = Instant::now();
    }

    fn engine(&self) -> Option<Arc<Engine>> {
        self.now().engine.clone().filter(|engine| engine.alive())
    }

    fn busy(&self) -> bool {
        self.now().run.phase == SimulatorRunPhase::Working
            || matches!(*self.phase.borrow(), SimulatorPhase::Creating | SimulatorPhase::Booting)
    }
}

/// Whether anything is being copied, booted or built, so a server waiting to
/// restart does not cut it short.
pub fn any_working() -> bool {
    SIMS.lock().unwrap().values().any(|sim| sim.busy())
}

/// Starts the owner's simulator if it is off, making it first if there is
/// none, and answers once its screen can be seen. It may still be booting.
async fn open(owner: &Owner) -> Result<(Arc<Sim>, Arc<Engine>), String> {
    let owner = owner.clone();
    // On its own task: a caller that gives up half way must not leave a device
    // made and in no record.
    let opening = tokio::spawn(async move {
        let sim = sim(&owner.key);
        let _gate = sim.gate.lock().await;
        // Asked with the gate held: settling the thread may be what held it.
        wanted(&owner).await?;
        sim.touch();
        if let Some(engine) = sim.engine() {
            // Out of the `if`, which would hold the lock `finish_boot` sets through.
            let (phase, device) = (*sim.phase.borrow(), sim.now().device.clone());
            if let (SimulatorPhase::Failed, Some(device)) = (phase, device) {
                finish_boot(&sim, &engine, device.udid);
            }
            return Ok((sim.clone(), engine));
        }
        match start(&owner, &sim).await {
            Ok(engine) => Ok((sim.clone(), engine)),
            Err(why) => {
                sim.set(SimulatorPhase::Failed, Some(why.clone()));
                Err(why)
            }
        }
    });
    opening.await.map_err(|e| e.to_string())?
}

/// The simulator of an owner for someone to watch. Boots nothing: a viewer
/// comes back by itself when its video ends, so one that did would undo Shut
/// down. A new engine is all it starts, on a device whose own had crashed.
#[cfg(any(feature = "serve", feature = "desktop"))]
async fn attach(owner: &Owner) -> Result<(Arc<Sim>, Arc<Engine>), String> {
    const OFF: &str = "The simulator is off.";
    let sim = sim(&owner.key);
    let _gate = sim.gate.lock().await;
    if !matches!(*sim.phase.borrow(), SimulatorPhase::On | SimulatorPhase::Booting) {
        return Err(OFF.into());
    }
    sim.touch();
    if let Some(engine) = sim.engine() {
        return Ok((sim.clone(), engine));
    }
    let device = sim.now().device.clone().ok_or(OFF)?;
    if !simctl::list().await?.find(&device.udid).is_some_and(|d| d.booted()) {
        return Err(OFF.into());
    }
    let engine = start(owner, &sim).await.inspect_err(|why| sim.set(SimulatorPhase::Failed, Some(why.clone())))?;
    Ok((sim.clone(), engine))
}

/// Refuses a simulator to a thread that was settled or an Atom that was
/// deleted, whose own was just removed.
async fn wanted(owner: &Owner) -> Result<(), String> {
    if let Some(atom) = owner.key.strip_prefix("atom:") {
        return match atoms_folder().await.is_none_or(|atoms| atoms.join(atom).is_dir()) {
            true => Ok(()),
            false => Err("That Atom no longer exists.".into()),
        };
    }
    match crate::store::get_session_index_item(&owner.key).await.map_err(|e| format!("{e:#}"))? {
        Some(item) if !item.archived => Ok(()),
        Some(_) => Err("This thread is settled. Bring it back to use its simulator.".into()),
        None => Err("That thread no longer exists.".into()),
    }
}

async fn start(owner: &Owner, sim: &Arc<Sim>) -> Result<Arc<Engine>, String> {
    let dir = simctl::developer_dir().await?;
    let mut listing = simctl::list().await?;
    let made = saved().await?.devices.remove(&owner.key);
    let mut device = made.as_ref().and_then(|made| listing.find(&made.udid));
    if device.is_none() {
        sim.set(SimulatorPhase::Creating, None);
        let udid = create(owner, &listing).await?;
        listing = simctl::list().await?;
        device = listing.find(&udid);
    }
    let device = device.ok_or("The new simulator did not appear in Xcode's list.")?;
    let copy_of = saved().await?.devices.remove(&owner.key).and_then(|made| made.copy_of);
    sim.now().device = Some(describe(&listing, &device, copy_of));
    let started = start_device(sim, &device, &dir).await;
    if started.is_err() {
        // Left on, it would be a phone nobody can see or shut down.
        let _ = simctl(&["shutdown", &device.udid], QUICK).await;
    }
    started
}

fn describe(listing: &Listing, device: &Device, copy_of: Option<String>) -> SimulatorDevice {
    SimulatorDevice {
        udid: device.udid.clone(),
        model: listing.model(&device.device_type_identifier),
        system: device.runtime.clone(),
        copy_of,
    }
}

async fn start_device(sim: &Arc<Sim>, device: &Device, dir: &std::path::Path) -> Result<Arc<Engine>, String> {
    let booted = device.booted();
    if !booted {
        make_room(&sim.key).await;
        // Upright again: a boot forgets how the device was held.
        sim.now().orientation = 1;
        sim.set(SimulatorPhase::Booting, None);
        boot(&device.udid).await?;
    }
    // The first try lands while the device is still bringing its screen up.
    let mut engine = Engine::start(&device.udid, dir).await;
    for _ in 0..5 {
        if engine.is_ok() {
            break;
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
        engine = Engine::start(&device.udid, dir).await;
    }
    let engine = engine?;
    sim.now().engine = Some(engine.clone());
    if booted {
        sim.set(SimulatorPhase::On, None);
    } else {
        finish_boot(sim, &engine, device.udid.clone());
    }
    watch_exit(sim.clone(), &engine, device.udid.clone());
    Ok(engine)
}

/// Waits for the home screen, then calls the simulator on. Its picture shows
/// meanwhile. Run again where the last wait gave up on a slow boot.
fn finish_boot(sim: &Arc<Sim>, engine: &Arc<Engine>, udid: String) {
    sim.set(SimulatorPhase::Booting, None);
    let (sim, engine) = (sim.clone(), Arc::downgrade(engine));
    tokio::spawn(async move {
        let up = simctl(&["bootstatus", &udid], SLOW).await;
        let still = engine.upgrade().is_some_and(|engine| engine.alive());
        if still && *sim.phase.borrow() == SimulatorPhase::Booting {
            match up {
                Ok(_) => sim.set(SimulatorPhase::On, None),
                Err(why) => sim.set(SimulatorPhase::Failed, Some(why)),
            }
        }
    });
}

/// Notices a simulator shut down from outside, or an engine that crashed: the
/// next viewer or command starts another.
fn watch_exit(sim: Arc<Sim>, engine: &Arc<Engine>, udid: String) {
    let mut gone = engine.gone.subscribe();
    let engine = Arc::downgrade(engine);
    tokio::spawn(async move {
        if gone.wait_for(|gone| *gone).await.is_err() {
            return;
        }
        let ours = {
            let mut now = sim.now();
            let ours = now.engine.as_ref().is_some_and(|e| std::ptr::eq(Arc::as_ptr(e), engine.as_ptr()));
            if ours {
                now.engine = None;
            }
            ours
        };
        if !ours {
            return;
        }
        let running = simctl::list().await.ok().and_then(|l| l.find(&udid)).is_some_and(|d| d.booted());
        if running {
            sim.announce();
        } else {
            run::stop(&sim).await;
            sim.set(SimulatorPhase::Off, None);
        }
    });
}

async fn boot(udid: &str) -> Result<(), String> {
    match simctl(&["boot", udid], SLOW).await {
        Err(why) if !why.contains("current state: Booted") => Err(why),
        _ => Ok(()),
    }
}

/// Makes the owner's device: a copy of the project's pick, with everything on
/// it, or a new one. Recorded before anything else can fail, since a device in
/// no record is one nothing would ever remove.
async fn create(owner: &Owner, listing: &Listing) -> Result<String, String> {
    let name = device_name(&owner.title);
    let pick = saved().await?.projects.remove(&owner.project).and_then(|pick| pick.base);
    let base = pick.and_then(|udid| listing.find(&udid));
    let (udid, copy_of) = match &base {
        Some(base) if base.booted() => {
            return Err(format!("{} is running, and Xcode only copies a simulator that is shut down. Shut it down or pick another.", base.name))
        }
        Some(base) => (simctl(&["clone", &base.udid, &name], SLOW).await?, Some(base.name.clone())),
        None => {
            let (phone, system) = listing.default_device().ok_or(
                "Xcode has no iOS simulator yet. Add one in Xcode → Settings → Components, or run `xcodebuild -downloadPlatform iOS`.",
            )?;
            (simctl(&["create", &name, &phone.identifier, &system.identifier], SLOW).await?, None)
        }
    };
    let udid = udid.trim().to_string();
    save(|saved| {
        let app = saved.devices.remove(&owner.key).and_then(|old| old.app);
        saved.devices.insert(owner.key.clone(), Made { udid: udid.clone(), copy_of, app });
    })
    .await?;
    Ok(udid)
}

fn device_name(title: &str) -> String {
    let title: String = title.chars().filter(|c| !c.is_control()).take(40).collect();
    match title.trim() {
        "" => "Carbon".into(),
        title => format!("Carbon – {title}"),
    }
}

async fn make_room(key: &str) {
    loop {
        let oldest = {
            let sims = SIMS.lock().unwrap();
            let on: Vec<_> = sims.values().filter(|s| s.key != key && s.engine().is_some()).cloned().collect();
            if on.len() < MOST_RUNNING {
                return;
            }
            on.into_iter()
                .filter(|s| !s.busy() && !s.engine().is_some_and(|e| e.watched()))
                .min_by_key(|s| s.now().used)
        };
        match oldest {
            Some(sim) => shut_down(&sim).await,
            None => return,
        }
    }
}

/// Shuts a simulator down. Its apps and data stay on it.
async fn shut_down(sim: &Arc<Sim>) {
    let _gate = sim.gate.lock().await;
    halt(sim).await;
    sim.set(SimulatorPhase::Off, None);
}

/// [`shut_down`] for a caller already holding the gate.
async fn halt(sim: &Arc<Sim>) {
    run::stop(sim).await;
    let (engine, device) = {
        let mut now = sim.now();
        now.seen.clear();
        (now.engine.take(), now.device.clone())
    };
    drop(engine);
    if let Some(device) = device {
        let _ = simctl(&["shutdown", &device.udid], QUICK).await;
    }
}

async fn rest() {
    let sims: Vec<_> = SIMS.lock().unwrap().values().cloned().collect();
    for sim in sims {
        let Some(engine) = sim.engine() else { continue };
        if engine.watched() || sim.busy() {
            sim.touch();
        } else if sim.now().used.elapsed() > IDLE {
            drop(engine);
            shut_down(&sim).await;
        }
    }
}

/// Removes devices whose thread was settled or deleted while nothing here
/// noticed, and shuts down any left running by a server that stopped.
async fn sweep() {
    let (Ok(saved), Ok(index)) = (saved().await, crate::store::read_index().await) else { return };
    if saved.devices.is_empty() {
        return;
    }
    let atoms = atoms_folder().await;
    for key in saved.devices.keys() {
        let kept = match key.strip_prefix("atom:") {
            Some(id) => atoms.as_ref().is_none_or(|atoms| atoms.join(id).is_dir()),
            None => index.iter().any(|item| &item.session_id == key && !item.archived),
        };
        if !kept {
            remove(key).await;
        }
    }
    let Ok(listing) = simctl::list().await else { return };
    for (key, made) in &saved.devices {
        if !listing.find(&made.udid).is_some_and(|d| d.booted()) {
            continue;
        }
        let sim = sim(key);
        // Held, something is starting or stopping it right now.
        let Ok(_gate) = sim.gate.try_lock() else { continue };
        if sim.engine().is_none() && !sim.busy() {
            run::stop(&sim).await;
            let _ = simctl(&["shutdown", &made.udid], QUICK).await;
            sim.set(SimulatorPhase::Off, None);
        }
    }
}

/// Deletes an owner's simulator with everything on it.
async fn remove(key: &str) {
    let sim = sim(key);
    let _gate = sim.gate.lock().await;
    erase(&sim).await;
    sim.set(SimulatorPhase::Off, None);
    if let Ok(dir) = folder(key).await {
        let _ = tokio::fs::remove_dir_all(dir).await;
    }
    SIMS.lock().unwrap().remove(key);
}

async fn erase(sim: &Arc<Sim>) {
    halt(sim).await;
    sim.now().device = None;
    let made = saved().await.ok().and_then(|mut saved| saved.devices.remove(&sim.key));
    let Some(made) = made else { return };
    let _ = simctl(&["shutdown", &made.udid], QUICK).await;
    let deleted = simctl(&["delete", &made.udid], SLOW).await;
    // One that would not go stays on record for the next sweep.
    if deleted.is_ok() || simctl::list().await.is_ok_and(|l| l.find(&made.udid).is_none()) {
        let _ = save(|saved| drop(saved.devices.remove(&sim.key))).await;
    }
}

/// A settled or deleted thread's simulator goes with it. An Atom's stays
/// through a reset, and goes with the Atom at the next sweep.
pub fn forget(session: &str) {
    if SINK.get().is_none() {
        return;
    }
    let session = session.to_string();
    tokio::spawn(async move {
        // One being made right now is in no record yet, only in memory.
        let known = SIMS.lock().unwrap().contains_key(&session);
        if known || saved().await.is_ok_and(|saved| saved.devices.contains_key(&session)) {
            remove(&session).await;
        }
    });
}

/// Shuts every running simulator down, for a server that is not coming back.
pub async fn stop_all() {
    let sims: Vec<_> = SIMS.lock().unwrap().values().cloned().collect();
    futures_util::future::join_all(sims.iter().filter(|s| s.engine().is_some()).map(shut_down)).await;
}

// What the app asks.

/// The simulator of a session as it stands, starting nothing.
pub async fn state(session: String) -> Result<SimulatorState, String> {
    let owner = owner(&session).await?;
    let sim = sim(&owner.key);
    if let Err(why) = simctl::developer_dir().await {
        return Ok(SimulatorState { unsupported: Some(why), ..sim.state() });
    }
    recall(&sim).await;
    Ok(sim.state())
}

/// Fills in the device a server that has just started has on record and not in
/// memory. Without it the pane reads as having none, and replaces one with all
/// its apps without asking.
async fn recall(sim: &Arc<Sim>) {
    // Held, whatever holds it is about to say what the device is.
    let Ok(_gate) = sim.gate.try_lock() else { return };
    if sim.now().device.is_some() {
        return;
    }
    let Some(made) = saved().await.ok().and_then(|mut saved| saved.devices.remove(&sim.key)) else { return };
    let Ok(listing) = simctl::list().await else { return };
    if let Some(device) = listing.find(&made.udid) {
        sim.now().device = Some(describe(&listing, &device, made.copy_of));
    }
}

pub async fn open_session(session: String) -> Result<SimulatorState, String> {
    let owner = owner(&session).await?;
    let (sim, _) = open(&owner).await?;
    run::catch_up(&owner, &sim).await;
    Ok(sim.state())
}

pub async fn close_session(session: String) -> Result<(), String> {
    shut_down(&sim(&owner(&session).await?.key)).await;
    Ok(())
}

/// What a new simulator in this project can be a copy of.
pub async fn bases(session: String) -> Result<Vec<SimulatorBase>, String> {
    let owner = owner(&session).await?;
    let listing = simctl::list().await?;
    let saved = saved().await?;
    let picked = saved.projects.get(&owner.project).and_then(|p| p.base.clone()).filter(|udid| listing.find(udid).is_some());
    let mut out = Vec::new();
    if let Some((phone, system)) = listing.default_device() {
        out.push(SimulatorBase {
            id: String::new(),
            name: format!("New {}", phone.name),
            detail: system.name.clone(),
            selected: picked.is_none(),
            running: false,
        });
    }
    // Carbon's own copies are not something to copy, in this home or another.
    let devices = listing.devices().into_iter().filter(|d| !d.name.starts_with("Carbon – ") && d.name != "Carbon");
    out.extend(devices.map(|device: Device| {
        let model = listing.model(&device.device_type_identifier);
        SimulatorBase {
            detail: if device.name == model { device.runtime.clone() } else { format!("{model}, {}", device.runtime) },
            selected: picked.as_deref() == Some(&device.udid),
            running: device.booted(),
            id: device.udid,
            name: device.name,
        }
    }));
    Ok(out)
}

/// Picks what this project copies, and replaces this session's simulator with
/// a new copy of it.
pub async fn pick_base(session: String, base: String) -> Result<SimulatorState, String> {
    let owner = owner(&session).await?;
    let sim = sim(&owner.key);
    if !base.is_empty() {
        let device = simctl::list().await?.find(&base).ok_or("That simulator no longer exists.")?;
        if device.booted() {
            return Err(format!("{} is running. Shut it down first, since Xcode only copies a simulator that is off.", device.name));
        }
    }
    save(|saved| saved.projects.entry(owner.project.clone()).or_default().base = Some(base).filter(|b| !b.is_empty())).await?;
    {
        let _gate = sim.gate.lock().await;
        erase(&sim).await;
        sim.now().run = SimulatorRun::default();
        sim.set(SimulatorPhase::Off, None);
    }
    open_session(session).await
}

pub async fn apps(session: String) -> Result<Vec<SimulatorApp>, String> {
    let owner = owner(&session).await?;
    run::apps(&owner).await
}

/// Starts building and answers at once: how it goes arrives as `CHANGED`.
pub async fn run_app(session: String, app: Option<String>) -> Result<SimulatorState, String> {
    let owner = owner(&session).await?;
    let sim = sim(&owner.key);
    run::begin(&owner, &sim, app, false).await?;
    Ok(sim.state())
}

/// Stops the run, and stops running the app again after each turn.
pub async fn stop_run(session: String) -> Result<(), String> {
    let sim = sim(&owner(&session).await?.key);
    run::stop(&sim).await;
    sim.announce();
    save(|saved| {
        if let Some(made) = saved.devices.get_mut(&sim.key) {
            made.app = None;
        }
    })
    .await
}

/// The build's log, or the running app's.
pub async fn log(session: String, build: bool) -> Result<String, String> {
    run::log(&owner(&session).await?.key, build, 400).await
}

/// The screen as it is now with everything on it, for Ask, which marks a
/// picture rather than an app that goes on moving under the marks.
pub async fn still(session: String) -> Result<SimulatorStill, String> {
    let sim = sim(&owner(&session).await?.key);
    let engine = sim.engine().ok_or("The simulator is off.")?;
    sim.touch();
    act::still(&sim, &engine).await
}
