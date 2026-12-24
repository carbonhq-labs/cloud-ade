//! Building an app and opening it on a thread's simulator: Xcode projects,
//! and Expo and React Native apps with their Metro server.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use ts_rs::TS;

use super::simctl::{simctl, QUICK, SLOW};
use super::{act, folder, save, saved, Owner, Sim, SimulatorRun, SimulatorRunPhase as Phase};

const EXPO_GO: &str = "host.exp.Exponent";
/// Folders deep enough into a repo to hold an app, and no deeper: a monorepo
/// keeps its own at `apps/x` or `packages/x/example`.
const DEPTH: usize = 4;
const SKIP: [&str; 12] =
    ["node_modules", "Pods", "build", "dist", "target", "DerivedData", "Carthage", "vendor", "SourcePackages", "android", "Tests", "fixtures"];

/// An app this checkout can run.
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "simulator.ts")]
#[serde(rename_all = "camelCase")]
pub struct SimulatorApp {
    /// What `carbon simulator run <id>` takes.
    pub id: String,
    pub name: String,
    pub detail: String,
    pub selected: bool,
    #[serde(skip)]
    kind: Kind,
}

#[derive(Debug, Clone, PartialEq)]
enum Kind {
    /// `container` is the workspace or project xcodebuild is given.
    Xcode { container: PathBuf, scheme: String, generate: bool },
    /// Runs inside Expo's own app, so nothing is compiled.
    ExpoGo { dir: PathBuf },
    /// An Expo or React Native app compiled with its native code.
    Native { dir: PathBuf, expo: bool },
}

/// The task doing a run. Dropping it stops whatever it had started.
pub struct Job {
    task: tokio::task::JoinHandle<()>,
    /// A turn ended while this ran, so what it built is already old.
    stale: bool,
}

impl Drop for Job {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// The JavaScript server a running Expo or React Native app loads from.
pub struct Metro {
    dir: PathBuf,
    port: u16,
    group: Group,
}

/// A child and everything it started, killed together when this drops: npx and
/// xcodebuild both leave the work to processes of their own.
struct Group {
    child: tokio::process::Child,
    #[cfg(unix)]
    id: Option<u32>,
}

impl Group {
    fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }
}

impl Drop for Group {
    fn drop(&mut self) {
        #[cfg(unix)]
        if let Some(id) = self.id {
            // Not after it was reaped, when the number may be someone else's.
            if self.alive() {
                unsafe { libc::kill(-(id as libc::pid_t), libc::SIGKILL) };
            }
        }
        let _ = self.child.start_kill();
    }
}

