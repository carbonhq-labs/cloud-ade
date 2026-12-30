//! PostHog reporting shares one preference across the app and background server.
//! Read it at delivery time. Only basic activity is eligible for Minimal.
//! A browser can further restrict events raised by its own calls.

use std::collections::BTreeMap;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Map, Value};
use ts_rs::TS;

use crate::settings::{self, AnalyticsLevel};
use crate::store::SessionIndexItem;

/// Set at build time by the release workflow. `option_env!` resolves at compile
/// time, so `build.rs` has to declare the rerun — otherwise a key exported
/// after the first build stays baked in as absent.
const API_KEY: Option<&str> = option_env!("POSTHOG_KEY");

/// Set at build time only if the project moves off US cloud. Wrong host means a
/// key that authenticates nowhere and events that vanish with a 401, so it is
/// worth a knob rather than a constant somebody has to remember to edit.
const HOST_OVERRIDE: Option<&str> = option_env!("POSTHOG_HOST");

const DEFAULT_HOST: &str = "https://us.i.posthog.com";

/// Where events go.
///
/// The empty string is treated as unset, and that is not defensive: the release
/// workflow passes this through from a repository *variable*, which expands to
/// `""` when undefined rather than being absent — so a `Some("")` here is the
/// ordinary case for every build that has not set one, and taking it literally
/// would post every event at a URL with no host in it.
fn host() -> &'static str {
    host_of(HOST_OVERRIDE)
}

fn host_of(over: Option<&'static str>) -> &'static str {
    over.filter(|host| !host.is_empty()).unwrap_or(DEFAULT_HOST)
}

/// The compiled-in key, where one is; empty reads as absent.
fn api_key() -> Option<&'static str> {
    API_KEY.filter(|key| !key.is_empty())
}

/// Short. Nothing waits on this, and a request still in flight when the app
/// quits is a dropped event either way — so the only thing a long timeout buys
/// is a task outliving the thing it was reporting about.
const TIMEOUT: Duration = Duration::from_secs(10);

fn env_opt_out() -> bool {
    std::env::var_os("CARBON_NO_ANALYTICS").is_some()
}

#[derive(Serialize)]
pub struct AnalyticsPreference {
    level: AnalyticsLevel,
    locked: bool,
}

/// The environment takes precedence without changing the saved preference.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn analytics_preference() -> Result<AnalyticsPreference, crate::Fail> {
    if env_opt_out() {
        return Ok(AnalyticsPreference { level: AnalyticsLevel::Off, locked: true });
    }
    let level = settings::analytics_settings().await?.reporting_level();
    Ok(AnalyticsPreference { level, locked: false })
}

/// The background server reads this same file, even when the app is closed.
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn set_analytics_level(level: AnalyticsLevel) -> Result<(), crate::Fail> {
    if env_opt_out() {
        return Err(anyhow::anyhow!("CARBON_NO_ANALYTICS is set").into());
    }
    settings::update(|settings| settings.set_reporting_level(level)).await?;
    Ok(())
}

tokio::task_local! {
    pub static CLIENT_LEVEL: AnalyticsLevel;
}

/// Capture the caller's limit before spawning, since task locals do not propagate.
fn client_level() -> AnalyticsLevel {
    CLIENT_LEVEL.try_with(|level| *level).unwrap_or_default()
}

fn event_limit(event: &str) -> AnalyticsLevel {
    match event {
        "app_started" | "active_day" | "session_started" => AnalyticsLevel::Minimal,
        _ => AnalyticsLevel::Full,
    }
}

/// What the webview needs to speak to PostHog for itself.
///
/// Handed over whole rather than looked up on the other side: the answer to
/// "may I", "as whom" and "where to" is one value, and its absence is the
/// refusal.
#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "camelCase")]
pub struct SurveyIdentity {
    pub key: String,
    pub host: String,
    /// The install id, so the SDK and this module are one person in PostHog
    /// rather than two. Bootstrapped on the other side, never `identify`d into
    /// existence — a person is already what the POSTs create.
    pub distinct_id: String,
    /// [`base_properties`], to be `$set` as **person** properties on the other
    /// side. Event properties are what this module sends and what surveys
    /// cannot target on, so without this the SDK arrives and the reason for
    /// wanting it — targeting a survey at a version or an OS — still does not
    /// work.
    #[ts(type = "Record<string, string | number | boolean>")]
    pub person_properties: Map<String, Value>,
}

