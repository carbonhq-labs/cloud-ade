use crate::harness::Harness;
use tokio::process::Command;

#[cfg(feature = "desktop")]
const SERVICE: &str = if cfg!(debug_assertions) {
    "Carbon Dev Providers"
} else {
    "Carbon Providers"
};

/// Where a sign-in is kept: scoped to its Cloud service and Carbon home.
#[cfg(feature = "desktop")]
async fn session_name(endpoint: &str) -> Option<String> {
    let home = crate::store::get_home_app_dir().await.ok()?;
    let name = format!("session/{}/{endpoint}", home.display());
    Some(if cfg!(target_os = "macos") {
        name
    } else {
        hashed(&name)
    })
}

/// Windows refuses a credential name past 513 bytes, which a long home can reach.
#[cfg(feature = "desktop")]
fn hashed(name: &str) -> String {
    use sha2::Digest;
    let digest = sha2::Sha256::digest(name.as_bytes());
    let hex: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    format!("session/{hex}")
}

/// Saves and removals of the login, one at a time and the latest winning. A locked keyring can hold a save long after
/// its caller gave up, and finishing then would bring back a login that was removed meanwhile.
#[cfg(feature = "desktop")]
struct Writes {
    latest: std::sync::atomic::AtomicU64,
    running: std::sync::Mutex<()>,
}

#[cfg(feature = "desktop")]
static WRITES: Writes = Writes::new();

#[cfg(feature = "desktop")]
impl Writes {
    const fn new() -> Self {
        Self {
            latest: std::sync::atomic::AtomicU64::new(0),
            running: std::sync::Mutex::new(()),
        }
    }

    /// Takes a place in line. Call it before the first await, so places follow the order of the calls.
    fn place(&self) -> u64 {
        self.latest.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1
    }

    /// Does the work unless a later place was taken, whose own work then settles what is saved.
    fn run<E>(&self, place: u64, work: impl FnOnce() -> Result<(), E>) -> Result<(), E> {
        let _running = self.running.lock().unwrap_or_else(|e| e.into_inner());
        if self.latest.load(std::sync::atomic::Ordering::SeqCst) != place {
            return Ok(());
        }
        work()
    }
}

#[cfg(all(test, feature = "desktop"))]
#[test]
fn a_late_save_never_undoes_a_removal() {
    use std::sync::{mpsc, Mutex};
    let writes = Writes::new();
    let saved = Mutex::new(None);
    let set = |value| Ok::<_, ()>(*saved.lock().unwrap() = value);
    let (started, has_started) = mpsc::channel();
    let (unlock, unlocked) = mpsc::channel::<()>();
    std::thread::scope(|scope| {
        let save = writes.place();
        let writes = &writes;
        // Past the check when the removal is asked for, as a save behind an unlock prompt is.
        scope.spawn(move || {
            writes.run(save, || {
                started.send(()).unwrap();
                unlocked.recv().unwrap();
                set(Some("old"))
            })
        });
        has_started.recv().unwrap();
        let waiting = writes.place();
        let removal = writes.place();
        let remove = scope.spawn(move || writes.run(removal, || set(None)));
        unlock.send(()).unwrap();
        remove.join().unwrap().unwrap();
        writes.run(waiting, || set(Some("older"))).unwrap();
    });
    assert_eq!(*saved.lock().unwrap(), None);
}

#[cfg(all(test, feature = "desktop"))]
#[test]
fn a_login_name_stays_short_and_its_own() {
    let long = "é".repeat(2000);
    assert!(hashed(&long).len() < 100);
    assert_ne!(hashed(&long), hashed("é"));
}

#[cfg(all(feature = "desktop", target_os = "macos"))]
mod mac {
    use super::SERVICE;
    use security_framework::passwords::{
        delete_generic_password, get_generic_password, set_generic_password,
    };
    use zeroize::Zeroizing;
    const ERROR: &str = "Couldn’t access your Mac Keychain.";
    const MISSING: i32 = -25300;

