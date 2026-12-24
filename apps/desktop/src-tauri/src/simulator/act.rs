//! `carbon simulator`: what an agent does with its thread's simulator.

use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use carbon_proto::{SimulatorAction as Action, SimulatorRequest, Spot};
use serde_json::{json, Value};

use super::engine::Engine;
use super::simctl::{simctl, simctl_with, QUICK};
use super::{keys, run, Owner, Sim, SimulatorPhase, SimulatorRunPhase};

/// One control on screen, in points as the reader sees it.
#[derive(Debug, Clone, PartialEq)]
pub struct Seen {
    pub id: usize,
    pub role: String,
    pub label: String,
    pub value: String,
    pub frame: [f64; 4],
    disabled: bool,
}

type Answer = Result<(String, Value), String>;

/// Answers one `carbon simulator` command, as text and as data.
pub async fn answer(request: SimulatorRequest) -> Answer {
    let owner = super::owner(&request.session_id).await?;
    let sim = super::sim(&owner.key);
    sim.touch();
    let said = |text: &str| Ok((text.to_string(), json!({ "ok": true })));
    match request.action {
        Action::Status => {
            let state = super::state(owner.session.clone()).await?;
            Ok((status(&state), serde_json::to_value(&state).unwrap_or_default()))
        }
        Action::Open => {
            ready(&owner).await?;
            run::catch_up(&owner, &sim).await;
            let state = sim.state();
            Ok((status(&state), serde_json::to_value(&state).unwrap_or_default()))
        }
        Action::Close => {
            super::shut_down(&sim).await;
            said("The simulator is off. Its apps and data are kept.")
        }
        Action::Apps => {
            let apps = run::apps(&owner).await?;
            let text = match apps.is_empty() {
                true => "No iOS app found here. Carbon looks for an Xcode project or workspace, an XcodeGen project.yml, and Expo or React Native apps.".to_string(),
                false => apps.iter().map(|a| format!("{}{}  {}", a.id, if a.selected { " (runs by default)" } else { "" }, a.detail)).collect::<Vec<_>>().join("\n"),
            };
            Ok((text, json!({ "apps": apps })))
        }
        Action::Run { app } => {
            run::begin(&owner, &sim, app, false).await?;
            let run = run::finish(&sim).await?;
            on_screen(&sim).await;
            Ok((format!("{} is running on the simulator.", run.app.as_deref().unwrap_or("The app")), json!({ "run": run })))
        }
        Action::Logs { build, lines } => {
            let text = run::log(&owner.key, build, lines.unwrap_or(100)).await?;
            Ok((text.clone(), json!({ "log": text })))
        }
        Action::Screenshot { path } => {
            let (_, engine) = ready(&owner).await?;
            let (png, per_point) = picture(&sim, &engine).await?;
            let path = match path {
                Some(path) => crate::headless::automation::screenshot_path(&owner.session, &path).await?,
                None => {
                    let dir = super::folder(&owner.key).await?.join("shots");
                    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
                    dir.join(format!("{}.png", chrono::Utc::now().timestamp_millis()))
                }
            };
            crate::headless::automation::write_nofollow(&path, &png).map_err(|e| format!("could not write {}: {e}", path.display()))?;
            let shown = path.display().to_string();
            Ok((format!("{shown}\n{per_point} pixels per point"), json!({ "path": shown, "pixelsPerPoint": per_point })))
        }
        Action::Snapshot { all } => {
            let (_, engine) = ready(&owner).await?;
            let shot = look(&sim, &engine, all).await?;
            Ok((shot.text(), shot.json()))
        }
        Action::Wait { text, ms } => {
            let (_, engine) = ready(&owner).await?;
            let limit = Duration::from_millis(ms.unwrap_or(15_000).min(120_000));
            let started = std::time::Instant::now();
            loop {
                if let Ok(shot) = look(&sim, &engine, true).await {
                    if let Some(found) = by_text(&shot.seen, &text) {
                        return Ok((format!("{} is on screen", line(found)), json!({ "found": true })));
                    }
                }
                if started.elapsed() >= limit {
                    return Err(format!("\"{text}\" did not appear within {}s.", limit.as_secs()));
                }
                tokio::time::sleep(Duration::from_millis(400)).await;
            }
        }
        Action::Tap { at, hold_ms, double } => {
            let (_, engine) = ready(&owner).await?;
            let (point, name) = find(&sim, &engine, &at).await?;
            let hold = hold_ms.map_or(0.05, |ms| ms as f64 / 1000.0);
            for _ in 0..if double { 2 } else { 1 } {
                engine.ask(json!({ "op": "drag", "x": point.0, "y": point.1, "hold": hold })).await?;
            }
            settle().await;
            said(&format!("{} {name}", if double { "Double-tapped" } else { "Tapped" }))
        }
        Action::Type { text, at } => {
            let (_, engine) = ready(&owner).await?;
            if let Some(at) = at {
                let (point, _) = find(&sim, &engine, &at).await?;
                engine.ask(json!({ "op": "drag", "x": point.0, "y": point.1, "hold": 0.05 })).await?;
                // The field takes keys once its keyboard is up.
                tokio::time::sleep(Duration::from_millis(700)).await;
            }
            type_text(&sim, &engine, &text).await?;
            settle().await;
            said("Typed.")
        }
        Action::Press { key } => {
            let (_, engine) = ready(&owner).await?;
            press(&engine, &key).await?;
            settle().await;
            said(&format!("Pressed {key}."))
        }
        Action::Swipe { direction, at } => {
            let (_, engine) = ready(&owner).await?;
            let (from, _) = match at {
                Some(at) => spot(&sim, &engine, &at).await?,
                None => ((0.5, 0.5), String::new()),
            };
            // As the reader sees the screen, whichever way the device is held.
            let reach = 0.3;
            let by = match direction.as_str() {
                "up" => (0.0, -reach),
                "down" => (0.0, reach),
                "left" => (-reach, 0.0),
                "right" => (reach, 0.0),
                other => return Err(format!("swipe goes up, down, left or right, not {other}")),
            };
            let end = ((from.0 + by.0).clamp(0.02, 0.98), (from.1 + by.1).clamp(0.02, 0.98));
            drag(&sim, &engine, from, end).await?;
            said(&format!("Swiped {direction}."))
        }
        Action::Drag { from, to } => {
            let (_, engine) = ready(&owner).await?;
            let (from, _) = spot(&sim, &engine, &from).await?;
            let (to, _) = spot(&sim, &engine, &to).await?;
            drag(&sim, &engine, from, to).await?;
            said("Dragged.")
        }
        Action::Rotate { to } => {
            let (_, engine) = ready(&owner).await?;
            let orientation = match to.as_str() {
                "portrait" => 1,
                "upside-down" => 2,
                "landscape-left" | "landscape" => 3,
                "landscape-right" => 4,
                other => return Err(format!("rotate goes to portrait, landscape-left, landscape-right or upside-down, not {other}")),
            };
            engine.ask(json!({ "op": "rotate", "orientation": orientation })).await?;
            sim.now().orientation = orientation;
            sim.announce();
            settle().await;
            said(&format!("Rotated to {to}."))
        }
        Action::Launch { bundle } => {
            let udid = ready(&owner).await?.0;
            simctl(&["launch", "--terminate-running-process", &udid, &bundle], QUICK).await?;
            on_screen(&sim).await;
            said(&format!("Opened {bundle}."))
        }
        Action::Url { url } => {
            let udid = ready(&owner).await?.0;
            simctl(&["openurl", &udid, &url], QUICK).await?;
            settle().await;
            said(&format!("Opened {url}."))
        }
    }
}