/// Only Full may start the survey SDK or share survey targeting properties.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn analytics_identity() -> Option<SurveyIdentity> {
    let key = api_key()?;
    if env_opt_out() || client_level() != AnalyticsLevel::Full {
        return None;
    }
    let (_, distinct_id) = settings::analytics_identity(AnalyticsLevel::Full).await?;

    let mut person_properties = base_properties().clone();

    // How many sessions this install has ever held, so a survey can be aimed at
    // somebody who has used Carbon enough to have an opinion of it. PostHog has
    // no other way to know — nothing it receives counts sessions, and the index
    // is the only place the answer lives.
    //
    // Added here rather than folded into `base_properties`, which is a
    // `OnceLock` answering once for the life of the process where this moves
    // every time a session is made. A failed read leaves the property absent,
    // which a survey targeting a minimum reads as **not** matching — the safe
    // direction, since the cure is opening the app again.
    if let Ok(sessions) = crate::store::read_index().await {
        person_properties.insert("session_count".into(), sessions.len().into());
    }

    Some(SurveyIdentity {
        key: key.to_string(),
        host: host().to_string(),
        distinct_id,
        person_properties,
    })
}

/// Enqueues one event subject to the current reporting level.
///
/// Deliberately **not** `async` and takes no `AppHandle`: an event is
/// fire-and-forget, and a call that had to be awaited would put a file read and
/// an HTTPS request in front of whatever the reader just did. That is also what
/// lets the sites that report features call this — several are synchronous
/// commands with no handle in reach.
///
/// The opt-out is read inside the spawned half, on every call, so a new call
/// site cannot forget to ask.
///
/// `event` is `&'static str` because every one is a literal, and taking it by
/// value is what keeps the spawned future `'static` without an allocation.
pub fn track(event: &'static str, properties: Value) {
    crate::spawn(send(event, None, properties, client_level()));
}

/// Reports `event` at most once per local day per `key`, for the life of this
/// process.
///
/// **Deliberately not persisted, and that is the whole design.** PostHog counts
/// distinct people per day, so an install reporting the same event three times
/// in one day still reads as one active user — a restart re-reporting costs one
/// event and moves no number, where remembering the date across runs would cost
/// a file, a lock and a corruption path on the launch path to prevent nothing.
///
/// **The day is claimed only once an event can actually go**, inside [`send`]
/// and after the install id is in hand — never here, where the spawn happens.
/// Claimed up front, a run whose id write failed would claim the day, send
/// nothing, and silence itself until midnight.
///
/// Known wrinkle, not worth solving: "day" is the machine's local date, which
/// disagrees with PostHog's project timezone at the edges for anyone outside
/// it.
pub fn track_daily(event: &'static str, key: String, properties: Value) {
    crate::spawn(send(event, Some(key), properties, client_level()));
}

/// Whether `key` still owes a report for `day`, marking it reported if so.
///
/// Split out so the throttle can be tested without a clock or a request, and so
/// the lock is visibly released before anything is sent. Atomic under that
/// lock, which is what stops two events landing together from both claiming.
fn claim_day(key: String, day: String) -> bool {
    static REPORTED: Mutex<BTreeMap<String, String>> = Mutex::new(BTreeMap::new());

    // Recovered rather than unwrapped: a poisoned lock is not a reason to take
    // the app down over an event nobody is waiting on.
    let mut reported = REPORTED.lock().unwrap_or_else(|e| e.into_inner());
    if reported.get(&key).is_some_and(|last| *last == day) {
        return false;
    }
    reported.insert(key, day);

    true
}

