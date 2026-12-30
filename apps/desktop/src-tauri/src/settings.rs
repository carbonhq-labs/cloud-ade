//! Preferences Rust has to know before the frontend exists.
//!
//! Timing is the whole reason: the install id, the transcription picks and
//! remote access are all read by Rust, some before any webview exists.
//! **Anything the frontend can read for itself belongs in its local storage,
//! not here**, or this file becomes a second settings store free to disagree
//! with the first.

use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

use anyhow::Result;
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    issues::TrackerAccount,
    store::{config_dir, read_json, write_atomic},
};

/// Serializes writers. The file is rewritten whole, so a concurrent writer
/// would drop the other's field — same bargain `projects.json` makes.
static SETTINGS_LOCK: Mutex<()> = Mutex::const_new(());

/// Ordered from least to most restrictive so the stricter preference wins.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "lowercase")]
pub enum AnalyticsLevel {
    #[default]
    Full,
    Minimal,
    #[serde(other)]
    Off,
}

/// What is on disk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    /// A legacy opt-out still takes precedence over the default level.
    #[serde(default = "enabled_by_default")]
    pub analytics_enabled: bool,
    #[serde(default)]
    pub analytics_level: AnalyticsLevel,
    /// A random id for this install, or `None` where nothing has ever been
    /// reported from it. Minted lazily by [`analytics_identity`] on the first
    /// event.
    #[serde(default)]
    pub install_id: Option<String>,
    /// Who the stored issue-tracker key belongs to.
    ///
    /// The account, never the key — that lives in `credentials.json` beside
    /// this, and never rides the struct handed to the frontend. This is only
    /// what saves a round trip to draw a name in the settings row. It is
    /// therefore not the connection: an account here with no key behind it
    /// reads as disconnected. See [`crate::issues::get_integrations`].
    #[serde(default)]
    pub linear_account: Option<TrackerAccount>,
    /// Which speech-to-text model and microphone to use.
    ///
    /// Here rather than in the webview's local storage, unlike every other
    /// composer pick, because Rust is what reads it: the recording commands
    /// resolve the model and device themselves, and a value the backend has to
    /// ask the frontend for is a value that can be missing when a keypress
    /// needs it.
    #[serde(default)]
    pub transcription: TranscriptionSettings,
    /// Whether this Mac serves itself through a quick tunnel. Here because
    /// Rust starts it at launch, before any webview exists to ask.
    #[serde(default)]
    pub remote_access: bool,
    /// Whether the token ledger may read Claude Code's and Codex's own session
    /// records. `None` is never answered and reads as no: Carbon reads nothing
    /// from those folders until the reader agrees. Here because the server
    /// counts tokens, a headless one included, with no webview to ask.
    #[serde(default)]
    pub read_agent_records: Option<bool>,
    // Older builds sharing this file still read it; current builds always expose Spaces.
    #[serde(default = "enabled_by_default")]
    pub pages_enabled: bool,
    /// What a pull request watch wakes its thread for (#4). Here because the
    /// server's sweep reads it, a headless one included. The app writes the
    /// reader's choice merged with their workspace's defaults.
    #[serde(default)]
    pub pr_feedback: PrFeedback,
    /// Whether the Mac app lifts WebKit's 60 fps cap (Board #850). Here because WebKit
    /// reads the cap when a page loads, so it must be set before the frontend is.
    #[serde(default)]
    pub high_refresh_rate: bool,
    /// Settings → Experiments' Board. Here because the server runs Board, a headless
    /// one included.
    #[serde(default)]
    pub board_enabled: bool,
    /// Settings → Threads. Here because the server titles, archives and starts
    /// crew members, a headless one included.
    #[serde(default)]
    pub threads: ThreadSettings,
    /// When archiving idle threads was last turned on here, which is as far back
    /// as this server counts their days.
    #[ts(skip)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub idle_archive_since: Option<String>,
}