fn spawn(program: &Path, args: &[&str], cwd: &Path, developer_dir: &Path) -> std::io::Result<Group> {
    let mut command = tokio::process::Command::new(program);
    command
        .args(args)
        .current_dir(cwd)
        .env("PATH", crate::binpath::child_path(Vec::new()))
        .env("DEVELOPER_DIR", developer_dir)
        // CocoaPods fails on a path or a file with an accent without it.
        .env("LANG", "en_US.UTF-8")
        .env("EXPO_NO_TELEMETRY", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    command.process_group(0);
    let child = command.spawn()?;
    Ok(Group {
        #[cfg(unix)]
        id: child.id(),
        child,
    })
}

/// Copies a child's output into `log`, handing each line to `each`.
fn follow(group: &mut Group, log: tokio::fs::File, each: impl Fn(&str) + Send + Sync + 'static) -> Vec<tokio::task::JoinHandle<()>> {
    let log = Arc::new(tokio::sync::Mutex::new(log));
    let each = Arc::new(each);
    let mut readers = Vec::new();
    let mut read = |pipe: Box<dyn tokio::io::AsyncRead + Send + Unpin>| {
        let (log, each) = (log.clone(), each.clone());
        readers.push(tokio::spawn(async move {
            let mut lines = BufReader::new(pipe).split(b'\n');
            while let Ok(Some(line)) = lines.next_segment().await {
                let line = String::from_utf8_lossy(&line);
                each(&line);
                let _ = log.lock().await.write_all(format!("{line}\n").as_bytes()).await;
            }
        }));
    };
    if let Some(out) = group.child.stdout.take() {
        read(Box::new(out));
    }
    if let Some(err) = group.child.stderr.take() {
        read(Box::new(err));
    }
    readers
}

// Finding apps.

/// The apps in the owner's checkout, or in every attached project for an Atom,
/// whose own folder holds none.
pub async fn apps(owner: &Owner) -> Result<Vec<SimulatorApp>, String> {
    let atom = owner.key.starts_with("atom:");
    let roots: Vec<PathBuf> = match atom {
        true => crate::projects::read_projects()
            .await
            .map_err(|e| format!("{e:?}"))?
            .into_iter()
            .map(|p| PathBuf::from(p.path))
            .collect(),
        false => vec![PathBuf::from(&owner.cwd)],
    };
    let mut found = tokio::task::spawn_blocking(move || {
        roots
            .iter()
            .flat_map(|root| {
                let name = root.file_name().unwrap_or_default().to_string_lossy().into_owned();
                scan(root).into_iter().map(move |mut app| {
                    if atom {
                        app.id = format!("{name}/{}", app.id);
                    }
                    app
                })
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|e| e.to_string())?;
    let saved = saved().await?;
    let made = saved.devices.get(&owner.key).and_then(|m| m.app.clone());
    let pick = made.or_else(|| saved.projects.get(&owner.project).and_then(|p| p.app.clone()));
    let at = found.iter().position(|app| Some(&app.id) == pick.as_ref()).unwrap_or(0);
    if let Some(app) = found.get_mut(at) {
        app.selected = true;
    }
    Ok(found)
}

fn scan(root: &Path) -> Vec<SimulatorApp> {
    let mut out = Vec::new();
    walk(root, root, 0, &mut out);
    out
}

fn walk(root: &Path, dir: &Path, depth: usize, out: &mut Vec<SimulatorApp>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut names: Vec<_> = entries.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    let place = dir.strip_prefix(root).unwrap_or(dir).to_string_lossy().into_owned();
    if let Some(apps) = script_app(dir, &place, &names) {
        // Its `ios` folder is the same app again.
        out.extend(apps);
        return;
    }
    xcode_apps(dir, &place, &names, out);
    if depth == DEPTH {
        return;
    }
    for name in names {
        let path = dir.join(&name);
        let bundle = name.ends_with(".xcodeproj") || name.ends_with(".xcworkspace") || name.ends_with(".app");
        let real = std::fs::symlink_metadata(&path).is_ok_and(|m| m.is_dir());
        if real && !bundle && !name.starts_with('.') && !SKIP.contains(&name.as_str()) {
            walk(root, &path, depth + 1, out);
        }
    }
}

fn at(place: &str) -> String {
    if place.is_empty() { "this folder".into() } else { place.to_string() }
}

fn id(place: &str, name: &str) -> String {
    if place.is_empty() { name.to_string() } else { format!("{place}/{name}") }
}

/// An Expo or React Native app, told from a library by what only an app has.
fn script_app(dir: &Path, place: &str, names: &[String]) -> Option<Vec<SimulatorApp>> {
    let has = |name: &str| names.iter().any(|n| n == name);
    if !has("package.json") {
        return None;
    }
    let package: Value = serde_json::from_slice(&std::fs::read(dir.join("package.json")).ok()?).ok()?;
    let needs = |name: &str| package["dependencies"][name].is_string();
    let expo = needs("expo");
    let config = has("app.json") || names.iter().any(|n| n.starts_with("app.config."));
    if !(expo || needs("react-native")) || !(config || has("ios")) {
        return None;
    }
    let config: Value = std::fs::read(dir.join("app.json")).ok().and_then(|raw| serde_json::from_slice(&raw).ok()).unwrap_or_default();
    let name = [&config["expo"]["name"], &config["displayName"], &config["name"], &package["name"]]
        .into_iter()
        .find_map(Value::as_str)
        .unwrap_or("App")
        .to_string();
    let app = |id: String, detail: String, kind| SimulatorApp { id, name: name.clone(), detail, selected: false, kind };
    let native = Kind::Native { dir: dir.into(), expo };
    if !expo || has("ios") || needs("expo-dev-client") {
        let what = if expo { "Expo" } else { "React Native" };
        return Some(vec![app(id(place, &name), format!("{what} app in {}", at(place)), native)]);
    }
    Some(vec![
        app(id(place, &name), format!("Expo app in {}, opened in Expo Go", at(place)), Kind::ExpoGo { dir: dir.into() }),
        app(format!("{}:build", id(place, &name)), format!("Expo app in {}, as its own build", at(place)), native),
    ])
}

fn xcode_apps(dir: &Path, place: &str, names: &[String], out: &mut Vec<SimulatorApp>) {
    let mut add = |scheme: String, container: PathBuf, generate: bool| {
        let file = container.file_name().unwrap_or_default().to_string_lossy().into_owned();
        out.push(SimulatorApp {
            id: id(place, &scheme),
            name: scheme.clone(),
            detail: format!("{file} in {}", at(place)),
            selected: false,
            kind: Kind::Xcode { container, scheme, generate },
        });
    };
    if names.iter().any(|n| n == "project.yml") {
        if let Some((project, targets)) = xcodegen(&dir.join("project.yml")) {
            for target in targets {
                add(target, dir.join(format!("{project}.xcodeproj")), true);
            }
            return;
        }
    }
    for name in names.iter().filter(|n| n.ends_with(".xcodeproj")) {
        let project = dir.join(name);
        let Ok(text) = std::fs::read_to_string(project.join("project.pbxproj")) else { continue };
        if !text.contains("iphoneos") && !text.contains("IPHONEOS_DEPLOYMENT_TARGET") {
            continue;
        }
        let container = workspace_of(dir, name).unwrap_or_else(|| project.clone());
        for target in app_targets(&text) {
            let schemes = schemes_of(&[&project, &container], &target);
            // With none shared, Xcode names one after each target.
            for scheme in if schemes.is_empty() { vec![target] } else { schemes } {
                add(scheme, container.clone(), false);
            }
        }
    }
}

/// The names of a project's iOS app targets.
fn app_targets(pbxproj: &str) -> Vec<String> {
    let Some(start) = pbxproj.find("/* Begin PBXNativeTarget section */") else { return Vec::new() };
    let section = &pbxproj[start..];
    let section = &section[..section.find("/* End PBXNativeTarget section */").unwrap_or(section.len())];
    let mut out = Vec::new();
    let mut name = None;
    for line in section.lines().map(str::trim) {
        if let Some(value) = line.strip_prefix("name = ") {
            name = Some(value.trim_end_matches(';').trim_matches('"').to_string());
        } else if line.contains("productType = \"com.apple.product-type.application\"") {
            out.extend(name.take());
        }
    }
    out
}

/// Shared schemes that run `target`.
fn schemes_of(containers: &[&Path], target: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for container in containers {
        let Ok(entries) = std::fs::read_dir(container.join("xcshareddata/xcschemes")) else { continue };
        for path in entries.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|e| e == "xcscheme")) {
            let text = std::fs::read_to_string(&path).unwrap_or_default();
            let runs = text
                .split("<BuildableProductRunnable")
                .nth(1)
                .and_then(|rest| rest.split("</BuildableProductRunnable>").next())
                .is_some_and(|run| run.contains(&format!("BlueprintName = \"{target}\"")));
            let name = path.file_stem().unwrap_or_default().to_string_lossy().into_owned();
            if runs && !out.contains(&name) {
                out.push(name);
            }
        }
    }
    out.sort();
    out
}

/// The workspace holding a project, beside it or one folder up: CocoaPods
/// makes one, and the project alone then misses its pods.
fn workspace_of(dir: &Path, project: &str) -> Option<PathBuf> {
    for place in [Some(dir), dir.parent()].into_iter().flatten() {
        for path in std::fs::read_dir(place).into_iter().flatten().flatten().map(|e| e.path()) {
            if path.extension().is_some_and(|e| e == "xcworkspace")
                && std::fs::read_to_string(path.join("contents.xcworkspacedata")).is_ok_and(|text| text.contains(project))
            {
                return Some(path);
            }
        }
    }
    None
}

/// An XcodeGen file's project name and iOS app targets.
fn xcodegen(path: &Path) -> Option<(String, Vec<String>)> {
    let spec: Value = serde_yaml_ng::from_slice(&std::fs::read(path).ok()?).ok()?;
    let ios = |target: &Value| match &target["platform"] {
        Value::String(one) => one.eq_ignore_ascii_case("ios"),
        Value::Array(many) => many.iter().any(|p| p.as_str().is_some_and(|p| p.eq_ignore_ascii_case("ios"))),
        _ => target["supportedDestinations"].as_array().is_some_and(|d| d.iter().any(|d| d == "iOS")),
    };
    let targets: Vec<_> = spec["targets"]
        .as_object()?
        .iter()
        .filter(|(_, target)| target["type"] == "application" && ios(target))
        .map(|(name, _)| name.clone())
        .collect();
    (!targets.is_empty()).then(|| (spec["name"].as_str().unwrap_or("Project").to_string(), targets))
}

// Running one.

/// Starts a run in the background, replacing one already going. `after_turn`
/// leaves an app alone that Metro has already handed the turn's changes.
pub async fn begin(owner: &Owner, sim: &Arc<Sim>, app: Option<String>, after_turn: bool) -> Result<(), String> {
    let apps = apps(owner).await?;
    let app = match &app {
        Some(want) => apps.iter().find(|a| &a.id == want).or_else(|| apps.iter().find(|a| &a.name == want)).ok_or(format!("There is no app called {want} here."))?,
        None => apps.iter().find(|a| a.selected).ok_or("No iOS app found here. Carbon looks for Xcode projects, and Expo and React Native apps.")?,
    }
    .clone();
    let again = !owner.key.starts_with("atom:");
    save(|saved| {
        saved.projects.entry(owner.project.clone()).or_default().app = Some(app.id.clone());
        if let Some(made) = saved.devices.get_mut(&owner.key) {
            made.app = Some(app.id.clone());
        }
    })
    .await?;
    let (owner, for_job) = (owner.clone(), sim.clone());
    let mut now = sim.now();
    now.used = std::time::Instant::now();
    now.run = SimulatorRun {
        phase: Phase::Working,
        step: Some("Starting".into()),
        app: Some(app.name.clone()),
        error: None,
        started: Some(chrono::Utc::now().timestamp_millis() as f64),
        again,
    };
    // Assigned with the lock held, so the task cannot finish before it is filed.
    now.job = Some(Job {
        stale: false,
        task: tokio::spawn(async move {
            let done = work(&owner, &for_job, &app, after_turn).await;
            // The device may have been made by this very run.
            let _ = save(|saved| {
                if let Some(made) = saved.devices.get_mut(&owner.key) {
                    made.app = Some(app.id.clone());
                }
            })
            .await;
            let stale = {
                let mut now = for_job.now();
                now.run.step = None;
                match done {
                    Ok(()) => now.run.phase = Phase::Running,
                    Err(why) => {
                        now.run.phase = Phase::Failed;
                        now.run.error = Some(why);
                    }
                }
                now.job.as_ref().is_some_and(|job| job.stale)
            };
            for_job.announce();
            if stale {
                // Not awaited here: a new run drops this one's task.
                run_again(owner, for_job);
            }
        }),
    });
    drop(now);
    sim.announce();
    Ok(())
}

/// Runs the last app once more. A function of its own because `begin` starts it
/// from inside the task `begin` spawns, a cycle the compiler cannot see through.
fn run_again(owner: Owner, sim: Arc<Sim>) {
    let run: std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send>> =
        Box::pin(async move { begin(&owner, &sim, None, true).await });
    tokio::spawn(async move {
        if let Err(why) = run.await {
            eprintln!("[simulator] {why}");
        }
    });
}

/// Waits for the run going now, for `carbon simulator run`.
pub async fn finish(sim: &Arc<Sim>) -> Result<SimulatorRun, String> {
    loop {
        let run = sim.now().run.clone();
        match run.phase {
            Phase::Working => tokio::time::sleep(Duration::from_millis(300)).await,
            Phase::Running => return Ok(run),
            Phase::Failed => return Err(run.error.unwrap_or_else(|| "The app did not run.".into())),
            Phase::Idle => return Err("The run was stopped.".into()),
        }
    }
}

/// Stops a run and the app's JavaScript server, and runs nothing again.
pub async fn stop(sim: &Arc<Sim>) {
    let (job, metro) = {
        let mut now = sim.now();
        now.run = SimulatorRun::default();
        (now.job.take(), now.metro.take())
    };
    drop((job, metro));
}

/// Opens the thread's app again on a simulator that was off.
pub async fn catch_up(owner: &Owner, sim: &Arc<Sim>) {
    if sim.now().run.phase != Phase::Idle {
        return;
    }
    let had = saved().await.ok().and_then(|mut s| s.devices.remove(&owner.key)).and_then(|made| made.app);
    if had.is_some() {
        if let Err(why) = begin(owner, sim, had, false).await {
            eprintln!("[simulator] {why}");
        }
    }
}

/// A turn ended: what it changed is built and opened, once the thread has run
/// its app a first time. A simulator that is off waits for its next open.
pub fn turn_ended(session: &str, head: Option<String>) {
    let running = {
        let sims = super::SIMS.lock().unwrap();
        sims.get(session).filter(|sim| sim.engine().is_some() && sim.now().run.again).cloned()
    };
    let Some(sim) = running else { return };
    let session = session.to_string();
    tokio::spawn(async move {
        {
            let mut now = sim.now();
            if head.is_some() && head == now.tree {
                return;
            }
            if let Some(job) = now.job.as_mut().filter(|job| !job.task.is_finished()) {
                job.stale = true;
                return;
            }
        }
        let Ok(owner) = super::owner(&session).await else { return };
        if let Err(why) = begin(&owner, &sim, None, true).await {
            eprintln!("[simulator] {why}");
        }
    });
}

fn step(sim: &Sim, step: &str) {
    sim.now().run.step = Some(step.to_string());
    sim.announce();
}

async fn work(owner: &Owner, sim: &Arc<Sim>, app: &SimulatorApp, after_turn: bool) -> Result<(), String> {
    let tree = crate::git::snapshot_tree(&owner.cwd).await;
    {
        let mut now = sim.now();
        // With no git there is nothing to tell a turn that changed files from
        // one that only talked, so the app is left as it is.
        now.run.again &= tree.is_some();
        now.tree = tree;
    }
    // The device boots while the app builds.
    super::open(owner).await?;
    let udid = sim.now().device.as_ref().map(|d| d.udid.clone()).ok_or("The simulator is off.")?;
    let here = folder(&owner.key).await?;
    let run = Run { owner, sim, udid, here, xcode: super::simctl::developer_dir().await? };
    let live = |dir: &Path| after_turn && sim.now().metro.as_mut().is_some_and(|m| m.dir == dir && m.group.alive());
    match &app.kind {
        Kind::ExpoGo { dir } if live(dir) => return Ok(()),
        Kind::Native { dir, .. } if live(dir) && run.built_native(dir).is_some() => return Ok(()),
        _ => {}
    }
    let _ = tokio::fs::write(run.here.join("build.log"), "").await;
    match &app.kind {
        Kind::Xcode { container, scheme, generate } => {
            let dir = container.parent().unwrap_or(container);
            if *generate {
                run.generate(dir, container).await?;
            }
            let built = run.build(container, scheme).await?;
            let bundle = run.install(&built).await?;
            run.launch(&bundle, &[]).await
        }
        Kind::ExpoGo { dir } => {
            run.packages(dir).await?;
            let (port, go) = tokio::join!(run.metro(dir, true), run.expo_go(dir));
            let (port, _) = (port?, go?);
            step(sim, "Opening");
            act::ready(owner).await?;
            // Its first-run tour would cover the app.
            run.launch(EXPO_GO, &["-EXDevMenuIsOnboardingFinished", "YES", "-ExpoGoOnboardingFinished", "YES"]).await?;
            run.link(EXPO_GO, "exp", &format!("exp://127.0.0.1:{port}")).await
        }
        Kind::Native { dir, expo } => {
            run.packages(dir).await?;
            let port = run.metro(dir, *expo).await?;
            let bundle = run.native(dir, *expo).await?;
            let location = format!("127.0.0.1:{port}");
            // Where React Native looks for Metro, over the port it was built with.
            run.launch(&bundle, &["-RCT_jsLocation", &location, "-EXDevMenuIsOnboardingFinished", "YES"]).await?;
            match run.dev_client(&bundle).await {
                Some(scheme) => {
                    let url = format!("{scheme}://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A{port}");
                    run.link(&bundle, &scheme, &url).await
                }
                None => Ok(()),
            }
        }
    }
}

struct Run<'a> {
    owner: &'a Owner,
    sim: &'a Arc<Sim>,
    udid: String,
    here: PathBuf,
    xcode: PathBuf,
}

/// How long one tool may take. A hung build would otherwise hold off every
/// update of the server for good.
const LONGEST: Duration = Duration::from_secs(60 * 60);

/// The address and version of the Expo Go for an SDK, as Expo has it now.
async fn expo_release(sdk: &str) -> Result<(String, String), String> {
    let versions: Value = crate::http()
        .get("https://api.expo.dev/v2/versions/latest")
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|_| "Could not reach Expo to find the right Expo Go.")?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    let release = &versions["data"]["sdkVersions"][format!("{sdk}.0.0")];
    let (Some(url), Some(version)) = (release["iosClientUrl"].as_str(), release["iosClientVersion"].as_str()) else {
        return Err(format!("Expo has no Expo Go for SDK {sdk}. Pick this app's own build instead."));
    };
    if version.is_empty() || !version.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-') {
        return Err("Expo answered with a version Carbon does not understand.".into());
    }
    Ok((url.to_string(), version.to_string()))
}

