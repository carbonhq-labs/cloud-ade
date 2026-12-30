//! Browser sign-ins made for Cloud alone. Each runs the agent's own CLI in a throwaway home, so the
//! Mac's sign-in is never read or replaced, and the two never refresh each other's token away.

use super::device::{self, Account};
use crate::{binpath, harness, local_servers::ProcessTree};
use serde_json::{json, Map, Value};
use std::fs::Permissions;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::sync::oneshot;

const MAX_FILE: u64 = 16 * 1024;

#[derive(Clone, Copy)]
enum Agent {
    Grok,
    Antigravity,
}

struct Prompt {
    url: String,
    code: Option<String>,
}

impl Agent {
    fn args(self) -> &'static [&'static str] {
        match self {
            Agent::Grok => &["login", "--device-auth"],
            Agent::Antigravity => &["acp", "--login"],
        }
    }

    /// Reads the CLI's output for what the reader needs, and only ever a page of the vendor's own.
    fn prompt(self, line: &str, url: &mut Option<String>) -> Option<Prompt> {
        let line = line.trim();
        let hosts: &[&str] = match self {
            Agent::Grok => &["accounts.x.ai", "auth.x.ai"],
            Agent::Antigravity => &["accounts.google.com"],
        };
        if let Ok(page) = reqwest::Url::parse(line) {
            let known = page.scheme() == "https"
                && page.username().is_empty()
                && page.port().is_none()
                && page.host_str().is_some_and(|h| hosts.contains(&h));
            *url = known.then(|| line.to_owned());
            return match self {
                Agent::Grok => None,
                Agent::Antigravity => url.take().map(|url| Prompt { url, code: None }),
            };
        }
        let code = (6..=24).contains(&line.len())
            && line.bytes().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'-');
        (matches!(self, Agent::Grok) && code)
            .then(|| url.take())
            .flatten()
            .map(|url| Prompt { url, code: Some(line.to_owned()) })
    }

    fn account(self, home: &Path) -> Option<Account> {
        match self {
            Agent::Grok => grok(&serde_json::from_str(&read(&home.join(".grok/auth.json"))?).ok()?),
            Agent::Antigravity => antigravity(&home.join(".gemini/antigravity-cli")),
        }
    }
}

fn read(path: &Path) -> Option<String> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    (meta.is_file() && meta.len() <= MAX_FILE).then(|| std::fs::read_to_string(path).ok())?
}

/// Cloud renews this itself, so the access token and the profile beside it stay behind.
fn grok(auth: &Value) -> Option<Account> {
    let entry = auth
        .as_object()?
        .values()
        .find(|e| e["oidc_issuer"] == "https://auth.x.ai" && e["refresh_token"].is_string())?;
    let mut login = Map::new();
    for (name, from) in [
        ("refresh_token", "refresh_token"),
        ("client_id", "oidc_client_id"),
        ("principal_type", "principal_type"),
        ("principal_id", "principal_id"),
    ] {
        if let Some(value) = entry[from].as_str() {
            login.insert(name.into(), value.into());
        }
    }
    login.get("client_id")?;
    let label = entry["email"].as_str().unwrap_or("Grok account");
    Some(Account::new(label.into(), &Value::String(Value::Object(login).to_string())))
}

fn antigravity(dir: &Path) -> Option<Account> {
    let mut files = Map::new();
    for entry in std::fs::read_dir(dir).ok()?.flatten() {
        let Ok(name) = entry.file_name().into_string() else { continue };
        if name.starts_with("antigravity-oauth") || name.starts_with("antigravity-unified") {
            files.insert(name, read(&entry.path())?.into());
        }
    }
    files.keys().find(|name| name.starts_with("antigravity-oauth-token"))?;
    Some(Account::new("Google account".into(), &Value::String(Value::Object(files).to_string())))
}