    pub(crate) fn load(name: &str) -> Result<Option<String>, String> {
        match get_generic_password(SERVICE, name) {
            Ok(bytes) => String::from_utf8(bytes).map(Some).map_err(|_| ERROR.into()),
            Err(e) if e.code() == MISSING => Ok(None),
            Err(_) => Err(ERROR.into()),
        }
    }

    pub(crate) fn save(name: &str, value: Option<&str>) -> Result<(), String> {
        match value {
            Some(data) => set_generic_password(SERVICE, name, data.as_bytes()),
            None => delete_generic_password(SERVICE, name),
        }
        .or_else(|e| {
            if value.is_none() && e.code() == MISSING {
                Ok(())
            } else {
                Err(ERROR.into())
            }
        })
    }

    const PROVIDERS: [&str; 6] = ["anthropic", "openai", "xai", "mistral", "vercel", "github"];

    #[cfg(not(test))]
    pub(super) async fn key(provider: &'static str) -> Option<Zeroizing<String>> {
        tokio::task::spawn_blocking(move || {
            let owner = load("active").ok()??;
            let stored = Zeroizing::new(load(&format!("{owner}/{provider}")).ok()??);
            let (_, key) = stored.split_once(' ')?;
            Some(Zeroizing::new(key.to_owned()))
        })
        .await
        .ok()
        .flatten()
    }

    async fn subscription_slot() -> Result<String, String> {
        let home = crate::store::get_home_app_dir().await.map_err(|_| ERROR)?;
        let base = option_env!("VITE_CARBON_CLOUD_URL")
            .unwrap_or_default()
            .trim_end_matches('/');
        Ok(format!("active-claude/{}/{base}", home.display()))
    }

    #[cfg(not(test))]
    pub(super) async fn claude_subscription() -> Option<Zeroizing<String>> {
        let slot = subscription_slot().await.ok()?;
        let active = tokio::task::spawn_blocking(move || load(&slot))
            .await
            .ok()?
            .ok()??;
        let (owner, version) = active.split_once(' ')?;
        crate::cloud::hosted::local_claude(owner, version).await
    }

    /// Reconcile opaque revisions so a change from another device retires the old key.
    #[tauri::command]
    pub async fn mac_provider_connection(
        owner: Option<String>,
        versions: std::collections::HashMap<String, String>,
        provider: Option<String>,
        key: Option<String>,
    ) -> Result<Vec<String>, String> {
        let slot = subscription_slot().await?;
        tokio::task::spawn_blocking(move || {
            static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
            let _guard = LOCK.lock().map_err(|_| ERROR)?;
            let Some(owner) = owner else {
                save(&slot, None)?;
                save("active", None)?;
                return Ok(Vec::new());
            };
            if owner.is_empty()
                || owner.len() > 128
                || !owner
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
            {
                return Err("Invalid Carbon account.".into());
            }
            let subscription = versions
                .get("claude_subscription")
                .filter(|v| v.len() == 24 && v.bytes().all(|c| c.is_ascii_hexdigit()))
                .map(|v| format!("{owner} {v}"));
            save(&slot, subscription.as_deref())?;
            let mut active = Vec::new();
            for id in PROVIDERS {
                let name = format!("{owner}/{id}");
                let version = versions
                    .get(id)
                    .filter(|v| v.len() == 24 && v.bytes().all(|c| c.is_ascii_hexdigit()));
                if provider.as_deref() == Some(id) {
                    let value = key
                        .as_ref()
                        .zip(version)
                        .map(|(k, v)| Zeroizing::new(format!("{v} {k}")));
                    save(&name, value.as_ref().map(|v| v.as_str()))?;
                    if value.is_some() {
                        active.push(id.to_owned());
                    }
                } else if let Some(value) = load(&name).map(|opt| opt.map(Zeroizing::new))? {
                    if version
                        .is_some_and(|v| value.split_once(' ').is_some_and(|(saved, _)| saved == v))
                    {
                        active.push(id.to_owned());
                    } else {
                        save(&name, None)?;
                    }
                }
            }
            save("active", Some(&owner))?;
            Ok(active)
        })
        .await
        .map_err(|_| ERROR.to_string())?
    }