impl Run<'_> {
    /// Runs a tool to its end. Its output goes in the build log, and what it
    /// says went wrong is the error.
    async fn tool(&self, program: &str, args: &[&str], cwd: &Path, missing: &str) -> Result<(), String> {
        let log = open_log(&self.here.join("build.log")).await?;
        let path = match program.starts_with('/') {
            true => PathBuf::from(program),
            false => find(program).ok_or(missing)?,
        };
        let mut group = spawn(&path, args, cwd, &self.xcode).map_err(|e| format!("Could not run {program}: {e}"))?;
        let said = Arc::new(Mutex::new((Vec::<String>::new(), std::collections::VecDeque::<String>::new())));
        let (keep, root) = (said.clone(), format!("{}/", self.owner.cwd));
        let readers = follow(&mut group, log, move |line| {
            let line = line.trim_end();
            let mut said = keep.lock().unwrap();
            if is_error(line) {
                let line = line.replace(&root, "");
                if said.0.len() < 12 && !said.0.contains(&line) {
                    said.0.push(line);
                }
            }
            if !line.is_empty() {
                said.1.push_back(line.to_string());
                if said.1.len() > 12 {
                    said.1.pop_front();
                }
            }
        });
        let status = tokio::time::timeout(LONGEST, group.child.wait())
            .await
            .map_err(|_| format!("{program} was still going after an hour, so Carbon stopped it."))?
            .map_err(|e| e.to_string())?;
        // A daemon the tool left behind can hold its pipes open.
        for reader in readers {
            let _ = tokio::time::timeout(Duration::from_secs(2), reader).await;
        }
        if status.success() {
            return Ok(());
        }
        let (errors, tail) = std::mem::take(&mut *said.lock().unwrap());
        Err(if errors.is_empty() { Vec::from(tail).join("\n") } else { errors.join("\n") })
    }

    async fn generate(&self, dir: &Path, project: &Path) -> Result<(), String> {
        if find("xcodegen").is_none() && project.exists() {
            return Ok(());
        }
        step(self.sim, "Generating the Xcode project");
        self.tool("xcodegen", &["generate"], dir, "This project is made with XcodeGen. Install it with `brew install xcodegen`, then run again.").await
    }

    /// Builds a scheme for the simulator and answers the `.app`.
    async fn build(&self, container: &Path, scheme: &str) -> Result<PathBuf, String> {
        step(self.sim, "Building");
        let derived = self.here.join("build").join(short_hash(&container.to_string_lossy()));
        let flag = if container.extension().is_some_and(|e| e == "xcworkspace") { "-workspace" } else { "-project" };
        let (container, derived_arg) = (container.to_string_lossy(), derived.to_string_lossy());
        // Any simulator, at this Mac's own architecture: naming the device
        // would have Xcode boot and ready it for debugging first.
        let destination = "generic/platform=iOS Simulator";
        let arch = if cfg!(target_arch = "aarch64") { "ARCHS=arm64" } else { "ARCHS=x86_64" };
        let xcodebuild = self.xcode.join("usr/bin/xcodebuild").to_string_lossy().into_owned();
        let cwd = Path::new(container.as_ref()).parent().unwrap_or(Path::new("/")).to_path_buf();
        let args = [flag, &container, "-scheme", scheme, "-destination", destination, "-derivedDataPath", &derived_arg, arch];
        let started = std::time::SystemTime::now();
        self.tool(&xcodebuild, &[&args[..], &["COMPILER_INDEX_STORE_ENABLE=NO", "build"]].concat(), &cwd, "").await?;
        let mut built = products(&derived);
        if built.len() > 1 {
            // Another scheme's, from before. Asking Xcode costs seconds.
            let fresh: Vec<_> = built.iter().filter(|(_, at)| *at >= started).cloned().collect();
            if fresh.len() == 1 {
                built = fresh;
            }
        }
        match built.as_slice() {
            [] => Err(format!("{scheme} built, but made no app for the simulator.")),
            [(only, _)] => Ok(only.clone()),
            _ => self.ask_product(&xcodebuild, &args, &cwd).await,
        }
    }

    async fn ask_product(&self, xcodebuild: &str, args: &[&str], cwd: &Path) -> Result<PathBuf, String> {
        let out = tokio::process::Command::new(xcodebuild)
            .args(args)
            .args(["-showBuildSettings", "-json"])
            .current_dir(cwd)
            .env("DEVELOPER_DIR", &self.xcode)
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .output()
            .await
            .map_err(|e| e.to_string())?;
        let settings: Vec<Value> = serde_json::from_slice(&out.stdout).map_err(|e| format!("Could not read the build settings: {e}"))?;
        settings
            .iter()
            .map(|target| &target["buildSettings"])
            .find(|s| s["PRODUCT_TYPE"] == "com.apple.product-type.application")
            .and_then(|s| Some(Path::new(s["TARGET_BUILD_DIR"].as_str()?).join(s["WRAPPER_NAME"].as_str()?)))
            .ok_or_else(|| "Xcode did not say where it put the app.".into())
    }

    async fn install(&self, app: &Path) -> Result<String, String> {
        step(self.sim, "Installing");
        let bundle = plist(&app.join("Info.plist"), "CFBundleIdentifier").await.ok_or("The built app has no bundle identifier.")?;
        act::ready(self.owner).await?;
        simctl(&["install", &self.udid, &app.to_string_lossy()], SLOW).await?;
        Ok(bundle)
    }

    async fn launch(&self, bundle: &str, args: &[&str]) -> Result<(), String> {
        step(self.sim, "Opening");
        let (out, err) = (self.here.join("app.log"), self.here.join("app.err.log"));
        for file in [&out, &err] {
            let _ = tokio::fs::write(file, "").await;
        }
        let (out, err) = (format!("--stdout={}", out.display()), format!("--stderr={}", err.display()));
        let command = [&["launch", "--terminate-running-process", &out, &err, &self.udid, bundle], args].concat();
        simctl(&command, QUICK).await.map(drop)
    }

    /// Opens a link in the app that owns it. The first one from outside would
    /// stop at "Open in …?", so it is approved beforehand.
    async fn link(&self, bundle: &str, scheme: &str, url: &str) -> Result<(), String> {
        let from = format!("com.apple.CoreSimulator.CoreSimulatorBridge-->{scheme}");
        simctl(&["spawn", &self.udid, "defaults", "write", "com.apple.launchservices.schemeapproval", &from, bundle], QUICK).await?;
        simctl(&["openurl", &self.udid, url], QUICK).await.map(drop)
    }

    /// Installs a JavaScript app's packages where a fresh worktree has none.
    async fn packages(&self, dir: &Path) -> Result<(), String> {
        if crate::worktree_setup::is_running(&self.owner.session) {
            step(self.sim, "Waiting for the worktree setup");
            let _ = crate::worktree_setup::wait(&self.owner.session, Duration::from_secs(600)).await;
        }
        if up(dir).any(|d| d.join("node_modules/react-native/package.json").is_file()) {
            return Ok(());
        }
        step(self.sim, "Installing packages");
        const LOCKS: [(&str, &str, &[&str]); 5] = [
            ("pnpm-lock.yaml", "pnpm", &["install", "--frozen-lockfile"]),
            ("yarn.lock", "yarn", &["install"]),
            ("bun.lock", "bun", &["install", "--frozen-lockfile"]),
            ("bun.lockb", "bun", &["install", "--frozen-lockfile"]),
            ("package-lock.json", "npm", &["ci"]),
        ];
        let root = Path::new(&self.owner.cwd);
        let found = up(dir)
            .take_while(|d| self.owner.key.starts_with("atom:") || d.starts_with(root))
            .find_map(|d| LOCKS.iter().find(|(lock, ..)| d.join(lock).is_file()).map(|found| (d.to_path_buf(), found)));
        let (at, tool, args) = match found {
            Some((at, (_, tool, args))) => (at, *tool, *args),
            None => (dir.to_path_buf(), "npm", &["install"][..]),
        };
        self.tool(tool, args, &at, &format!("This app's packages are not installed, and {tool} was not found.")).await
    }

    /// The app's JavaScript server, the one already up where there is one.
    async fn metro(&self, dir: &Path, expo: bool) -> Result<u16, String> {
        {
            let mut now = self.sim.now();
            if let Some(metro) = now.metro.as_mut().filter(|m| m.dir == dir) {
                if metro.group.alive() {
                    return Ok(metro.port);
                }
            }
            now.metro = None;
        }
        step(self.sim, "Starting Metro");
        let port = std::net::TcpListener::bind(("127.0.0.1", 0)).and_then(|l| l.local_addr()).map_err(|e| e.to_string())?.port();
        let text = port.to_string();
        let args = match expo {
            true => ["--no-install", "expo", "start", "--port", &text],
            false => ["--no-install", "react-native", "start", "--port", &text],
        };
        let npx = find("npx").ok_or("Node.js was not found. Expo and React Native apps need it.")?;
        let log = self.here.join("metro.log");
        let _ = tokio::fs::write(&log, "").await;
        let mut group = spawn(&npx, &args, dir, &self.xcode).map_err(|e| e.to_string())?;
        follow(&mut group, open_log(&log).await?, |_| {});
        let status = format!("http://127.0.0.1:{port}/status");
        let started = std::time::Instant::now();
        loop {
            if !group.alive() {
                return Err(format!("Metro stopped:\n{}", tail(&log, 12).await));
            }
            let up = crate::http().get(&status).timeout(Duration::from_secs(2)).send().await;
            if up.is_ok_and(|r| r.status().is_success()) {
                break;
            }
            if started.elapsed() > Duration::from_secs(120) {
                return Err(format!("Metro did not start:\n{}", tail(&log, 12).await));
            }
            tokio::time::sleep(Duration::from_millis(400)).await;
        }
        self.sim.now().metro = Some(Metro { dir: dir.into(), port, group });
        Ok(port)
    }

    /// Installs the Expo Go made for this app's SDK, downloaded once per
    /// version from where Expo's own tools get it.
    async fn expo_go(&self, dir: &Path) -> Result<(), String> {
        let package = up(dir).map(|d| d.join("node_modules/expo/package.json")).find(|p| p.is_file()).ok_or("The expo package is not installed.")?;
        let package: Value = serde_json::from_slice(&std::fs::read(package).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        let sdk = package["version"].as_str().and_then(|v| v.split('.').next()).ok_or("Could not read this app's Expo version.")?;
        if sdk.is_empty() || !sdk.chars().all(|c| c.is_ascii_digit()) {
            return Err("Could not read this app's Expo version.".into());
        }
        let cache = crate::store::app_subdir("expo-go").await.map_err(|e| e.to_string())?;
        // What Expo last said, for a Mac that is offline.
        let last = cache.join(format!("sdk-{sdk}.json"));
        let (url, version) = match expo_release(sdk).await {
            Ok(release) => {
                let _ = std::fs::write(&last, serde_json::json!(release).to_string());
                release
            }
            Err(why) => std::fs::read(&last).ok().and_then(|last| serde_json::from_slice(&last).ok()).ok_or(why)?,
        };
        act::ready(self.owner).await?;
        if let Ok(installed) = simctl(&["get_app_container", &self.udid, EXPO_GO], QUICK).await {
            if plist(&Path::new(installed.trim()).join("Info.plist"), "CFBundleShortVersionString").await.as_deref() == Some(version.as_str()) {
                return Ok(());
            }
        }
        let app = cache.join(format!("{version}.app"));
        if !app.join("Info.plist").is_file() {
            step(self.sim, "Downloading Expo Go");
            let partial = cache.join(format!("{version}-{}", uuid::Uuid::new_v4().simple()));
            let unpacked = self.unpack(&url, &partial).await;
            let moved = unpacked.and_then(|()| {
                let _ = std::fs::remove_dir_all(&app);
                std::fs::rename(&partial, &app).map_err(|e| e.to_string())
            });
            let _ = std::fs::remove_dir_all(&partial);
            moved?;
        }
        step(self.sim, "Installing Expo Go");
        simctl(&["install", &self.udid, &app.to_string_lossy()], SLOW).await.map(drop)
    }

    /// Unpacks Expo Go's `.tar.gz`, which holds the bundle's own contents.
    async fn unpack(&self, url: &str, into: &Path) -> Result<(), String> {
        let bytes = async { crate::http().get(url).timeout(Duration::from_secs(600)).send().await?.error_for_status()?.bytes().await };
        let bytes = bytes.await.map_err(|e| format!("Could not download Expo Go: {e}"))?;
        std::fs::create_dir_all(into).map_err(|e| e.to_string())?;
        // Not `with_extension`, which reads the end of the version as one.
        let archive = PathBuf::from(format!("{}.tar.gz", into.display()));
        std::fs::write(&archive, &bytes).map_err(|e| e.to_string())?;
        let done = self.tool("/usr/bin/tar", &["-xzf", &archive.to_string_lossy(), "-C", &into.to_string_lossy()], into, "").await;
        let _ = std::fs::remove_file(&archive);
        done
    }

    /// Builds a JavaScript app's native side, unless what is installed was
    /// built from the same native files.
    async fn native(&self, dir: &Path, expo: bool) -> Result<String, String> {
        let ios = dir.join("ios");
        if !ios.is_dir() {
            if !expo {
                return Err("This app has no ios folder.".into());
            }
            step(self.sim, "Making the iOS project");
            self.tool("npx", &["--no-install", "expo", "prebuild", "--platform", "ios", "--no-install"], dir, "Node.js was not found.").await?;
        }
        if let Some(bundle) = self.built_native(dir) {
            act::ready(self.owner).await?;
            if simctl(&["get_app_container", &self.udid, &bundle], QUICK).await.is_ok() {
                return Ok(bundle);
            }
        }
        if ios.join("Podfile").is_file() {
            let lock = std::fs::read(ios.join("Podfile.lock")).ok();
            if lock.is_none() || lock != std::fs::read(ios.join("Pods/Manifest.lock")).ok() {
                step(self.sim, "Installing pods");
                self.tool("pod", &["install"], &ios, "This app needs CocoaPods. Install it with `brew install cocoapods`, then run again.").await?;
            }
        }
        let names: Vec<_> = std::fs::read_dir(&ios).map_err(|e| e.to_string())?.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        let mut found = Vec::new();
        xcode_apps(&ios, "", &names, &mut found);
        let Some(Kind::Xcode { container, scheme, .. }) = found.into_iter().next().map(|app| app.kind) else {
            return Err("The app's ios folder has no Xcode project.".into());
        };
        let built = self.build(&container, &scheme).await?;
        let bundle = self.install(&built).await?;
        // Taken again, since prebuild and pods wrote some of what it covers.
        let _ = std::fs::write(self.native_record(dir), format!("{}\n{bundle}", native_print(dir)));
        Ok(bundle)
    }

    fn native_record(&self, dir: &Path) -> PathBuf {
        self.here.join(format!("native-{}", short_hash(&dir.to_string_lossy())))
    }

    /// The bundle last built from the native files as they are now.
    fn built_native(&self, dir: &Path) -> Option<String> {
        let record = std::fs::read_to_string(self.native_record(dir)).ok()?;
        let (print, bundle) = record.split_once('\n')?;
        (print == native_print(dir)).then(|| bundle.to_string())
    }

    /// The URL scheme an app with Expo's dev client opens its server from.
    async fn dev_client(&self, bundle: &str) -> Option<String> {
        let app = simctl(&["get_app_container", &self.udid, bundle], QUICK).await.ok()?;
        let info = Path::new(app.trim()).join("Info.plist");
        let out = tokio::process::Command::new("/usr/bin/plutil").args(["-convert", "json", "-o", "-"]).arg(info).output().await.ok()?;
        let info: Value = serde_json::from_slice(&out.stdout).ok()?;
        info["CFBundleURLTypes"]
            .as_array()?
            .iter()
            .flat_map(|kind| kind["CFBundleURLSchemes"].as_array().into_iter().flatten())
            .filter_map(Value::as_str)
            .find(|scheme| scheme.starts_with("exp+"))
            .map(str::to_string)
    }
}