/// The owner's simulator, up and past its boot.
pub(super) async fn ready(owner: &Owner) -> Result<(String, Arc<Engine>), String> {
    let (sim, engine) = super::open(owner).await?;
    let mut phase = sim.phase.subscribe();
    let up = phase.wait_for(|p| !matches!(p, SimulatorPhase::Booting | SimulatorPhase::Creating));
    let phase = *tokio::time::timeout(Duration::from_secs(240), up)
        .await
        .map_err(|_| "The simulator is still starting.")?
        .map_err(|e| e.to_string())?;
    if phase != SimulatorPhase::On {
        return Err(sim.now().error.clone().unwrap_or_else(|| "The simulator stopped while it was starting.".into()));
    }
    let udid = sim.now().device.as_ref().map(|d| d.udid.clone()).ok_or("The simulator is off.")?;
    Ok((udid, engine))
}

/// Waits for an app just opened to take the home screen's place.
async fn on_screen(sim: &Sim) {
    let Some(engine) = sim.engine() else { return };
    for _ in 0..15 {
        settle().await;
        if tree(&engine).await.is_ok_and(|tree| tree["app"].as_str().is_some_and(|app| app != "com.apple.springboard")) {
            return;
        }
    }
}

/// Lets an animation the last step began get past its start, so the next
/// snapshot does not read the screen it is leaving.
async fn settle() {
    tokio::time::sleep(Duration::from_millis(500)).await;
}