/// Reports that this install was used today, at most once a day per run.
///
/// Neither event beside it answers activity. `app_started` measures installs
/// and version adoption, since this app is left open for days at a time, and
/// `session_started` fires only for a session being *created* — so somebody
/// working all day in one resumed session was invisible, and the most engaged
/// readers read as churned.
///
/// Three call sites, each covering a hole the others leave. **Launch** is the
/// only one guaranteed to fire: `focus.ts` seeds itself from
/// `document.hasFocus()` and reports changes alone, so a window that comes up
/// already frontmost never reports *gaining* focus and somebody who opens Carbon,
/// works and quits without switching apps would go uncounted. **Focus gained**
/// catches coming back to check on a session an agent is running, which reaches
/// no prompt at all and is real use of an app about parallel agents. **The
/// `send_msg` command** covers a reader who leaves the app open and frontmost
/// across a date boundary — the *command*, not `SessionManager::send_msg` one
/// call down, since the orchestration socket reaches that directly to relay a
/// `carbon send` and to start a session `carbon new` asked for. A Tauri command is
/// reachable from the webview alone, so it needs no gate to mean a person.
///
/// The throttle is what makes a third site free rather than a third event: all
/// three share one key, so whichever gets there first claims the day and the
/// other two are no-ops. It is also why none of them asks what the others did
/// — "report this only if nothing reported today" is exactly what the claim
/// already is.
///
/// A command too, for the focus half: the signal comes from `src/lib/focus.ts`,
/// which is where the rule for reading it lives — the DOM's `focus` fires for a
/// native menu or devtools closing too, which is not the reader arriving.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn track_active_day() {
    track_daily("active_day", "active_day".into(), json!({}));
}

/// Reports a feature being reached for.
///
/// One event carrying the feature as a property, never an event per feature:
/// PostHog breaks a single insight down by property, where a name each is a
/// chart each to keep in step — and a feature added later then shows up in the
/// existing breakdown rather than needing a dashboard change to be visible at
/// all.
///
/// Reported on the feature *working*, not on the control being pressed. A click
/// that errored says nothing about adoption.
pub fn feature_used(feature: &'static str) {
    track("feature_used", json!({ "feature": feature }));
}

/// The events the frontend may report through [`track_event`]. Closed, so the
/// webview can never mint an event name.
#[derive(Debug, Clone, Copy, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AppEvent {
    FeatureUsed,
    MessageSent,
    ViewOpened,
    ShortcutUsed,
    SettingChanged,
}

impl AppEvent {
    fn name(self) -> &'static str {
        match self {
            Self::FeatureUsed => "feature_used",
            Self::MessageSent => "message_sent",
            Self::ViewOpened => "view_opened",
            Self::ShortcutUsed => "shortcut_used",
            Self::SettingChanged => "setting_changed",
        }
    }
}

/// Frontend reports pass through the same filter as native events.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn track_event(event: AppEvent, properties: Option<Map<String, Value>>) {
    track(event.name(), Value::Object(properties.unwrap_or_default()))
}

/// Never consult a live model list, which can include private deployment names.
fn catalog_model(name: &str) -> &str {
    static MODELS: OnceLock<Vec<String>> = OnceLock::new();
    let models = MODELS.get_or_init(|| {
        crate::models::claude_models()
            .into_iter()
            .chain(crate::models::codex_models())
            .flat_map(|m| [m.id.as_str().to_owned(), m.arg])
            .collect()
    });
    if models.iter().any(|id| id == name) { name } else { "unknown" }
}

fn closed_properties(properties: Map<String, Value>) -> Map<String, Value> {
    properties.into_iter().filter_map(|(key, value)| {
        let value = match (&*key, &value) {
            ("model" | "model_id", Value::String(name)) => catalog_model(name).into(),
            ("harness", Value::String(name)) => match name.as_str() {
                "claude_code" | "codex" | "pi" | "fx" | "vibe" | "grok" => value,
                _ => "unknown".into(),
            },
            ("fast" | "worktree" | "spawned" | "slash" | "steer" | "value", Value::Bool(_)) => value,
            ("images" | "files" | "mentions" | "value" | "react_code" | "line" | "duration_ms",
             Value::Number(_)) => value,
            ("feature" | "via" | "target" | "kind" | "stage" | "location" | "remote_os" |
             "effort" | "permission_mode" | "view" | "shortcut" | "setting" | "delivery" |
             "slash_command" | "length" | "outcome" | "status" | "reason" | "result",
             Value::String(s)) if (1..=64).contains(&s.len())
                && s.chars().all(|c| c.is_ascii_alphanumeric() || "_.:-".contains(c)) => value,
            _ => return None,
        };
        Some((key, value))
    }).take(32).collect()
}