/// A folder and those above it.
fn up(dir: &Path) -> impl Iterator<Item = &Path> {
    dir.ancestors()
}

fn find(program: &str) -> Option<PathBuf> {
    std::env::split_paths(&crate::binpath::child_path(Vec::new())).map(|dir| dir.join(program)).find(|path| path.is_file())
}

fn is_error(line: &str) -> bool {
    (line.contains(": error: ") || line.starts_with("error: ") || line.starts_with("[!] ") || line.starts_with("npm error"))
        // Said about every failed build, beside the real one.
        && !line.contains("Command SwiftCompile failed")
}

fn short_hash(text: &str) -> String {
    Sha256::digest(text.as_bytes()).iter().take(6).map(|b| format!("{b:02x}")).collect()
}

/// The simulator apps in a build folder, with when each was last written.
fn products(derived: &Path) -> Vec<(PathBuf, std::time::SystemTime)> {
    let mut out = Vec::new();
    for dir in std::fs::read_dir(derived.join("Build/Products")).into_iter().flatten().flatten() {
        if !dir.file_name().to_string_lossy().ends_with("-iphonesimulator") {
            continue;
        }
        for path in std::fs::read_dir(dir.path()).into_iter().flatten().flatten().map(|e| e.path()) {
            if path.extension().is_some_and(|e| e == "app") {
                let at = std::fs::metadata(path.join("Info.plist")).and_then(|m| m.modified()).unwrap_or(std::time::UNIX_EPOCH);
                out.push((path, at));
            }
        }
    }
    out
}