/// What Settings → Threads has the server do. Every field reads as before the
/// page existed when absent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "camelCase", default)]
pub struct ThreadSettings {
    /// The reader's own rules for titles, added to Carbon's.
    pub title_instructions: String,
    /// `first_reply` or `every_turn`; anything else is never. A string and not an
    /// enum: a word an older build cannot spell would fail the whole file there.
    pub retitle: String,
    /// Days without activity before a thread is archived, 0 being never.
    pub archive_days: u32,
    /// How many crew members one thread may have working at once, 0 being no limit.
    pub crew_limit: u32,
    /// How many levels of crew may sit below a thread the reader started.
    pub crew_depth: u32,
    /// When the reader picked each field, by its name here. A field with no time
    /// is a default nobody chose. Two devices write to one server, so the newer
    /// pick of each field stands and neither device erases the other's.
    pub chosen: BTreeMap<String, String>,
}

impl ThreadSettings {
    /// Takes every field `from` picked later than this holds.
    fn merge(&mut self, from: ThreadSettings) {
        for (field, at) in from.chosen {
            if self.chosen.get(&field).is_some_and(|held| *held >= at) {
                continue;
            }
            match field.as_str() {
                "titleInstructions" => {
                    self.title_instructions = from.title_instructions.trim().chars().take(TITLE_INSTRUCTIONS_CHARS).collect()
                }
                "retitle" => self.retitle = from.retitle.clone(),
                "archiveDays" => self.archive_days = from.archive_days,
                "crewLimit" => self.crew_limit = from.crew_limit,
                "crewDepth" => self.crew_depth = from.crew_depth,
                // A newer app's field, which this build could not act on anyway.
                _ => continue,
            }
            self.chosen.insert(field, at);
        }
    }
}

impl Default for ThreadSettings {
    fn default() -> Self {
        Self { title_instructions: String::new(), retitle: "never".into(), archive_days: 0, crew_limit: 0, crew_depth: 2, chosen: BTreeMap::new() }
    }
}

/// Past this the instructions crowd out the text being titled.
const TITLE_INSTRUCTIONS_CHARS: usize = 1000;

/// This server's thread settings.
pub(crate) async fn threads() -> ThreadSettings {
    read().await.threads
}

pub(crate) async fn thread_settings() -> Result<ThreadSettings, crate::Fail> {
    Ok(threads().await)
}

/// Merges a device's thread settings into this server's, answering what stands.
pub(crate) async fn set_thread_settings(settings: ThreadSettings) -> Result<ThreadSettings, crate::Fail> {
    let mut written = ThreadSettings::default();
    update(|s| {
        let was = s.threads.archive_days;
        s.threads.merge(settings);
        if s.threads.archive_days == 0 {
            s.idle_archive_since = None;
        } else if was == 0 {
            s.idle_archive_since = Some(chrono::Utc::now().to_rfc3339());
        }
        written = s.threads.clone();
    })
    .await?;
    Ok(written)
}

/// Which pull request news wakes a watching thread. `true` is React.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "camelCase", default)]
pub struct PrFeedback {
    /// Reviews and comments from people.
    pub human: bool,
    /// A check failing, the required checks passing, or none reporting.
    pub ci: bool,
    pub conflict: bool,
    /// A conflict wakes only a thread active within this many days.
    pub conflict_max_days: u32,
    /// Reviews and comments from the bots in `bot_list`. Any other bot never wakes.
    pub bots: bool,
    /// GitHub bot logins, without the `[bot]` suffix GraphQL leaves off.
    pub bot_list: Vec<String>,
}

impl Default for PrFeedback {
    fn default() -> Self {
        Self { human: true, ci: true, conflict: true, conflict_max_days: 3, bots: false, bot_list: Vec::new() }
    }
}

/// What this server's pull request watches react to.
pub(crate) async fn pr_feedback() -> Result<PrFeedback, crate::Fail> {
    Ok(read().await.pr_feedback)
}

/// Saves what this server's pull request watches react to.
pub(crate) async fn set_pr_feedback(feedback: PrFeedback) -> Result<(), crate::Fail> {
    update(|s| s.pr_feedback = feedback).await?;
    Ok(())
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "events.ts")]
pub struct FeatureFlags {
    pub pages_enabled: bool,
    pub canvas_enabled: bool,
}

/// Reports shipped features independently of settings left by older or development builds.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn get_feature_flags() -> FeatureFlags {
    FeatureFlags {
        pages_enabled: true,
        canvas_enabled: false,
    }
}

