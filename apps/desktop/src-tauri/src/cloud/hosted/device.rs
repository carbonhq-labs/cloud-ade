use super::{codex_label, subscription};
use crate::{binpath, harness, local_servers::ProcessTree};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::Permissions;
use std::future::Future;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::sync::oneshot;
use tokio::time::{timeout, Instant};
use uuid::Uuid;
use zeroize::Zeroizing;

const URL: &str = "https://auth.openai.com/codex/device";
const FAILED: &str = "Couldn’t start device sign-in. Update Codex and try again.";
const EXPIRED: &str = "This sign-in ended. Start it again.";
pub(super) const LIFETIME: Duration = Duration::from_secs(15 * 60);

pub(super) struct Account {
    pin: String,
    label: String,
    auth: Zeroizing<String>,
}

impl Account {
    pub(super) fn new(label: String, auth: &Value) -> Self {
        Self {
            pin: format!("device:{}", Uuid::new_v4()),
            label,
            auth: Zeroizing::new(auth.to_string()),
        }
    }
}

struct Login {
    provider: &'static str,
    owner: String,
    workspace: String,
    expires: Instant,
    account: Option<Account>,
    answer: Option<oneshot::Sender<String>>,
    _cancel: oneshot::Sender<()>,
}

const HOME_PREFIX: &str = "carbon-sign-in-";
static RUNNING: AtomicUsize = AtomicUsize::new(0);

/// Counts one sign-in until its CLI is gone and its home deleted.
struct Running;

impl Running {
    fn enter() -> Self {
        RUNNING.fetch_add(1, Ordering::SeqCst);
        Self
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        RUNNING.fetch_sub(1, Ordering::SeqCst);
    }
}

static LOGINS: LazyLock<Mutex<HashMap<String, Login>>> = LazyLock::new(Default::default);

pub(super) fn poll(id: &str) -> Result<Option<Value>, String> {
    let logins = LOGINS.lock().map_err(|_| EXPIRED)?;
    let login = logins
        .get(id)
        .filter(|l| l.expires > Instant::now())
        .ok_or(EXPIRED)?;
    Ok(login
        .account
        .as_ref()
        .map(|a| json!({"pin":a.pin,"label":a.label})))
}

pub(super) fn cancel(id: &str) {
    if let Ok(mut logins) = LOGINS.lock() {
        logins.remove(id);
    }
}