fn status(state: &super::SimulatorState) -> String {
    if let Some(why) = &state.unsupported {
        return why.clone();
    }
    let device = state.device.as_ref().map_or("No simulator yet".to_string(), |d| format!("{}, {}", d.model, d.system));
    let phase = match state.phase {
        SimulatorPhase::Off => "off",
        SimulatorPhase::Creating => "being made",
        SimulatorPhase::Booting => "starting",
        SimulatorPhase::On => "on",
        SimulatorPhase::Failed => "failed",
    };
    let mut out = format!("{device}: {phase}");
    if let Some(error) = &state.error {
        out += &format!("\n{error}");
    }
    let app = state.run.app.as_deref().unwrap_or("The app");
    match state.run.phase {
        SimulatorRunPhase::Idle => {}
        SimulatorRunPhase::Working => out += &format!("\n{app}: {}", state.run.step.as_deref().unwrap_or("working")),
        SimulatorRunPhase::Running => out += &format!("\n{app} is running"),
        SimulatorRunPhase::Failed => out += &format!("\n{app} did not run:\n{}", state.run.error.as_deref().unwrap_or("")),
    }
    out
}

struct Shot {
    app: String,
    size: (f64, f64),
    seen: Vec<Seen>,
    truncated: bool,
}

impl Shot {
    fn text(&self) -> String {
        let mut out = format!("{}  {}×{}", self.app, self.size.0.round(), self.size.1.round());
        for seen in &self.seen {
            out += &format!("\n{}", line(seen));
        }
        if self.seen.is_empty() {
            out += "\nNothing here is labelled. Take a screenshot and tap by point.";
        }
        if self.truncated {
            out += "\n(only the first 500 elements)";
        }
        out
    }

    fn json(&self) -> Value {
        let elements: Vec<_> = self
            .seen
            .iter()
            .map(|s| json!({ "ref": format!("@e{}", s.id), "role": s.role, "label": s.label, "value": s.value, "frame": s.frame, "disabled": s.disabled }))
            .collect();
        json!({ "app": self.app, "size": [self.size.0, self.size.1], "elements": elements })
    }
}

fn line(seen: &Seen) -> String {
    let [x, y, w, h] = seen.frame.map(|n| n.round() as i64);
    let mut out = format!("@e{} {}", seen.id, seen.role);
    if !seen.label.is_empty() {
        out += &format!(" \"{}\"", seen.label);
    }
    if !seen.value.is_empty() {
        out += &format!(" = \"{}\"", seen.value);
    }
    if seen.disabled {
        out += " (disabled)";
    }
    out + &format!("  [{x},{y} {w}×{h}]")
}

/// What the frontmost app shows. One still coming up answers with no screen.
async fn tree(engine: &Engine) -> Result<Value, String> {
    let read = engine.ask(json!({ "op": "tree" })).await?;
    match read["size"][0].as_f64() {
        Some(width) if width > 0.0 => Ok(read),
        _ => Err("The simulator is not showing an app yet.".into()),
    }
}

/// Restarts the process in the device that answers for its screen. Asked too
/// soon after a boot, it hangs and stays hung, for a new engine as well.
async fn unstick(sim: &Sim) {
    let Some(udid) = sim.now().device.as_ref().map(|d| d.udid.clone()) else { return };
    let _ = simctl(&["spawn", &udid, "launchctl", "stop", "com.apple.CoreSimulator.bridge"], Duration::from_secs(10)).await;
}