/// The transcription picks. Model and device mean "not chosen" when absent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "camelCase")]
pub struct TranscriptionSettings {
    /// A catalog id. `None` until a model is downloaded and picked, which is
    /// also what makes the mic button open settings instead of recording.
    #[serde(default)]
    pub model: Option<String>,
    /// An input device *name*, `None` meaning the system default.
    ///
    /// The name and not cpal's enumeration index: the index shifts when a USB
    /// mic is unplugged, so a stored one silently starts naming a different
    /// device. See [`crate::transcription::audio::InputDevice`].
    #[serde(default)]
    pub device: Option<String>,
    /// Whether the speakers are silenced while the microphone is open. On by
    /// default: the mic hears them, so whatever is playing otherwise lands in
    /// the transcript as words nobody said.
    #[serde(default = "enabled_by_default")]
    pub mute_while_recording: bool,
}

impl Default for TranscriptionSettings {
    fn default() -> Self {
        Self {
            model: None,
            device: None,
            mute_while_recording: enabled_by_default(),
        }
    }
}

fn enabled_by_default() -> bool {
    true
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            analytics_enabled: enabled_by_default(),
            analytics_level: AnalyticsLevel::Full,
            install_id: None,
            linear_account: None,
            transcription: TranscriptionSettings::default(),
            remote_access: false,
            read_agent_records: None,
            pages_enabled: true,
            pr_feedback: PrFeedback::default(),
            high_refresh_rate: false,
            board_enabled: false,
            threads: ThreadSettings::default(),
            idle_archive_since: None,
        }
    }
}

/// Reads `settings.json`, any failure reading as the defaults.
///
/// Never an error: this sits on the launch path, and a hand-edited file must
/// not be able to stop the app starting.
pub async fn read() -> AppSettings {
    let read = match config_dir().await {
        Ok(dir) => read_from(&dir).await,
        Err(e) => Err(e),
    };
    read.unwrap_or_else(|e| {
        eprintln!("[settings read err] {e:#}");
        AppSettings::default()
    })
}

/// Takes the directory so a test can round-trip against a tempdir rather than
/// the real `~/.carbon`.
async fn read_from(dir: &Path) -> Result<AppSettings> {
    read_json(&path_in(dir)).await
}

/// Read, edit and write back under one hold of the lock. **The only way to
/// change a setting**, and private visibility on everything that writes is what
/// makes that true rather than aspirational.
///
/// The file is rewritten whole and [`read`] takes no lock, so a read-modify-
/// write in two steps can be interleaved by another and lose its field. There
/// was a `pub write` beside `read` and seven callers pairing them, which is
/// exactly the shape that fails — and it fails *across* features, not within
/// one: a Linear account read before the install id was minted and written back
/// after takes the id with it. A comment saying "use `update`" would have been
/// true and unenforced; taking the write away is what stops the next one.
pub async fn update(edit: impl FnOnce(&mut AppSettings)) -> Result<AppSettings> {
    let _guard = SETTINGS_LOCK.lock().await;
    let _across = crate::store::lock_across_processes("settings.json").await;
    let dir = config_dir().await?;

    // **Only a malformed file recovers**, and the distinction is the whole of
    // this branch. A file that cannot be *parsed* can never be preserved, and
    // erroring on it would block every settings write in the app — the install
    // id, Linear, transcription — until somebody deleted it by hand, which
    // nothing on screen says to do. A file that cannot be *read* is the opposite
    // case: it may be perfectly good and merely unreachable for a moment, so
    // writing defaults over it would erase the Linear account, the install id
    // and every transcription pick in order to change one unrelated setting.
    let mut settings = match read_from(&dir).await {
        Ok(settings) => settings,
        Err(e) if is_malformed(&e) => {
            eprintln!("[settings read err] {e:#}");
            AppSettings { analytics_enabled: false, ..AppSettings::default() }
        }
        Err(e) => return Err(e),
    };

    edit(&mut settings);
    write_to(&dir, &settings).await?;

    Ok(settings)
}

impl AppSettings {
    pub(crate) fn reporting_level(&self) -> AnalyticsLevel {
        if self.analytics_enabled { self.analytics_level } else { AnalyticsLevel::Off }
    }