    /// Reads or replaces the saved Carbon login.
    #[tauri::command]
    pub async fn cloud_session(
        endpoint: String,
        write: bool,
        token: Option<String>,
    ) -> Result<Option<String>, String> {
        let place = write.then(|| super::WRITES.place());
        let name = super::session_name(&endpoint).await.ok_or(ERROR)?;
        let slot = subscription_slot().await?;
        tokio::task::spawn_blocking(move || {
            if let Some(place) = place {
                super::WRITES.run(place, || {
                    save(&slot, None)?;
                    save(&name, token.as_deref())
                })?;
                Ok(None)
            } else {
                load(&name)
            }
        })
        .await
        .map_err(|_| ERROR.to_string())?
    }

    /// GitHub's device endpoints require a native client. Only the public app id is bundled.
    #[tauri::command]
    pub async fn github_device_login(
        client_id: String,
        device: Option<String>,
    ) -> Result<serde_json::Value, String> {
        use serde_json::json;
        let (url, body) = match device {
            None => (
                "https://github.com/login/device/code",
                json!({"client_id":client_id}),
            ),
            Some(code) => (
                "https://github.com/login/oauth/access_token",
                json!({"client_id":client_id, "device_code":code, "grant_type":"urn:ietf:params:oauth:grant-type:device_code"}),
            ),
        };
        crate::http()
            .post(url)
            .header("Accept", "application/json")
            .json(&body)
            .timeout(std::time::Duration::from_secs(15))
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|_| "Couldn’t reach GitHub.")?
            .json()
            .await
            .map_err(|_| "Couldn’t read GitHub’s response.".into())
    }
}

#[cfg(all(feature = "desktop", target_os = "macos"))]
pub(crate) use mac::*;

#[cfg(all(feature = "desktop", not(target_os = "macos")))]
mod system {
    use super::SERVICE;
    use keyring::{Entry, Error};
    use std::time::Duration;

    const ERROR: &str = "Couldn’t access this computer’s saved logins.";
    /// A locked Linux keyring asks in a dialog that may never be answered, and the app shows nothing until this returns.
    const WAIT: Duration = Duration::from_secs(30);

    fn read(name: &str) -> Result<Option<String>, Error> {
        match Entry::new(SERVICE, name)?.get_password() {
            Ok(token) => Ok(Some(token)),
            Err(Error::NoEntry) => Ok(None),
            Err(e) => Err(e),
        }
    }

    fn replace(name: &str, token: Option<&str>) -> Result<(), Error> {
        let entry = Entry::new(SERVICE, name)?;
        match token {
            Some(token) => entry.set_password(token),
            None => match entry.delete_credential() {
                Err(Error::NoEntry) => Ok(()),
                done => done,
            },
        }
    }

    /// Reads or replaces the saved Carbon login.
    #[tauri::command]
    pub async fn cloud_session(
        endpoint: String,
        write: bool,
        token: Option<String>,
    ) -> Result<Option<String>, String> {
        let place = write.then(|| super::WRITES.place());
        let name = super::session_name(&endpoint).await.ok_or(ERROR)?;
        let work = tokio::task::spawn_blocking(move || {
            if let Some(place) = place {
                super::WRITES
                    .run(place, || replace(&name, token.as_deref()))
                    .map(|()| None)
            } else {
                read(&name)
            }
        });
        match tokio::time::timeout(WAIT, work).await {
            Ok(Ok(Ok(found))) => Ok(found),
            _ => Err(ERROR.into()),
        }
    }