/// Reads the screen and keeps what it names, so `@e12` means this one.
async fn look(sim: &Sim, engine: &Engine, all: bool) -> Result<Shot, String> {
    let started = std::time::Instant::now();
    let mut healed = false;
    let mut read = tree(engine).await;
    // Neither an app that has only just opened nor a home screen on its first
    // boot has any accessibility yet.
    while read.is_err() && started.elapsed() < Duration::from_secs(40) {
        if !healed && started.elapsed() > Duration::from_secs(8) {
            healed = true;
            unstick(sim).await;
        }
        tokio::time::sleep(Duration::from_millis(700)).await;
        read = tree(engine).await;
    }
    let read = read?;
    let size = (read["size"][0].as_f64().unwrap_or(0.0), read["size"][1].as_f64().unwrap_or(0.0));
    let mut seen = Vec::new();
    flatten(&read["root"], size, all, true, &mut seen);
    for (at, one) in seen.iter_mut().enumerate() {
        one.id = at + 1;
    }
    sim.now().seen = seen.clone();
    Ok(Shot {
        app: read["app"].as_str().unwrap_or("Unknown app").to_string(),
        size,
        seen,
        truncated: read["truncated"].as_bool().unwrap_or(false),
    })
}

/// The controls and words on screen, in reading order as the app lists them.
/// Groups with nothing to say are left out, and so is what is scrolled away.
fn flatten(node: &Value, size: (f64, f64), all: bool, root: bool, out: &mut Vec<Seen>) {
    let text = |key: &str| node[key].as_str().unwrap_or_default().trim().replace('\n', " ");
    let frame = [0, 1, 2, 3].map(|at| node["frame"][at].as_f64().unwrap_or(0.0));
    let [x, y, w, h] = frame;
    let (role, label, value) = (text("role"), text("label"), text("value"));
    let visible = w > 0.0 && h > 0.0 && x < size.0 && y < size.1 && x + w > 0.0 && y + h > 0.0;
    let says = !label.is_empty() || !value.is_empty();
    let control = !matches!(role.as_str(), "" | "Group" | "GenericElement" | "Window" | "ScrollArea" | "Application" | "Unknown");
    if !root && visible && (all || says || control) {
        let kind = text("kind");
        let role = if role == "GenericElement" || role.is_empty() { kind } else { role };
        out.push(Seen { id: 0, role: words(&role), label, value, frame, disabled: node["disabled"].as_bool().unwrap_or(false) });
    }
    for child in node["children"].as_array().into_iter().flatten() {
        flatten(child, size, all, false, out);
    }
}

/// `StaticText` as "static text".
fn words(role: &str) -> String {
    let mut out = String::new();
    for c in role.chars() {
        if c.is_uppercase() && !out.is_empty() && !out.ends_with(' ') {
            out.push(' ');
        }
        out.extend(c.to_lowercase());
    }
    if out.is_empty() { "element".into() } else { out }
}

/// The element a piece of text names: the whole label first, then part of one.
fn by_text<'a>(seen: &'a [Seen], text: &str) -> Option<&'a Seen> {
    let want = text.trim().to_lowercase();
    let says = |s: &Seen| [s.label.to_lowercase(), s.value.to_lowercase()];
    seen.iter()
        .find(|s| says(s).iter().any(|t| *t == want))
        .or_else(|| seen.iter().find(|s| says(s).iter().any(|t| t.contains(&want))))
}

/// A spot as 0–1 across the screen as the reader sees it.
async fn spot(sim: &Sim, engine: &Engine, at: &Spot) -> Result<((f64, f64), String), String> {
    let shot;
    let (frame, name) = match at {
        Spot::Point { x, y } => ([*x, *y, 0.0, 0.0], format!("{x},{y}")),
        Spot::Ref { id } => {
            let number: usize = id.trim_start_matches(['@', 'e']).parse().map_err(|_| format!("{id} is not a ref from a snapshot"))?;
            let seen = sim.now().seen.iter().find(|s| s.id == number).cloned();
            let seen = seen.ok_or(format!("{id} is not in the last snapshot. Take a new one."))?;
            (seen.frame, line(&seen))
        }
        Spot::Text { text } => {
            shot = look(sim, engine, false).await?;
            let seen = by_text(&shot.seen, text).ok_or(format!("Nothing on screen says \"{text}\"."))?;
            (seen.frame, line(seen))
        }
    };
    let size = screen_points(engine).await?;
    let [x, y, w, h] = frame;
    // The part on screen, so a row half under a bar is tapped where it shows.
    let middle = |from: f64, length: f64, limit: f64| ((from.max(0.0) + (from + length).min(limit)) / 2.0 / limit).clamp(0.0, 1.0);
    Ok(((middle(x, w, size.0), middle(y, h, size.1)), name))
}