    #[cfg(any(feature = "desktop", test))]
    pub(crate) fn set_reporting_level(&mut self, level: AnalyticsLevel) {
        self.analytics_enabled = level != AnalyticsLevel::Off;
        self.analytics_level = level;
    }
}

/// A failed read must never turn a saved opt-out into the default.
pub(crate) async fn analytics_settings() -> Result<AppSettings> {
    read_from(&config_dir().await?).await
}

/// Recheck permission under the write lock in case an opt-out raced the first event.
pub(crate) async fn analytics_identity(limit: AnalyticsLevel) -> Option<(AnalyticsLevel, String)> {
    let mut settings = analytics_settings().await.ok()?;
    if settings.reporting_level() > limit {
        return None;
    }
    if settings.install_id.is_none() {
        settings = update(|s| {
            if s.reporting_level() <= limit {
                s.install_id.get_or_insert_with(|| Uuid::new_v4().to_string());
            }
        }).await.ok()?;
    }
    let level = settings.reporting_level();
    let id = settings.install_id?;
    if level > limit || Uuid::parse_str(&id).is_err() {
        return None;
    }
    Some((level, id))
}

/// Rewrites the file whole, landing via write-temp + `rename` like the session
/// index does — a torn settings file would fail to parse on the next launch and
/// read as defaults, silently undoing whatever was just set.
async fn write_to(dir: &Path, settings: &AppSettings) -> Result<()> {
    write_atomic(&path_in(dir), serde_json::to_string_pretty(settings)?).await
}

fn path_in(dir: &Path) -> PathBuf {
    dir.join("settings.json")
}