/// Starts one sign-in and answers with the page to open, and the code to compare or whether one comes back.
pub(super) async fn start(provider: &str, owner: String, workspace: String) -> Result<Value, String> {
    let (provider, agent, bin, name) = match provider {
        "grok_subscription" => ("grok_subscription", Agent::Grok, Some(binpath::grok().await), "Grok Build"),
        "antigravity" => {
            // The reader may have installed it a moment ago, after being told to.
            binpath::forget_acp_agents();
            let bin = match binpath::resolve_acp_agent("agy", None).await {
                Some(bin) => Some(bin),
                None => binpath::resolve_acp_agent("antigravity", None).await,
            };
            ("antigravity", Agent::Antigravity, bin, "the Antigravity CLI")
        }
        _ => return Err("This agent has no Cloud sign-in.".into()),
    };
    let bin = bin
        .filter(|b| b.is_absolute())
        .ok_or_else(|| format!("Install {name} on this Mac, then try again."))?;
    begin(provider, agent, bin, owner, workspace)
        .await
        .ok_or_else(|| format!("Couldn’t start sign-in. Update {name} and try again."))
}

async fn begin(provider: &'static str, agent: Agent, bin: PathBuf, owner: String, workspace: String) -> Option<Value> {
    let (id, prompt) = device::begin(provider, owner, workspace, |tx, answer| {
        authorize(agent, bin, tx, answer)
    })
    .await?;
    Some(json!({"id":id, "url":prompt.url, "code":prompt.code}))
}