/// A hash of what an app's native side is built from. JavaScript is not in it:
/// Metro serves that live.
fn native_print(dir: &Path) -> String {
    let mut files: Vec<PathBuf> = ["package.json", "app.json", "app.config.js", "app.config.ts"].iter().map(|n| dir.join(n)).collect();
    let mut dirs = vec![dir.join("ios")];
    while let Some(at) = dirs.pop() {
        for entry in std::fs::read_dir(at).into_iter().flatten().flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            match entry.file_type() {
                Ok(kind) if kind.is_dir() && !matches!(name.as_str(), "Pods" | "build" | "xcuserdata") => dirs.push(entry.path()),
                Ok(kind) if kind.is_file() && name != ".DS_Store" => files.push(entry.path()),
                _ => {}
            }
        }
    }
    files.sort();
    let mut hash = Sha256::new();
    for file in files {
        if let Ok(bytes) = std::fs::read(&file) {
            hash.update(file.to_string_lossy().as_bytes());
            hash.update((bytes.len() as u64).to_le_bytes());
            hash.update(&bytes);
        }
    }
    hash.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

async fn plist(path: &Path, key: &str) -> Option<String> {
    let out = tokio::process::Command::new("/usr/bin/plutil").args(["-extract", key, "raw", "-o", "-"]).arg(path).output().await.ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_string()).filter(|v| !v.is_empty())
}