/// A spot as 0–1 across the panel itself, which is how touches are sent.
async fn find(sim: &Sim, engine: &Engine, at: &Spot) -> Result<((f64, f64), String), String> {
    let (point, name) = spot(sim, engine, at).await?;
    Ok((to_panel(point, held(sim, engine).await?), name))
}

async fn screen_points(engine: &Engine) -> Result<(f64, f64), String> {
    let at = engine.ask(json!({ "op": "at", "x": 0.5, "y": 0.5 })).await?;
    match (at["size"][0].as_f64(), at["size"][1].as_f64()) {
        (Some(w), Some(h)) if w > 0.0 && h > 0.0 => Ok((w, h)),
        _ => Err("The simulator did not say how big its screen is.".into()),
    }
}

/// The screen as the reader sees it, and how many pixels a point takes: whole,
/// so a spot read off the picture is easy to turn into one to tap.
async fn picture(sim: &Sim, engine: &Engine) -> Result<(Vec<u8>, u32), String> {
    // A home screen still coming up has no size to give.
    let (size, held) = match screen_points(engine).await {
        Ok(size) => (size, held(sim, engine).await?),
        Err(_) => ((402.0, 874.0), sim.now().orientation),
    };
    let long = size.0.max(size.1);
    let per_point = if long > 1000.0 { 1 } else { 2 };
    Ok((engine.picture(long as u32 * per_point, held).await?, per_point))
}

/// A still of the screen with everything on it, for Ask.
pub async fn still(sim: &Sim, engine: &Engine) -> Result<super::SimulatorStill, String> {
    let shot = look(sim, engine, true).await?;
    let (png, _) = picture(sim, engine).await?;
    Ok(super::SimulatorStill {
        app: shot.app,
        width: shot.size.0,
        height: shot.size.1,
        elements: shot
            .seen
            .into_iter()
            .map(|s| super::SimulatorElement { role: s.role, label: s.label, value: s.value, frame: s.frame })
            .collect(),
        picture: base64::engine::general_purpose::STANDARD.encode(png),
    })
}

/// How the app is drawn. An app that only does landscape turns its screen
/// while the device is still upright.
async fn held(sim: &Sim, engine: &Engine) -> Result<u32, String> {
    let orientation = sim.now().orientation;
    let (w, h) = screen_points(engine).await?;
    Ok(match (w > h, orientation) {
        (true, 1 | 2) => 3,
        (false, 3 | 4) => 1,
        _ => orientation,
    })
}

/// From the screen as seen to the panel, which never turns.
fn to_panel((x, y): (f64, f64), orientation: u32) -> (f64, f64) {
    match orientation {
        2 => (1.0 - x, 1.0 - y),
        3 => (1.0 - y, x),
        4 => (y, 1.0 - x),
        _ => (x, y),
    }
}

async fn drag(sim: &Sim, engine: &Engine, from: (f64, f64), to: (f64, f64)) -> Result<(), String> {
    let held = held(sim, engine).await?;
    let (from, to) = (to_panel(from, held), to_panel(to, held));
    engine
        .ask(json!({ "op": "drag", "x": from.0, "y": from.1, "toX": to.0, "toY": to.1, "duration": 0.35 }))
        .await?;
    settle().await;
    Ok(())
}

/// Past this many characters text is pasted: each key takes about 12ms, and a
/// request to the engine is given 30 seconds.
const MOST_KEYS: usize = 400;

/// Types on the simulator's keyboard, or pastes where the text is long or has
/// a character that keyboard has no key for.
pub async fn type_text(sim: &Sim, engine: &Engine, text: &str) -> Result<(), String> {
    if text.is_empty() {
        return Ok(());
    }
    let udid = sim.now().device.as_ref().map(|d| d.udid.clone()).ok_or("The simulator is off.")?;
    if let Some(strokes) = keys::strokes(text).filter(|strokes| strokes.len() <= MOST_KEYS) {
        if us_keyboard(&udid).await {
            return engine.ask(json!({ "op": "type", "strokes": strokes })).await.map(drop);
        }
    }
    simctl_with(&["pbcopy", &udid], Some(text), QUICK).await?;
    // ⌘V, as `[V, left command]`.
    engine.ask(json!({ "op": "type", "strokes": [[0x19, 0xE3]] })).await.map(drop)
}