    #[cfg(all(test, windows))]
    #[test]
    fn a_login_is_kept_until_it_is_removed() {
        let name = format!("test/{}", uuid::Uuid::new_v4());
        assert_eq!(read(&name).unwrap(), None);
        replace(&name, Some("fixture")).unwrap();
        assert_eq!(read(&name).unwrap().as_deref(), Some("fixture"));
        replace(&name, None).unwrap();
        replace(&name, None).unwrap();
        assert_eq!(read(&name).unwrap(), None);
    }
}

#[cfg(all(feature = "desktop", not(target_os = "macos")))]
pub(crate) use system::*;

/// Keep Models in sync with the credentials used for new sessions.
pub(crate) async fn connected(harness: Harness) -> Vec<&'static str> {
    #[cfg(all(feature = "desktop", target_os = "macos", not(test)))]
    {
        if harness == Harness::ClaudeCode && mac::claude_subscription().await.is_some() {
            return vec!["claude_subscription"];
        }
        let mut providers = Vec::new();
        for &(provider, _) in bindings(Some(harness)) {
            if mac::key(provider).await.is_some() {
                providers.push(provider);
            }
        }
        providers
    }
    #[cfg(not(all(feature = "desktop", target_os = "macos", not(test))))]
    {
        let _ = harness;
        Vec::new()
    }
}

/// Apply only the credentials for this process. A remote server cannot request Mac keys.
pub(crate) async fn configure(command: &mut Command, harness: Option<Harness>) {
    #[cfg(all(feature = "desktop", target_os = "macos", not(test)))]
    if harness == Some(Harness::ClaudeCode) {
        if let Some(token) = mac::claude_subscription().await {
            command
                .env_remove("ANTHROPIC_API_KEY")
                .env_remove("ANTHROPIC_AUTH_TOKEN");
            command.env("CLAUDE_CODE_OAUTH_TOKEN", token.as_str());
            return;
        }
    }
    #[cfg(all(feature = "desktop", target_os = "macos", not(test)))]
    for &(provider, name) in bindings(harness) {
        if let Some(key) = mac::key(provider).await {
            if harness == Some(Harness::Codex) {
                command.args([
                    "-c",
                    "model_provider=\"carbon\"",
                    "-c",
                    "model_providers.carbon.name=\"Carbon\"",
                    "-c",
                    "model_providers.carbon.base_url=\"https://api.openai.com/v1\"",
                    "-c",
                    "model_providers.carbon.env_key=\"OPENAI_API_KEY\"",
                    "-c",
                    "model_providers.carbon.wire_api=\"responses\"",
                ]);
            }
            command.env(name, key.as_str());
        }
    }
    #[cfg(not(all(feature = "desktop", target_os = "macos", not(test))))]
    let _ = (command, harness);
}

#[cfg(any(test, all(feature = "desktop", target_os = "macos")))]
fn bindings(harness: Option<Harness>) -> &'static [(&'static str, &'static str)] {
    match harness {
        Some(Harness::ClaudeCode) => &[("anthropic", "ANTHROPIC_API_KEY")],
        Some(Harness::Codex) => &[("openai", "OPENAI_API_KEY")],
        Some(Harness::Grok) => &[("xai", "XAI_API_KEY")],
        Some(Harness::Vibe) => &[("mistral", "MISTRAL_API_KEY")],
        Some(Harness::Fx) => &[("vercel", "AI_GATEWAY_API_KEY")],
        Some(Harness::Pi) => &[
            ("anthropic", "ANTHROPIC_API_KEY"),
            ("openai", "OPENAI_API_KEY"),
        ],
        None => &[("github", "GH_TOKEN")],
        _ => &[],
    }
}

#[test]
fn github_credentials_are_only_for_gh() {
    assert_eq!(bindings(None), &[("github", "GH_TOKEN")]);
    for harness in Harness::ALL {
        let keys = bindings(Some(harness));
        assert!(!keys.is_empty());
        assert!(keys.iter().all(|(provider, _)| *provider != "github"));
    }
}