async fn authorize(
    agent: Agent,
    bin: PathBuf,
    prompt: oneshot::Sender<Prompt>,
    answer: oneshot::Receiver<String>,
) -> Option<Account> {
    let home = tempfile::Builder::new()
        .permissions(Permissions::from_mode(0o700))
        .tempdir()
        .ok()?;
    let mut command = binpath::command(&bin);
    command
        .env_clear()
        .env("PATH", harness::agent_path(&bin))
        .env("HOME", home.path())
        // Without these a Mac's keychain takes the token, where another sign-in may already be.
        .env("AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "1")
        .env("AGY_ACP_FORCE_FILE_STORAGE", "1")
        .current_dir(home.path())
        .args(agent.args())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let (mut child, _group) = ProcessTree::spawn(&mut command).ok()?;
    let mut input = child.stdin.take()?;
    let mut out = BufReader::new(child.stdout.take()?.take(1024 * 1024)).lines();
    let mut err = BufReader::new(child.stderr.take()?.take(1024 * 1024)).lines();
    let (mut prompt, mut answer) = (Some(prompt), Some(answer));
    let (mut out_open, mut err_open, mut url) = (true, true, None);
    while out_open || err_open {
        let line = tokio::select! {
            line = out.next_line(), if out_open => line.ok().flatten().or_else(|| { out_open = false; None }),
            line = err.next_line(), if err_open => line.ok().flatten().or_else(|| { err_open = false; None }),
            code = async { answer.as_mut().unwrap().await }, if answer.is_some() => {
                answer = None;
                input.write_all(format!("{}\n", code.ok()?).as_bytes()).await.ok()?;
                continue;
            }
        };
        if let Some(found) = line.filter(|_| prompt.is_some()).and_then(|l| agent.prompt(&l, &mut url)) {
            prompt.take()?.send(found).ok()?;
        }
    }
    // A sign-in that finished without showing its page is not one the reader approved here.
    (child.wait().await.ok()?.success() && prompt.is_none())
        .then(|| agent.account(home.path()))
        .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::Duration;

    fn fake(dir: &tempfile::TempDir, script: &str) -> PathBuf {
        let path = dir.path().join("fake");
        fs::write(&path, format!("#!/bin/sh\nset -eu\necho \"$HOME\" > \"$0.home\"\n{script}\n")).unwrap();
        fs::set_permissions(&path, Permissions::from_mode(0o700)).unwrap();
        path
    }

    async fn settled(id: &str) -> Result<Value, String> {
        for _ in 0..300 {
            if let Some(account) = device::poll(id)? {
                return Ok(account);
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        Err("never settled".into())
    }

    async fn go(dir: &tempfile::TempDir, agent: Agent, script: &str) -> Option<Value> {
        let provider = if matches!(agent, Agent::Grok) { "grok_subscription" } else { "antigravity" };
        begin(provider, agent, fake(dir, script), "owner".into(), "workspace".into()).await
    }

    #[tokio::test]
    async fn grok_keeps_only_what_cloud_renews_with() {
        let dir = tempfile::tempdir().unwrap();
        let script = r#"[ "$*" = "login --device-auth" ] || exit 1
printf 'To sign in, open this URL in your browser:\n\n  https://accounts.x.ai/device?user_code=ABCD-1234\n\n' >&2
printf 'Confirm this code in your browser:\n\n  ABCD-1234\n\nWaiting for authorization...\n' >&2
mkdir -p "$HOME/.grok"
echo '{"one":{"oidc_issuer":"https://auth.x.ai","oidc_client_id":"client","refresh_token":"renew","key":"access","email":"test@example.invalid","principal_type":"User","principal_id":"p1"}}' > "$HOME/.grok/auth.json""#;
        let login = go(&dir, Agent::Grok, script).await.unwrap();
        assert_eq!(login["url"], "https://accounts.x.ai/device?user_code=ABCD-1234");
        assert_eq!(login["code"], "ABCD-1234");
        let id = login["id"].as_str().unwrap();
        let account = settled(id).await.unwrap();
        assert_eq!(account["label"], "test@example.invalid");
        let pin = account["pin"].as_str().unwrap();
        assert!(device::checked("antigravity", pin, "owner", "workspace").is_none());
        let (_, saved) = device::checked("grok_subscription", pin, "owner", "workspace").unwrap();
        let saved: Value = serde_json::from_str(saved.as_str().unwrap()).unwrap();
        assert_eq!(saved, json!({"refresh_token":"renew","client_id":"client","principal_type":"User","principal_id":"p1"}));
        let home = fs::read_to_string(dir.path().join("fake.home")).unwrap();
        assert!(!Path::new(home.trim()).exists());
        device::cancel(id);
    }

    #[tokio::test]
    async fn antigravity_takes_the_pasted_code() {
        let dir = tempfile::tempdir().unwrap();
        let script = r#"[ "$*" = "acp --login" ] && [ "$AGY_CLI_FORCE_FILE_TOKEN_STORAGE" = 1 ] || exit 1
printf 'Open this link:\n\n  https://accounts.google.com/o/oauth2/auth?state=x\n\nThen paste the code:\n'
read -r code
[ "$code" = "4/code" ] || exit 1
mkdir -p "$HOME/.gemini/antigravity-cli"
cd "$HOME/.gemini/antigravity-cli"
echo '{"token":{"refresh_token":"r"}}' > antigravity-oauth-token
echo other > installation_id"#;
        let login = go(&dir, Agent::Antigravity, script).await.unwrap();
        assert_eq!(login["code"], Value::Null);
        let id = login["id"].as_str().unwrap();
        assert_eq!(device::poll(id).unwrap(), None);
        device::answer(id, "4/code".into()).unwrap();
        let account = settled(id).await.unwrap();
        let (_, saved) = device::checked("antigravity", account["pin"].as_str().unwrap(), "owner", "workspace").unwrap();
        let saved: Value = serde_json::from_str(saved.as_str().unwrap()).unwrap();
        assert_eq!(saved, json!({"antigravity-oauth-token":"{\"token\":{\"refresh_token\":\"r\"}}\n"}));
        assert!(device::answer(id, "again".into()).is_err());
        device::cancel(id);
    }

    #[tokio::test]
    async fn a_refused_code_ends_the_sign_in() {
        let dir = tempfile::tempdir().unwrap();
        let script = "echo https://accounts.google.com/o/oauth2/auth\nread -r code\nexit 1";
        let login = go(&dir, Agent::Antigravity, script).await.unwrap();
        let id = login["id"].as_str().unwrap();
        device::answer(id, "wrong".into()).unwrap();
        assert!(settled(id).await.is_err());
    }

    #[tokio::test]
    async fn only_the_vendors_own_page_is_shown() {
        for url in [
            "http://accounts.x.ai/device",
            "https://accounts.x.ai.evil.test/device",
            "https://user@accounts.x.ai/device",
            "https://accounts.google.com/device",
        ] {
            let dir = tempfile::tempdir().unwrap();
            assert!(go(&dir, Agent::Grok, &format!("echo {url}\necho ABCD-1234")).await.is_none(), "{url}");
        }
    }
}