/// Whether the simulator reads keys as a US keyboard would. A device set to
/// French reads the A key as Q. Asked once each.
async fn us_keyboard(udid: &str) -> bool {
    static ASKED: std::sync::Mutex<Vec<(String, bool)>> = std::sync::Mutex::new(Vec::new());
    if let Some((_, us)) = ASKED.lock().unwrap().iter().find(|(id, _)| id == udid) {
        return *us;
    }
    let set = simctl(&["spawn", udid, "defaults", "read", "-g", "AppleKeyboards"], QUICK).await;
    // Unset, a device has the keyboard of its language.
    let set = match set {
        Ok(set) => set,
        Err(_) => simctl(&["spawn", udid, "defaults", "read", "-g", "AppleLanguages"], QUICK).await.unwrap_or_default(),
    };
    let us = first_word(&set).is_none_or(|word| word.starts_with("en"));
    ASKED.lock().unwrap().push((udid.to_string(), us));
    us
}

fn first_word(list: &str) -> Option<String> {
    list.lines().map(|l| l.trim().trim_matches(|c| matches!(c, '"' | ',' | '(' | ')')).to_string()).find(|l| !l.is_empty())
}

/// A key by name, a single character, or one of the device's buttons.
pub async fn press(engine: &Engine, key: &str) -> Result<(), String> {
    const BUTTONS: [&str; 7] = ["home", "lock", "siri", "app-switcher", "volume-up", "volume-down", "keyboard"];
    if BUTTONS.contains(&key) {
        return engine.ask(json!({ "op": "button", "name": key })).await.map(drop);
    }
    let strokes = match keys::named(key) {
        Some(usage) => vec![vec![usage]],
        None if key.chars().count() == 1 => keys::strokes(key).ok_or(format!("There is no {key} key."))?,
        None => return Err(format!("Unknown key {key}. Keys: enter, backspace, tab, escape, space, arrows. Buttons: {}.", BUTTONS.join(", "))),
    };
    engine.ask(json!({ "op": "type", "strokes": strokes })).await.map(drop)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seen(id: usize, label: &str) -> Seen {
        Seen { id, role: "button".into(), label: label.into(), value: String::new(), frame: [0.0; 4], disabled: false }
    }

    #[test]
    fn a_snapshot_names_controls_and_words_and_skips_the_rest() {
        let tree = json!({ "role": "Application", "label": "App", "frame": [0, 0, 400, 800], "children": [
            { "role": "Group", "frame": [0, 0, 400, 800], "children": [
                { "role": "Button", "label": "Save", "frame": [10, 20, 100, 44] },
                { "role": "StaticText", "label": "Hello\nthere", "frame": [10, 80, 100, 20] },
                { "role": "Button", "label": "Below", "frame": [10, 900, 100, 44] },
                { "role": "TextField", "value": "Search", "frame": [10, 200, 100, 44], "disabled": true }
            ] }
        ] });
        let mut out = Vec::new();
        flatten(&tree, (400.0, 800.0), false, true, &mut out);
        let lines: Vec<_> = out.iter().map(line).collect();
        assert_eq!(lines, [
            "@e0 button \"Save\"  [10,20 100×44]",
            "@e0 static text \"Hello there\"  [10,80 100×20]",
            "@e0 text field = \"Search\" (disabled)  [10,200 100×44]",
        ]);
    }

    #[test]
    fn text_matches_a_whole_label_before_part_of_one() {
        let all = [seen(1, "Save as draft"), seen(2, "Save")];
        assert_eq!(by_text(&all, "save").unwrap().id, 2);
        assert_eq!(by_text(&all, "draft").unwrap().id, 1);
        assert!(by_text(&all, "Delete").is_none());
    }

    #[test]
    fn a_turned_screen_is_touched_where_the_panel_has_it() {
        // The top left as seen: with the top to the right, that is the panel's
        // bottom left; with the top to the left, its top right.
        assert_eq!(to_panel((0.0, 0.0), 4), (0.0, 1.0));
        assert_eq!(to_panel((0.0, 0.0), 3), (1.0, 0.0));
        assert_eq!(to_panel((0.25, 0.75), 1), (0.25, 0.75));
    }

    #[test]
    fn a_devices_first_keyboard_is_the_one_it_types_with() {
        assert_eq!(first_word("(\n    \"fr_FR@sw=AZERTY\",\n    \"en_US\"\n)\n").as_deref(), Some("fr_FR@sw=AZERTY"));
        assert_eq!(first_word(""), None);
    }
}