/// The request reporter sends ranges, never raw times, tool names or failure messages.
fn request_property(key: &str, value: &Value) -> bool {
    if key == "queued" {
        return value.is_boolean();
    }
    let Some(tag) = value.as_str() else { return false };
    match key {
        "harness" => matches!(tag, "claude_code" | "codex" | "pi" | "fx" | "vibe" | "grok" | "acp" | "other"),
        "outcome" => matches!(tag, "success" | "interrupted" | "error"),
        "failure" => matches!(tag, "none" | "prepare" | "launch" | "delivery" | "stranded" | "process_exit" | "auth" | "agent"),
        "first_output" | "elapsed" => matches!(tag, "none" | "lt_1s" | "1_5s" | "5_15s" | "15_60s" | "1_5m" | "5_15m" | "15m_plus"),
        "tools" => matches!(tag, "0" | "1" | "2_5" | "6_20" | "21_plus"),
        _ => false,
    }
}

fn event_fields(event: &str) -> Option<&'static [String]> {
    static FIELDS: OnceLock<BTreeMap<String, Vec<String>>> = OnceLock::new();
    FIELDS.get_or_init(|| serde_json::from_str(include_str!("analytics-events.json")).unwrap_or_default())
        .get(event).map(Vec::as_slice)
}

fn event_properties(event: &str, level: AnalyticsLevel, properties: Value) -> Map<String, Value> {
    if level != AnalyticsLevel::Full {
        return Map::new();
    }
    let Value::Object(mut props) = properties else { return Map::new() };
    let Some(fields) = event_fields(event) else { return Map::new() };
    props.retain(|key, _| fields.contains(key));
    if event == "human_request_finished" {
        props.retain(|key, value| request_property(key, value));
        return props;
    }
    let frames = props.remove("frames");
    let mut result = closed_properties(props);
    if event == "error" {
        if let Some(Value::Array(frames)) = frames {
            let frames = frames.into_iter().filter(|v| v.as_str().is_some_and(|f| {
                f.len() <= 120 && f.contains(".js:")
                    && f.chars().all(|c| c.is_ascii_alphanumeric() || "_$.@:-".contains(c))
            })).take(8).collect();
            result.insert("frames".into(), Value::Array(frames));
        }
    }
    result
}

tokio::task_local! {
    /// Set around a serve call from a Carbon app that reports the sessions it
    /// starts on this server itself, which it says in its hello.
    pub static CLIENT_COUNTS: bool;
}

/// Whether the call being served came from an app that reports what it
/// starts here, so this process must not report it a second time under its
/// own install id. False outside a serve call: the composer on this machine,
/// an agent's `carbon new`, a phone.
pub fn client_counts() -> bool {
    CLIENT_COUNTS.try_with(|counts| *counts).unwrap_or(false)
}

/// Reports a session this process just wrote down, on this machine.
pub fn session_started(item: &SessionIndexItem) {
    track("session_started", session_properties(item, None));
}

/// Reports a session the reader's app just started on an external server.
/// `os` is what the server's welcome said, `None` from one too old to say.
///
/// The app owns this count rather than the server: a Linux `carbon-serve`
/// carries no key and sends nothing, and a remote Mac would count it under
/// its own install as a local session of somebody else.
pub fn remote_session_started(item: &SessionIndexItem, os: Option<&str>) {
    track("session_started", session_properties(item, Some(os)));
}

/// `session_started`'s properties. Read off the index entry, which is what was
/// actually written down; nothing about the prompt, the path or the server,
/// whose OS goes out only as a closed tag since the welcome is the server's
/// own text.
fn session_properties(item: &SessionIndexItem, remote: Option<Option<&str>>) -> Value {
    let mut props = json!({
        "harness": item.harness,
        "model": item.model.as_str(),
        "effort": item.effort,
        "permission_mode": item.permission_mode,
        "fast": item.fast,
        "worktree": item.worktree_name.is_some(),
        "spawned": item.parent_session_id.is_some(),
        "location": if remote.is_some() { "remote" } else { "local" },
    });
    if let Some(os) = remote {
        props["remote_os"] = match os {
            Some("macos") => "macos",
            Some("linux") => "linux",
            Some(_) => "other",
            None => "unknown",
        }
        .into();
    }
    props
}