async fn open_log(path: &Path) -> Result<tokio::fs::File, String> {
    tokio::fs::OpenOptions::new().create(true).append(true).open(path).await.map_err(|e| format!("{}: {e}", path.display()))
}

/// A log's last lines, reading no more than its last megabyte.
async fn tail(path: &Path, lines: usize) -> String {
    use tokio::io::{AsyncReadExt, AsyncSeekExt};
    let Ok(mut file) = tokio::fs::File::open(path).await else { return String::new() };
    let length = file.metadata().await.map(|m| m.len()).unwrap_or(0);
    let _ = file.seek(std::io::SeekFrom::Start(length.saturating_sub(1 << 20))).await;
    let mut bytes = Vec::new();
    let _ = file.read_to_end(&mut bytes).await;
    let text = String::from_utf8_lossy(&bytes);
    let all: Vec<_> = text.lines().collect();
    all[all.len().saturating_sub(lines)..].join("\n")
}

/// The last lines of the build, or of the app and its JavaScript server.
pub async fn log(key: &str, build: bool, lines: usize) -> Result<String, String> {
    let here = folder(key).await?;
    let names: &[&str] = if build { &["build.log"] } else { &["metro.log", "app.log", "app.err.log"] };
    let mut out = Vec::new();
    for name in names {
        let text = tail(&here.join(name), lines).await;
        if !text.trim().is_empty() {
            out.push(text);
        }
    }
    Ok(if out.is_empty() { "Nothing logged yet.".into() } else { out.join("\n") })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Scratch(PathBuf);

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn write(root: &Path, path: &str, text: &str) {
        let path = root.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    const PROJECT: &str = "/* Begin PBXNativeTarget section */\n\t\tA /* Shop */ = {\n\t\t\tname = Shop;\n\t\t\tproductType = \"com.apple.product-type.application\";\n\t\t};\n\t\tB = {\n\t\t\tname = \"Shop Widget\";\n\t\t\tproductType = \"com.apple.product-type.app-extension\";\n\t\t};\n/* End PBXNativeTarget section */\nIPHONEOS_DEPLOYMENT_TARGET = 17.0;";

    #[test]
    fn finds_every_kind_of_app_and_no_library() {
        let dir = Scratch(std::env::temp_dir().join(format!("carbon-sim-{}", uuid::Uuid::new_v4())));
        let root = dir.0.as_path();
        write(root, "ios/Shop.xcodeproj/project.pbxproj", PROJECT);
        write(root, "ios/Shop.xcworkspace/contents.xcworkspacedata", "<FileRef location = \"group:Shop.xcodeproj\">");
        write(root, "gen/project.yml", "name: Gen\ntargets:\n  Gen:\n    type: application\n    platform: iOS\n  Kit:\n    type: framework\n    platform: iOS\n");
        write(root, "mobile/package.json", r#"{"name":"m","dependencies":{"expo":"~57.0.0","react-native":"0.86.0"}}"#);
        write(root, "mobile/app.json", r#"{"expo":{"name":"Money"}}"#);
        write(root, "mobile/node_modules/x/ios/X.xcodeproj/project.pbxproj", PROJECT);
        write(root, "bare/package.json", r#"{"name":"bare","dependencies":{"react-native":"0.86.0"}}"#);
        write(root, "bare/ios/Bare.xcodeproj/project.pbxproj", PROJECT);
        write(root, "lib/package.json", r#"{"name":"lib","peerDependencies":{"react-native":"*"}}"#);
        write(root, "mac/Mac.xcodeproj/project.pbxproj", &PROJECT.replace("IPHONEOS", "MACOSX"));
        let found = scan(root);
        let ids: Vec<_> = found.iter().map(|a| a.id.as_str()).collect();
        assert_eq!(ids, ["bare/bare", "gen/Gen", "ios/Shop", "mobile/Money", "mobile/Money:build"]);
        assert!(matches!(&found[2].kind, Kind::Xcode { container, .. } if container.ends_with("ios/Shop.xcworkspace")));
        assert!(matches!(&found[1].kind, Kind::Xcode { generate: true, .. }));
        assert!(matches!(&found[3].kind, Kind::ExpoGo { .. }));
    }

    #[test]
    fn a_shared_scheme_replaces_the_targets_own() {
        let dir = Scratch(std::env::temp_dir().join(format!("carbon-sim-{}", uuid::Uuid::new_v4())));
        let root = dir.0.as_path();
        write(root, "Shop.xcodeproj/project.pbxproj", PROJECT);
        for (name, target) in [("Shop Staging", "Shop"), ("Widget", "Shop Widget")] {
            write(root, &format!("Shop.xcodeproj/xcshareddata/xcschemes/{name}.xcscheme"),
                &format!("<LaunchAction><BuildableProductRunnable><X BlueprintName = \"{target}\"/></BuildableProductRunnable></LaunchAction>"));
        }
        let ids: Vec<_> = scan(root).into_iter().map(|a| a.id).collect();
        assert_eq!(ids, ["Shop Staging"]);
    }

    #[test]
    fn a_build_error_is_the_compilers_own_line() {
        assert!(is_error("/x/App.swift:3:5: error: cannot find 'foo' in scope"));
        assert!(is_error("error: No profiles for 'com.x' were found"));
        assert!(!is_error("/x/App.swift:3:5: warning: unused"));
        assert!(!is_error("SwiftCompile normal arm64 /x/ErrorView.swift"));
    }

    #[test]
    fn script_changes_leave_the_native_side_alone() {
        let dir = Scratch(std::env::temp_dir().join(format!("carbon-sim-{}", uuid::Uuid::new_v4())));
        let root = dir.0.as_path();
        write(root, "package.json", "{}");
        write(root, "ios/App/AppDelegate.swift", "one");
        let first = native_print(root);
        write(root, "App.tsx", "changed");
        write(root, "ios/Pods/x", "changed");
        assert_eq!(native_print(root), first);
        write(root, "ios/App/AppDelegate.swift", "two");
        assert_ne!(native_print(root), first);
    }
}