/// Whether a [`read_from`] failure is the file being **malformed** rather than
/// unreachable — the one case it is safe to write over.
///
/// `read_json` adds context around the real cause, and anyhow downcasts through
/// that, so the presence of a `serde_json::Error` in the chain is what says the
/// bytes were read and could not be understood. An I/O error has none.
fn is_malformed(e: &anyhow::Error) -> bool {
    e.downcast_ref::<serde_json::Error>().is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tempdir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "carbon-settings-{}-{}",
            std::process::id(),
            uuid::Uuid::now_v7()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn missing_file_reads_as_defaults() {
        let dir = tempdir();

        assert_eq!(read_from(&dir).await.unwrap(), AppSettings::default());
    }

    #[tokio::test]
    async fn empty_file_reads_as_defaults() {
        let dir = tempdir();
        std::fs::write(path_in(&dir), "   \n").unwrap();

        assert_eq!(read_from(&dir).await.unwrap(), AppSettings::default());
    }

    /// `read_from` reports it so `update` can tell it from an unreadable file.
    #[tokio::test]
    async fn unparseable_file_is_an_error() {
        let dir = tempdir();
        std::fs::write(path_in(&dir), "{ not json").unwrap();

        assert!(read_from(&dir).await.is_err());
    }

    #[tokio::test]
    async fn reporting_defaults_to_full_and_respects_legacy_opt_outs() {
        use AnalyticsLevel::*;
        let dir = tempdir();
        assert_eq!(read_from(&dir).await.unwrap().reporting_level(), Full);
        for (saved, expected) in [
            (r#"{"analyticsEnabled":true}"#, Full),
            (r#"{"analyticsEnabled":false}"#, Off),
            (r#"{"analyticsEnabled":false,"analyticsLevel":"full"}"#, Off),
            (r#"{"analyticsLevel":"minimal"}"#, Minimal),
            (r#"{"analyticsLevel":"future"}"#, Off),
        ] {
            std::fs::write(path_in(&dir), saved).unwrap();
            assert_eq!(read_from(&dir).await.unwrap().reporting_level(), expected);
        }
        let mut settings = read_from(&dir).await.unwrap();
        for level in [Off, Minimal, Full] {
            settings.set_reporting_level(level);
            write_to(&dir, &settings).await.unwrap();
            let saved = read_from(&dir).await.unwrap();
            assert_eq!(saved.reporting_level(), level);
            assert_eq!(saved.analytics_enabled, level != Off);
            assert_eq!(saved.install_id, None);
        }
    }

    #[tokio::test]
    async fn live_analytics_preference() {
        use AnalyticsLevel::*;
        const PROBE: &str = "CARBON_TEST_ANALYTICS_HOME";
        if let Some(home) = std::env::var_os(PROBE) {
            assert_eq!(config_dir().await.unwrap(), PathBuf::from(home));
            if std::env::var_os("CARBON_NO_ANALYTICS").is_some() {
                let preference = crate::analytics::analytics_preference().await.unwrap();
                assert_eq!(serde_json::to_value(preference).unwrap(), serde_json::json!({
                    "level": "off", "locked": true
                }));
                assert!(crate::analytics::analytics_identity().await.is_none());
                return;
            }

            let path = path_in(&config_dir().await.unwrap());
            std::fs::write(&path, r#"{"analyticsEnabled":false}"#).unwrap();
            assert!(analytics_identity(Minimal).await.is_none());
            assert!(read().await.install_id.is_none());
            update(|s| s.set_reporting_level(Minimal)).await.unwrap();
            assert!(analytics_identity(Full).await.is_none());
            let (level, id) = analytics_identity(Minimal).await.unwrap();
            assert_eq!(level, Minimal);
            update(|s| s.set_reporting_level(Full)).await.unwrap();
            assert_eq!(analytics_identity(Full).await, Some((Full, id)));
            update(|s| s.set_reporting_level(Off)).await.unwrap();
            assert!(analytics_identity(Minimal).await.is_none());
            std::fs::write(&path, "{").unwrap();
            assert!(analytics_identity(Minimal).await.is_none());
            return;
        }

        // CARBON_HOME is cached process-wide, so each probe needs a fresh process.
        for locked in [true, false] {
            let dir = tempdir();
            let mut probe = std::process::Command::new(std::env::current_exe().unwrap());
            probe.args(["--exact", "settings::tests::live_analytics_preference"])
                .env(PROBE, &dir).env("CARBON_HOME", &dir).env_remove("CARBON_NO_ANALYTICS");
            if locked {
                probe.env("CARBON_NO_ANALYTICS", "1");
            }
            assert!(probe.status().unwrap().success());
            std::fs::remove_dir_all(dir).unwrap();
        }
    }

    #[tokio::test]
    async fn round_trips() {
        let dir = tempdir();
        let off = AppSettings {
            analytics_enabled: false,
            analytics_level: AnalyticsLevel::Off,
            pages_enabled: false,
            install_id: Some("2f1c…".into()),
            linear_account: None,
            transcription: TranscriptionSettings::default(),
            remote_access: true,
            read_agent_records: Some(true),
            pr_feedback: PrFeedback { bots: true, bot_list: vec!["coderabbitai".into()], ..PrFeedback::default() },
            high_refresh_rate: true,
            board_enabled: true,
            threads: ThreadSettings { archive_days: 7, crew_limit: 3, ..ThreadSettings::default() },
            idle_archive_since: Some("2026-12-23T10:00:00Z".into()),
        };

        write_to(&dir, &off).await.unwrap();

        assert_eq!(read_from(&dir).await.unwrap(), off);
    }

    /// The two failures `update` must tell apart. Recovering from a malformed
    /// file replaces it; doing the same for one that is merely unreadable right
    /// now — a permission, a full disk, a network home directory — would erase
    /// the Linear account, the install id and every transcription pick to
    /// change one unrelated switch.
    #[tokio::test]
    async fn a_malformed_file_is_told_from_an_unreadable_one() {
        let dir = tempdir();
        std::fs::write(path_in(&dir), "{ not json").unwrap();

        assert!(is_malformed(&read_from(&dir).await.unwrap_err()));

        let unreadable = anyhow::Error::new(std::io::Error::other("disk on fire"))
            .context("could not open settings.json");

        assert!(!is_malformed(&unreadable));
    }

    /// A file nobody can parse must not brick the settings dialog. `update` is
    /// now the only way to change anything, so an error here would leave every
    /// switch in the app dead until the file was deleted by hand — and nothing
    /// on screen says to do that.
    #[tokio::test]
    async fn an_unparseable_file_does_not_block_writes() {
        let dir = tempdir();
        std::fs::write(path_in(&dir), "{ not json").unwrap();

        let mut settings = read_from(&dir).await.unwrap_or_default();
        settings.transcription.mute_while_recording = false;
        write_to(&dir, &settings).await.unwrap();

        let after = read_from(&dir).await.unwrap();
        assert!(!after.transcription.mute_while_recording);
    }

    /// A file written before the id existed must read as an install that has
    /// simply never reported, not fail the parse and take the whole file's
    /// other settings down with it.
    #[tokio::test]
    async fn a_file_predating_the_install_id_reads_without_one() {
        let dir = tempdir();
        std::fs::write(path_in(&dir), r#"{"analyticsEnabled": true}"#).unwrap();

        let settings = read_from(&dir).await.unwrap();

        assert!(settings.analytics_enabled);
        assert_eq!(settings.install_id, None);
        assert!(settings.pages_enabled);
    }

    #[tokio::test]
    async fn spaces_are_available_on_fresh_and_pre_release_profiles() {
        let dir = tempdir();
        assert!(AppSettings::default().pages_enabled);
        for saved in ["{}", r#"{"pagesEnabled":false}"#, r#"{"pagesEnabled":true}"#] {
            std::fs::write(path_in(&dir), saved).unwrap();
            let settings = read_from(&dir).await.unwrap();
            assert_eq!(settings.analytics_enabled, AppSettings::default().analytics_enabled);
            assert_eq!(
                serde_json::to_value(get_feature_flags().await).unwrap(),
                serde_json::json!({ "pagesEnabled": true, "canvasEnabled": false })
            );
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// An unknown field must not fail the read, or a file written by a newer
    /// build reads as defaults on every older one.
    #[tokio::test]
    async fn unknown_fields_are_ignored() {
        let dir = tempdir();
        std::fs::write(
            path_in(&dir),
            r#"{"analyticsEnabled": false, "somethingNewer": 3}"#,
        )
        .unwrap();

        assert!(!read_from(&dir).await.unwrap().analytics_enabled);
    }

    /// A field a later build adds, or a word it adds to `retitle`, must cost neither
    /// these settings nor the rest of the file.
    #[tokio::test]
    async fn partial_and_newer_thread_settings_still_read() {
        let dir = tempdir();
        std::fs::write(path_in(&dir), r#"{"threads":{"retitle":"on_merge","archiveDays":7,"later":1}}"#).unwrap();

        let threads = read_from(&dir).await.unwrap().threads;
        assert_eq!((threads.archive_days, threads.crew_limit, threads.crew_depth), (7, 0, 2));
        assert_eq!(threads.retitle, "on_merge");
    }

    /// A second Mac changing one row must not reset the rows it never touched.
    #[test]
    fn each_field_keeps_its_newest_pick() {
        let pick = |fields: &[(&str, &str)], settings: ThreadSettings| ThreadSettings {
            chosen: fields.iter().map(|(field, at)| (field.to_string(), at.to_string())).collect(),
            ..settings
        };
        let mut held = ThreadSettings::default();
        held.merge(pick(
            &[("archiveDays", "2026-12-20T10:00:00.000Z"), ("titleInstructions", "2026-12-20T10:00:00.000Z")],
            ThreadSettings { archive_days: 30, title_instructions: " In French. ".into(), ..Default::default() },
        ));
        held.merge(pick(&[("crewLimit", "2026-12-21T10:00:00.000Z")], ThreadSettings { crew_limit: 2, ..Default::default() }));
        assert_eq!((held.archive_days, held.crew_limit, held.title_instructions.as_str()), (30, 2, "In French."));

        // The first Mac reconnects with an older pick, and a field from a later app.
        held.merge(pick(
            &[("crewLimit", "2026-12-19T10:00:00.000Z"), ("later", "2026-12-22T10:00:00.000Z")],
            ThreadSettings { crew_limit: 8, ..Default::default() },
        ));
        assert_eq!(held.crew_limit, 2);
        assert!(!held.chosen.contains_key("later"));
    }

    #[tokio::test]
    async fn write_leaves_no_temp_file_behind() {
        let dir = tempdir();

        write_to(&dir, &AppSettings::default()).await.unwrap();

        assert!(!dir.join("settings.json.tmp").exists());
    }
}