/// Ends every sign-in before the app exits, which skips destructors and would leave a CLI
/// running that could still write a credential into its home.
pub(super) fn stop_all() {
    if let Ok(mut logins) = LOGINS.lock() {
        logins.clear();
    }
    let deadline = std::time::Instant::now() + Duration::from_secs(1);
    while RUNNING.load(Ordering::SeqCst) > 0 && std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// The throwaway home one sign-in runs in.
pub(super) fn home() -> Option<tempfile::TempDir> {
    tempfile::Builder::new()
        .prefix(HOME_PREFIX)
        .permissions(Permissions::from_mode(0o700))
        .tempdir()
        .ok()
}

/// Deletes homes a crash left behind. One younger than a sign-in lasts may be another Carbon's.
pub(super) fn sweep(dir: &Path, older_than: Duration) {
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let ours = entry.file_name().to_string_lossy().starts_with(HOME_PREFIX);
        let Some(meta) = entry.metadata().ok().filter(|m| ours && m.is_dir()) else { continue };
        if meta.modified().ok().and_then(|at| at.elapsed().ok()).is_some_and(|age| age >= older_than) {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

/// Hands over the code a sign-in page gave the reader. Each sign-in takes one.
pub(super) fn answer(id: &str, code: String) -> Result<(), String> {
    let mut logins = LOGINS.lock().map_err(|_| EXPIRED)?;
    let sender = logins.get_mut(id).and_then(|l| l.answer.take());
    sender.ok_or(EXPIRED)?.send(code).map_err(|_| EXPIRED.into())
}

/// A pin is valid for one connection, Carbon account and workspace, even across drawer switches.
pub(super) fn checked(provider: &str, pin: &str, owner: &str, workspace: &str) -> Option<(String, Value)> {
    let logins = LOGINS.lock().ok()?;
    let (id, login) = logins.iter().find(|(_, l)| {
        l.provider == provider
            && l.owner == owner
            && l.workspace == workspace
            && l.expires > Instant::now()
            && l.account.as_ref().is_some_and(|a| a.pin == pin)
    })?;
    let value = serde_json::from_str(&login.account.as_ref()?.auth).ok()?;
    Some((id.clone(), value))
}

fn account(bytes: &[u8]) -> Option<Account> {
    let mut auth: Value = serde_json::from_slice(bytes).ok()?;
    if auth["tokens"]["refresh_token"].is_string() {
        auth["tokens"]["refresh_token"] = json!("");
    }
    let value = subscription(&auth)?;
    Some(Account::new(codex_label(&value)?, &value))
}

pub(super) async fn start(
    bin: PathBuf,
    codex_home: PathBuf,
    owner: String,
    workspace: String,
) -> Result<Value, String> {
    if !bin.is_absolute() || !codex_home.is_absolute() || owner.is_empty() || workspace.is_empty() {
        return Err(FAILED.into());
    }
    let (id, code) = begin("chatgpt", owner, workspace, |tx, _| {
        authorize(bin, codex_home, tx)
    })
    .await
    .ok_or(FAILED)?;
    Ok(json!({"id":id, "userCode":code, "verificationUri":URL}))
}

/// Runs one sign-in until it is saved, cancelled or expires, and answers with its id and what to show the reader.
pub(super) async fn begin<P, F>(
    provider: &'static str,
    owner: String,
    workspace: String,
    authorize: impl FnOnce(oneshot::Sender<P>, oneshot::Receiver<String>) -> F,
) -> Option<(String, P)>
where
    F: Future<Output = Option<Account>> + Send + 'static,
{
    let id = Uuid::new_v4().to_string();
    let (tx, rx) = oneshot::channel();
    let (cancelled, mut stop) = oneshot::channel();
    let (answer, answered) = oneshot::channel();
    let work = authorize(tx, answered);
    let expires = Instant::now() + LIFETIME;
    LOGINS.lock().ok()?.insert(
        id.clone(),
        Login {
            provider,
            owner,
            workspace,
            expires,
            account: None,
            answer: Some(answer),
            _cancel: cancelled,
        },
    );
    let key = id.clone();
    let running = Running::enter();
    tokio::spawn(async move {
        let _running = running;
        let run = async {
            if let Some(account) = work.await {
                if let Ok(mut logins) = LOGINS.lock() {
                    if let Some(login) = logins.get_mut(&key) {
                        login.account = Some(account);
                    }
                }
                std::future::pending::<()>().await;
            }
        };
        tokio::select! {
            _ = &mut stop => {},
            _ = tokio::time::sleep_until(expires) => {},
            _ = run => {}
        }
        cancel(&key);
    });
    let Ok(Ok(prompt)) = timeout(Duration::from_secs(30), rx).await else {
        cancel(&id);
        return None;
    };
    Some((id, prompt))
}

/// Keep project hooks out of sign-in. Codex stores the result in its normal local account store.
async fn authorize(
    bin: PathBuf,
    codex_home: PathBuf,
    prompt: oneshot::Sender<String>,
) -> Option<Account> {
    let home = home()?;
    let mut command = binpath::command(&bin);
    command
        .env_clear()
        .env("PATH", harness::agent_path(&bin))
        .env("HOME", home.path())
        .env("CODEX_HOME", &codex_home)
        .current_dir(home.path())
        .arg("app-server")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let (mut child, _group) = ProcessTree::spawn(&mut command).ok()?;
    let mut input = child.stdin.take()?;
    let mut lines = BufReader::new(child.stdout.take()?.take(1024 * 1024)).lines();
    let init = json!({"id":1,"method":"initialize","params":{
        "clientInfo":{"name":"carbon","title":"Carbon","version":env!("CARGO_PKG_VERSION")},
        "capabilities":{"experimentalApi":true}
    }});
    input.write_all(format!("{init}\n").as_bytes()).await.ok()?;
    let mut prompt = Some(prompt);
    let mut login = None;
    let previous = tokio::fs::read(codex_home.join("auth.json"))
        .await
        .ok()
        .map(Zeroizing::new);
    while let Some(line) = lines.next_line().await.ok()? {
        let msg: Value = serde_json::from_str(&line).ok()?;
        if msg["id"] == 1 {
            if !msg["result"].is_object() {
                return None;
            }
            let ready = json!({"method":"initialized", "params":{}});
            let request = json!({"id":2,"method":"account/login/start","params":{"type":"chatgptDeviceCode"}});
            input
                .write_all(format!("{ready}\n{request}\n").as_bytes())
                .await
                .ok()?;
        } else if msg["id"] == 2 {
            let response = &msg["result"];
            let code = response["userCode"].as_str()?;
            if response["type"] != "chatgptDeviceCode"
                || response["verificationUrl"] != URL
                || !(6..=24).contains(&code.len())
                || !code.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
            {
                return None;
            }
            login = Some(
                response["loginId"]
                    .as_str()
                    .filter(|id| !id.is_empty())?
                    .to_owned(),
            );
            prompt.take()?.send(code.to_owned()).ok()?;
        } else if msg["method"] == "account/login/completed" {
            let params = &msg["params"];
            if params["loginId"] != login.as_ref()?.as_str() || params["success"] != true {
                return None;
            }
            let bytes = Zeroizing::new(tokio::fs::read(codex_home.join("auth.json")).await.ok()?);
            if previous.as_ref() == Some(&bytes) {
                return None;
            }
            return account(&bytes);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    use std::fs;

    fn fake(dir: &tempfile::TempDir, url: &str, finish: bool) -> PathBuf {
        let path = dir.path().join("fake");
        let claims = json!({"email":"test@example.invalid", "exp":chrono::Utc::now().timestamp()+3600,
            "https://api.openai.com/auth":{"chatgpt_account_id":"acct"}});
        let jwt = format!("h.{}.s", URL_SAFE_NO_PAD.encode(claims.to_string()));
        let auth = json!({"auth_mode":"chatgpt","last_refresh":"2026-01-01T00:00:00Z",
            "tokens":{"id_token":jwt,"access_token":jwt,"refresh_token":"never","account_id":"acct"}});
        let response = json!({"id":2,"result":{"type":"chatgptDeviceCode","userCode":"ABCD-12345",
            "verificationUrl":url,"loginId":"login"}});
        let script = format!(
            r#"#!/bin/sh
set -eu
[ "$1" = app-server ] && [ "$#" = 1 ] || exit 1
[ "$HOME" != "$CODEX_HOME" ] && [ ! -e "$HOME/auth.json" ] || exit 1
echo "$HOME" > "$0.home"
read -r init
echo '{{"id":1,"result":{{}}}}'
read -r initialized
read -r request
case "$request" in *chatgptDeviceCode*) ;; *) exit 1;; esac
echo '{response}'
if [ "{finish}" = false ]; then read -r wait; fi
echo '{auth}' > "$CODEX_HOME/auth.json"
echo '{{"method":"account/login/completed","params":{{"loginId":"login","success":true}}}}'
read -r wait
"#
        );
        fs::write(&path, script).unwrap();
        fs::set_permissions(&path, Permissions::from_mode(0o700)).unwrap();
        path
    }

    async fn removed(dir: &tempfile::TempDir) {
        let home = fs::read_to_string(dir.path().join("fake.home")).unwrap();
        timeout(Duration::from_secs(3), async {
            while std::path::Path::new(home.trim()).exists() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn device_pin_stays_scoped_and_never_carries_the_refresh_token() {
        let dir = tempfile::tempdir().unwrap();
        let reply = start(
            fake(&dir, URL, true),
            dir.path().to_owned(),
            "owner".into(),
            "workspace".into(),
        )
        .await
        .unwrap();
        assert_eq!(reply["verificationUri"], URL);
        assert_eq!(reply["userCode"], "ABCD-12345");
        let id = reply["id"].as_str().unwrap();
        removed(&dir).await;
        let local: Value =
            serde_json::from_slice(&fs::read(dir.path().join("auth.json")).unwrap()).unwrap();
        assert_eq!(local["tokens"]["refresh_token"], "never");
        let result = poll(id).unwrap().unwrap();
        let pin = result["pin"].as_str().unwrap();
        assert_eq!(result, json!({"pin":pin,"label":"test@example.invalid"}));
        assert!(checked("grok_subscription", pin, "owner", "workspace").is_none());
        assert!(checked("chatgpt", pin, "other", "workspace").is_none());
        assert!(checked("chatgpt", pin, "owner", "other").is_none());
        let (_, auth) = checked("chatgpt", pin, "owner", "workspace").unwrap();
        assert_eq!(auth["tokens"]["refresh_token"], "");
        cancel(id);
        assert!(checked("chatgpt", pin, "owner", "workspace").is_none());
    }

    #[tokio::test]
    async fn cancelling_a_pending_login_removes_the_isolated_home() {
        let dir = tempfile::tempdir().unwrap();
        let reply = start(
            fake(&dir, URL, false),
            dir.path().to_owned(),
            "owner".into(),
            "workspace".into(),
        )
        .await
        .unwrap();
        let id = reply["id"].as_str().unwrap();
        assert_eq!(poll(id).unwrap(), None);
        cancel(id);
        assert!(poll(id).is_err());
        removed(&dir).await;
    }

    #[test]
    fn sweeps_only_old_homes_of_its_own() {
        let dir = tempfile::tempdir().unwrap();
        let (old, other) = (dir.path().join("carbon-sign-in-a"), dir.path().join("other"));
        fs::create_dir(&old).unwrap();
        fs::write(old.join("auth.json"), "secret").unwrap();
        fs::create_dir(&other).unwrap();
        sweep(dir.path(), LIFETIME);
        assert!(old.exists());
        sweep(dir.path(), Duration::ZERO);
        assert!(!old.exists() && other.exists());
    }

    #[tokio::test]
    async fn an_unanswered_code_expires_and_releases_the_login_directory() {
        let dir = tempfile::tempdir().unwrap();
        let reply = start(
            fake(&dir, URL, false),
            dir.path().to_owned(),
            "owner".into(),
            "workspace".into(),
        )
        .await
        .unwrap();
        let id = reply["id"].as_str().unwrap();
        tokio::time::pause();
        tokio::time::advance(LIFETIME + Duration::from_secs(1)).await;
        tokio::time::resume();
        assert!(poll(id).is_err());
        removed(&dir).await;
    }

    #[tokio::test]
    async fn rejects_an_untrusted_device_url() {
        let dir = tempfile::tempdir().unwrap();
        let bin = fake(
            &dir,
            "https://auth.openai.com/codex/device?redirect=evil",
            false,
        );
        assert_eq!(
            start(
                bin,
                dir.path().to_owned(),
                "owner".into(),
                "workspace".into()
            )
            .await
            .unwrap_err(),
            FAILED
        );
        removed(&dir).await;
    }
}