/// Reports something that broke, by **where** it broke and never by what it
/// said.
///
/// One event with the kind as a property, the bargain [`feature_used`] makes,
/// so a fourth kind later shows up in the existing breakdown rather than
/// needing a dashboard change to be visible at all.
///
/// The rule every call site here has to keep: an error string or a stack frame
/// carries file paths, and a path carries the project, the branch and the
/// client's name. The settings dialog promises prompts, code and conversations
/// are never collected, so `properties` may hold a closed set of tags — a
/// stage, a harness, a `file:line` of our own source — and never a `String`
/// that came out of an error.
pub fn error(kind: &'static str, properties: Value) {
    track("error", error_properties(kind, properties));
}

/// The merge [`error`] sends, split out because it is the one part of that call
/// a test can hold: the kind goes in **last**, so a call site carrying one of
/// its own cannot rename what the breakdown is read by. The opposite of
/// [`track`]'s rule, where a call site correcting a base property is the point.
fn error_properties(kind: &'static str, properties: Value) -> Value {
    let mut props = Map::new();
    if let Value::Object(extra) = properties {
        props.extend(extra);
    }
    props.insert("kind".into(), kind.into());

    Value::Object(props)
}

/// Panic payloads, source paths and thread names can all contain private data.
pub fn install_panic_hook() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        error("panic", json!({ "line": info.location().map(|at| at.line()) }));
        previous(info);
    }));
}

/// The body of [`track`], split out so the spawn site stays one line.
///
/// Best-effort throughout, like the notification path next door: analytics that
/// surfaced an error would be worse than analytics that went missing. A
/// non-success status is logged rather than dropped, since the two ways this
/// silently reports nothing — a wrong key and a wrong region — both land there.
async fn send(event: &'static str, daily_key: Option<String>, properties: Value, client: AnalyticsLevel) {
    let Some(key) = api_key() else { return };
    let limit = event_limit(event);
    if env_opt_out() || client > limit || event_fields(event).is_none() {
        return;
    }
    let Some((saved, distinct_id)) = settings::analytics_identity(limit).await else { return };
    let extra = event_properties(event, saved.max(client), properties);

    // After the id, never before it: see `track_daily`.
    if let Some(daily_key) = daily_key {
        if !claim_day(daily_key, chrono::Local::now().format("%Y-%m-%d").to_string()) {
            return;
        }
    }

    let mut props = base_properties().clone();
    // PostHog judges bot traffic at query time off this *property*, never the
    // request's User-Agent header, and reads a missing one as automation — so
    // without it every app event is `$virt_is_bot` and bot-filtered insights
    // drop the app silently. Here rather than in `base_properties`, which is
    // also `$set` on the person.
    props.insert(
        "$raw_user_agent".into(),
        format!(
            "Carbon/{} ({}; {})",
            env!("CARGO_PKG_VERSION"),
            std::env::consts::OS,
            std::env::consts::ARCH
        )
        .into(),
    );
    props.extend(extra);

    let body = json!({
        "api_key": key,
        "event": event,
        "distinct_id": distinct_id,
        "properties": props,
    });

    let endpoint = format!("{}/i/v0/e/", host());

    let request = crate::http().post(&endpoint).timeout(TIMEOUT).json(&body);
    match request.send().await {
        Ok(response) if !response.status().is_success() => {
            eprintln!("[analytics err] {} from {endpoint}", response.status());
        }
        Err(e) => eprintln!("[analytics err] {e}"),
        Ok(_) => {}
    }
}

/// What every event carries, built once.
///
/// Deliberately short. The OS *version* is absent because nothing in the tree
/// knows it — reading it means a new dependency or spawning `sw_vers` on the
/// launch path, and neither is worth a figure nobody has asked a question of
/// yet. `arch` is free from the same module and does answer one, since Apple
/// Silicon is what decides the transcription backend.
fn base_properties() -> &'static Map<String, Value> {
    static BASE: OnceLock<Map<String, Value>> = OnceLock::new();

    BASE.get_or_init(|| {
        let mut props = Map::new();
        props.insert("app_version".into(), env!("CARGO_PKG_VERSION").into());
        props.insert("os".into(), std::env::consts::OS.into());
        props.insert("arch".into(), std::env::consts::ARCH.into());
        // Only reachable by a debug build compiled *with* a key, which is not
        // how anything ships — but that is exactly the build whose events would
        // otherwise be indistinguishable from a release one's.
        props.insert("is_debug".into(), cfg!(debug_assertions).into());
        // The marketing site reports into this same project under a *cookieless
        // per-visit* id where this one is a stable install uuid, so any
        // unfiltered "unique users" figure is the sum of two incompatible
        // populations. `$lib` half-separates them already — posthog-js sets it
        // and this POST sets nothing — but a dashboard built on a property's
        // *absence* breaks the day something else stops setting one. The one
        // thing here that cannot be added retroactively.
        props.insert("source".into(), "app".into());
        props
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item() -> SessionIndexItem {
        use crate::{events::ApprovalPolicy, harness::Harness, models::ModelId};
        SessionIndexItem::new(
            "s", Harness::ClaudeCode, "/p", "/p", None, None, "hi",
            ModelId::new("opus"), None, ApprovalPolicy::Auto, false, None,
        )
    }

    /// One owner per session: a serve call from an app that counts its own
    /// sessions is the only place this process stays quiet.
    #[tokio::test]
    async fn only_a_counting_client_silences_the_server() {
        assert!(!client_counts(), "the composer on this machine, an agent's `carbon new`");
        assert!(CLIENT_COUNTS.scope(true, async { client_counts() }).await);
        assert!(!CLIENT_COUNTS.scope(false, async { client_counts() }).await, "a phone");
    }

    /// The server's OS is its own text, so only closed tags leave the machine.
    #[test]
    fn location_is_closed_tags() {
        let local = session_properties(&item(), None);
        assert_eq!(local["location"], json!("local"));
        assert!(local.get("remote_os").is_none());
        assert_eq!(local["harness"], json!("claude_code"));

        let tag = |os| session_properties(&item(), Some(os))["remote_os"].clone();
        assert_eq!(tag(Some("linux")), json!("linux"));
        assert_eq!(tag(Some("macos")), json!("macos"));
        assert_eq!(tag(Some("my-hostname")), json!("other"));
        assert_eq!(tag(None), json!("unknown"));
        assert_eq!(session_properties(&item(), Some(None))["location"], json!("remote"));
    }

    /// The webview picks these properties, so free text must never survive.
    #[test]
    fn frontend_properties_keep_only_closed_values() {
        let props = json!({
            "feature": "fork_session",
            "images": 2,
            "steer": true,
            "model": "opus",
            "prompt": "fix the bug in main.rs",
            "path": "/Users/me/project",
            "email": "me@example.com",
            "nested": { "a": 1 },
            "list": ["a"],
            "empty": "",
            "long": "a".repeat(65),
            "source": "web",
            "$set": "x",
            "Upper": "x",
        });
        let Value::Object(map) = props else { unreachable!() };

        let kept = closed_properties(map);

        assert_eq!(
            Value::Object(kept),
            json!({ "feature": "fork_session", "images": 2, "steer": true, "model": "opus" }),
        );
    }

    /// The event name is a closed set on the wire too.
    #[test]
    fn frontend_event_names_are_closed() {
        assert!(serde_json::from_value::<AppEvent>(json!("view_opened")).is_ok());
        assert!(serde_json::from_value::<AppEvent>(json!("anything_else")).is_err());
        assert_eq!(AppEvent::MessageSent.name(), "message_sent");
    }

    /// The kind is what the breakdown is read by, so a call site's own
    /// properties must not be able to rename it.
    #[test]
    fn a_call_site_cannot_rename_the_kind() {
        let props = error_properties("parse_failure", json!({ "kind": "map", "stage": "map" }));

        assert_eq!(props["kind"], json!("parse_failure"));
        assert_eq!(props["stage"], json!("map"));
    }

    /// What the webview `$set`s as person properties, and the whole reason
    /// [`SurveyIdentity`] carries them: a survey targets *persons*, so these
    /// are the only fields a survey can be aimed with. `source` most of all —
    /// it is what tells an app person from a marketing-site one, and the site
    /// reports into the same project. Dropping one of these from
    /// [`base_properties`] costs a targeting option in PostHog's UI and says
    /// nothing at all here, which is what this pins.
    #[test]
    fn the_person_properties_carry_what_a_survey_is_targeted_by() {
        let props = base_properties();

        assert_eq!(props["source"], json!("app"));
        assert_eq!(props["app_version"], json!(env!("CARGO_PKG_VERSION")));
        assert!(props.contains_key("os"));
        assert!(props.contains_key("arch"));
    }

    #[test]
    fn only_basic_activity_is_eligible_for_minimal() {
        use AnalyticsLevel::*;
        for event in ["app_started", "active_day", "session_started"] {
            assert_eq!(event_limit(event), Minimal);
            assert!(event_properties(event, Minimal, session_properties(&item(), None)).is_empty());
        }
        for event in ["error", "message_sent", "feature_used", "request_completed", "new_metric"] {
            assert_eq!(event_limit(event), Full);
        }
    }

    #[test]
    fn human_request_finished_only_sends_the_seven_closed_fields_on_full() {
        use AnalyticsLevel::*;
        let event = "human_request_finished";
        let sample = json!({
            "harness": "codex", "queued": false, "outcome": "success", "failure": "none",
            "first_output": "1_5s", "elapsed": "15_60s", "tools": "2_5"
        });
        let mut input = sample.clone();
        input["private_key"] = json!(42);
        input["model"] = json!("opus");
        assert_eq!(event_limit(event), Full);
        assert_eq!(Value::Object(event_properties(event, Full, input.clone())), sample);
        for level in [Minimal, Off] {
            assert!(event_properties(event, level, input.clone()).is_empty());
        }
        let invalid = json!({
            "harness": "acp:secret", "queued": "yes", "failure": "private",
            "first_output": 10, "elapsed": "9999s", "tools": "shell", "outcome": "custom"
        });
        assert!(event_properties(event, Full, invalid).is_empty());
        for family in ["acp", "other"] {
            assert!(request_property("harness", &json!(family)));
        }
    }

    #[test]
    fn manifest_rejects_unknown_events_and_cross_event_fields() {
        let properties = json!({"view":"settings", "model":"opus", "images":1});
        assert!(event_fields("new_metric").is_none());
        let result = event_properties("view_opened", AnalyticsLevel::Full, properties);
        assert_eq!(Value::Object(result), json!({"view":"settings"}));
        for name in ["app_started", "active_day", "session_started", "feature_used", "message_sent",
            "view_opened", "shortcut_used", "setting_changed", "error", "human_request_finished"] {
            assert!(event_fields(name).is_some());
        }
    }

    #[test]
    fn product_metrics_cannot_forward_custom_names_or_content() {
        let props = event_properties("session_started", AnalyticsLevel::Full, json!({
            "model": "customer-test", "harness": "acp:private", "prompt": "hello",
            "path": "main.rs", "content": "secret", "value": "custom", "duration_ms": 24,
            "result": "success", "nested": { "model": "private" }, "private_key": 42, "user_label": true
        }));
        assert_eq!(Value::Object(props), json!({
            "model": "unknown", "harness": "unknown"
        }));
        assert_eq!(catalog_model("gpt-6-sol"), "gpt-6-sol");
        assert_eq!(catalog_model("provider/secret"), "unknown");
    }

    /// The throttle itself: a day is claimed once, keys do not throttle each
    /// other, and the next day is a fresh claim. Distinct keys per test, since
    /// the state behind this is process-wide by design.
    #[test]
    fn a_key_reports_once_a_day() {
        assert!(claim_day("first".into(), "2026-09-13".into()));
        assert!(!claim_day("first".into(), "2026-09-13".into()));
        assert!(claim_day("second".into(), "2026-09-13".into()));
        assert!(claim_day("first".into(), "2026-09-14".into()));
    }

    /// The release workflow passes the host through from a repository variable,
    /// which expands to `""` rather than nothing when undefined — so the empty
    /// string has to read as unset. Taken literally it would post every event
    /// to `/i/v0/e/` with no host, and the failure is one line in a log nobody
    /// reads.
    #[test]
    fn an_empty_host_override_falls_back() {
        assert_eq!(host_of(Some("")), DEFAULT_HOST);
        assert_eq!(host_of(Some("https://eu.i.posthog.com")), "https://eu.i.posthog.com");
    }
}
