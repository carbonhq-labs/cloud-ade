use super::{claude, logins};
use crate::provider_connections::{load, mac_cloud_session, save};
use base64::engine::general_purpose::STANDARD;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::Duration;
use zeroize::Zeroizing;

#[path = "hosted/browser.rs"]
mod browser;
#[path = "hosted/device.rs"]
mod device;
#[path = "hosted/thread.rs"]
pub(crate) mod thread;

const RECHECK: &str = "Check your Mac sign-in again.";
const RETRY: &str = "Couldn’t save this connection. Refresh your Cloud account and try again.";

fn subscription(auth: &Value) -> Option<Value> {
    let tokens = &auth["tokens"];
    if auth["auth_mode"] != "chatgpt" || tokens["refresh_token"] != "" {
        return None;
    }
    Some(json!({
        "auth_mode": "chatgpt",
        "tokens": {
            "access_token": tokens["access_token"].as_str()?,
            "id_token": tokens["id_token"].as_str()?,
            "account_id": tokens["account_id"].as_str()?,
            "refresh_token": "",
        },
        "last_refresh": auth["last_refresh"].as_str()?,
    }))
}

async fn login(provider: &str) -> Option<Value> {
    match provider {
        "github" => Some(Value::String(logins::github(true).await?)),
        "chatgpt" => subscription(&logins::codex().await?),
        "pi_keys" => {
            let keys = crate::accounts::pi_cloud_keys();
            (!keys.is_empty()).then(|| Value::String(Value::Object(keys).to_string()))
        }
        "devin" => devin().map(Value::String),
        _ => None,
    }
}

/// Devin keeps one long-lived credential file, the same on every system.
fn devin() -> Option<String> {
    let data = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| Some(std::env::home_dir()?.join(".local/share")))?;
    let file = std::fs::read_to_string(data.join("devin/credentials.toml")).ok()?;
    (file.len() <= 16 * 1024 && file.contains("windsurf_api_key")).then_some(file)
}

/// The providers a set of pi keys covers, which is all the reader needs to recognize it.
fn pi_label(value: &Value) -> Option<String> {
    let keys: Value = serde_json::from_str(value.as_str()?).ok()?;
    let names = [("anthropic", "Anthropic"), ("openai", "OpenAI"), ("xai", "xAI")];
    let held: Vec<_> = names.iter().filter(|(id, _)| keys[id].is_string()).map(|(_, name)| *name).collect();
    Some(held.join(", "))
}

fn revision(value: &Value) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(Zeroizing::new(value.to_string()).as_bytes()))
}

fn client() -> Result<reqwest::Client, String> {
    crate::http();
    reqwest::Client::builder()
        .user_agent("Carbon")
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|_| RETRY.into())
}

fn claims(token: &Value) -> Option<Value> {
    let payload = token.as_str()?.split('.').nth(1)?;
    serde_json::from_slice(&URL_SAFE_NO_PAD.decode(payload).ok()?).ok()
}

fn codex_label(value: &Value) -> Option<String> {
    let tokens = &value["tokens"];
    let identity = claims(&tokens["id_token"])?;
    let access = claims(&tokens["access_token"])?;
    let account = tokens["account_id"].as_str().filter(|s| !s.is_empty())?;
    let auth = "https://api.openai.com/auth";
    if access["exp"].as_i64()? <= chrono::Utc::now().timestamp() + 60
        || access[auth]["chatgpt_account_id"] != account
        || identity[auth]["chatgpt_account_id"] != account
    {
        return None;
    }
    Some(identity["email"].as_str().unwrap_or(account).to_owned())
}

/// Let the local Codex CLI own sign-in and refresh. Cloud gets a reviewed snapshot.
#[tauri::command]
pub async fn start_hosted_codex_login(owner: String, workspace: String) -> Result<Value, String> {
    let home = logins::codex_home().ok_or(RECHECK)?;
    device::start(crate::binpath::codex().await, home, owner, workspace).await
}

/// Signs in to Grok Build or Antigravity apart from the Mac's own sign-in, for Cloud alone.
#[tauri::command]
pub async fn start_hosted_agent_login(provider: String, owner: String, workspace: String) -> Result<Value, String> {
    browser::start(&provider, owner, workspace).await
}

/// Passes on the code the sign-in page showed the reader.
#[tauri::command]
pub fn answer_hosted_login(id: String, code: String) -> Result<(), String> {
    let code = code.trim();
    if code.is_empty() || code.len() > 4096 || !code.bytes().all(|c| c.is_ascii_graphic()) {
        return Err("Paste the whole code from the page.".into());
    }
    device::answer(&id, code.to_owned())
}

/// Only the label and an opaque confirmation pin leave the native process.
#[tauri::command]
pub fn poll_hosted_login(id: String) -> Result<Option<Value>, String> {
    device::poll(&id)
}

/// Closing the drawer discards the pending code or the verified account.
#[tauri::command]
pub fn cancel_hosted_login(id: String) {
    device::cancel(&id);
}

/// Ends every pending sign-in and deletes what its CLI wrote, before the app exits.
pub(crate) fn stop_logins() {
    device::stop_all();
}

/// Deletes sign-in homes a crash or a power cut left behind.
pub(crate) fn sweep_logins() {
    device::sweep(&std::env::temp_dir(), device::LIFETIME);
}

/// Pin the exact sign-in the user reviewed without sending it to the webview.
#[tauri::command]
pub async fn hosted_login(provider: String) -> Option<Value> {
    let value = login(&provider).await?;
    let label = match provider.as_str() {
        "pi_keys" => pi_label(&value)?,
        "devin" => "Devin sign-in on this Mac".into(),
        "chatgpt" => codex_label(&value)?,
        _ => github_label(&value).await?,
    };
    Some(json!({"pin": revision(&value), "label": label}))
}

async fn github_label(value: &Value) -> Option<String> {
    let user = client()
        .ok()?
        .get("https://api.github.com/user")
        .bearer_auth(value.as_str()?)
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .json::<Value>()
        .await
        .ok()?;
    Some(format!("@{}", user["login"].as_str()?))
}

fn origin(endpoint: &str, configured: Option<&str>) -> Result<String, String> {
    let pinned = configured.unwrap_or_default().trim_end_matches('/');
    let url = reqwest::Url::parse(pinned).map_err(|_| RETRY)?;
    if url.scheme() != "https" || url.origin().ascii_serialization() != pinned || endpoint != pinned
    {
        return Err("Use the Cloud address bundled with this build.".into());
    }
    Ok(pinned.to_owned())
}

/// Use the signed-in Mac session and a single-use ticket at the built-in origin.
#[tauri::command]
pub async fn save_hosted_login(
    endpoint: String,
    owner: String,
    workspace: String,
    provider: String,
    previous: Option<String>,
    checked: Option<String>,
    token: Option<String>,
    label: Option<String>,
) -> Result<(), String> {
    let base = origin(&endpoint, option_env!("VITE_CARBON_CLOUD_URL"))?;
    let session = session_for(&base).await?;
    let mut entry = None;
    let mut device_id = None;
    let value = if provider == "claude_subscription" {
        if let Some(token) = token {
            let token = Zeroizing::new(token);
            let name = label.as_deref().unwrap_or("").trim();
            if !token.starts_with("sk-ant-oat")
                || token.len() > 300
                || !token.bytes().all(|c| c.is_ascii_graphic())
                || name.chars().count() > 64
                || name.contains("sk-ant-")
            {
                return Err("Check the setup token and label.".into());
            }
            claude::verify(&token).await?;
            let binding = uuid::Uuid::new_v4().to_string();
            let name = if name.is_empty() {
                "Claude subscription"
            } else {
                name
            };
            entry = Some(json!({"label":name,"token":token.as_str(),"binding":binding}));
            json!(binding)
        } else if previous.is_some() {
            Value::Null
        } else {
            return Err(RECHECK.into());
        }
    } else {
        if !matches!(provider.as_str(), "github" | "chatgpt" | "grok_subscription" | "pi_keys" | "antigravity" | "devin") || token.is_some() {
            return Err(RECHECK.into());
        }
        match checked {
            Some(pin) if pin.starts_with("device:") => {
                let (id, value) = device::checked(&provider, &pin, &owner, &workspace).ok_or(RECHECK)?;
                // Codex signs in as the Mac's own account, which may have changed since. The others exist here alone.
                if provider == "chatgpt" && (codex_label(&value).is_none() || login(&provider).await.as_ref() != Some(&value)) {
                    return Err(RECHECK.into());
                }
                device_id = Some(id);
                value
            }
            Some(pin) => login(&provider)
                .await
                .filter(|v| revision(v) == pin)
                .ok_or(RECHECK)?,
            None if previous.is_some() => Value::Null,
            None => return Err(RECHECK.into()),
        }
    };
    let client = client()?;
    let ticket = client
        .post(format!("{base}/onboarding/setup"))
        .bearer_auth(session.as_str())
        .json(&json!({"workspace":workspace}))
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|_| RETRY)?
        .json::<Value>()
        .await
        .map_err(|_| RETRY)?;
    let body = json!({"connection":provider, "owner":owner, "workspace":workspace, "previous":previous, "value":value});
    let result = client
        .post(format!("{base}/provision"))
        .bearer_auth(ticket["ticket"].as_str().ok_or(RETRY)?)
        .json(&body)
        .send()
        .await
        .map_err(|_| RETRY)?;
    match result.status().as_u16() {
        200 if provider == "claude_subscription" => {
            let entry = if let Some(mut data) = entry {
                let response = result.json::<Value>().await.map_err(|_| RETRY)?;
                data["version"] = json!(response["version"].as_str().ok_or(RETRY)?);
                Some(Zeroizing::new(data.to_string()))
            } else {
                None
            };
            let key = account(&base, &owner);
            tokio::task::spawn_blocking(move || save(&key, entry.as_ref().map(|s| s.as_str())))
                .await
                .map_err(|_| RETRY)?
        }
        200 => {
            if let Some(id) = device_id {
                device::cancel(&id);
            }
            Ok(())
        }
        // It names the key a provider turned down, which nothing on this Mac can know.
        400 if provider == "pi_keys" => {
            let reason = result.json::<Value>().await.unwrap_or_default();
            Err(reason["message"].as_str().filter(|m| m.len() < 150).unwrap_or("Check the API keys saved in pi.").into())
        }
        400 if !matches!(provider.as_str(), "github" | "chatgpt" | "claude_subscription") => {
            Err("Cloud couldn’t use this sign-in. Sign in again and retry.".into())
        }
        400 => Err("Sign in again in Terminal and check your account.".into()),
        409 => Err("Your connection changed. Refresh and check your sign-in again.".into()),
        _ => Err(RETRY.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_pinned_https_origin_can_receive_logins() {
        let base = "https://cloud.example.org";
        assert!(origin(base, Some(base)).is_ok());
        assert!(origin(base, None).is_err());
        assert!(origin("https://cloud.example.org.evil.test", Some(base)).is_err());
        for url in [
            "http://localhost",
            "https://user@cloud.example.org",
            "https://cloud.example.org/setup",
        ] {
            assert!(origin(url, Some(url)).is_err());
        }
    }

    #[test]
    fn only_the_guest_can_open_the_envelope() {
        let private = tempfile::NamedTempFile::new().unwrap();
        let openssl = || Command::new("/usr/bin/openssl");
        assert!(openssl()
            .args(["genrsa", "-out"])
            .arg(private.path())
            .arg("3072")
            .stderr(Stdio::null())
            .status()
            .unwrap()
            .success());
        let public = openssl()
            .args(["rsa", "-pubout", "-in"])
            .arg(private.path())
            .output()
            .unwrap();
        let key = String::from_utf8(public.stdout).unwrap();
        let token = "test-login";
        let envelope = seal(&key, token).unwrap();
        assert_eq!(envelope.len(), 512);
        let mut encrypted = tempfile::NamedTempFile::new().unwrap();
        encrypted
            .write_all(&STANDARD.decode(envelope).unwrap())
            .unwrap();
        let result = openssl()
            .args(["pkeyutl", "-decrypt", "-inkey"])
            .arg(private.path())
            .arg("-in")
            .arg(encrypted.path())
            .args([
                "-pkeyopt",
                "rsa_padding_mode:oaep",
                "-pkeyopt",
                "rsa_oaep_md:sha256",
            ])
            .output()
            .unwrap();
        assert!(result.status.success());
        assert_eq!(result.stdout, token.as_bytes());
        assert!(seal("invalid", token).is_err());
    }

    #[test]
    fn local_claude_requires_the_current_subscription() {
        let saved = json!({"version":"first","token":"test-login"});
        assert!(bound_token(saved.clone(), "replacement").is_none());
        assert!(bound_token(json!({"version":"first"}), "first").is_none());
        assert_eq!(bound_token(saved, "first").unwrap().as_str(), "test-login");
    }

    #[test]
    fn only_the_checked_subscription_can_travel() {
        let mut auth = json!({"auth_mode":"chatgpt","OPENAI_API_KEY":"ignored","last_refresh":"time",
            "tokens":{"account_id":"a","access_token":"one","id_token":"two","refresh_token":""}});
        let first = subscription(&auth).unwrap();
        assert!(first.get("OPENAI_API_KEY").is_none());
        auth["tokens"]["access_token"] = json!("three");
        assert_ne!(revision(&first), revision(&subscription(&auth).unwrap()));
        auth["tokens"]["refresh_token"] = json!("never");
        assert!(subscription(&auth).is_none());
        assert!(subscription(&json!({"OPENAI_API_KEY":"ignored"})).is_none());
    }
}

fn account(base: &str, owner: &str) -> String {
    format!("hosted-claude/{base}/{owner}")
}

async fn session_for(base: &str) -> Result<Zeroizing<String>, String> {
    mac_cloud_session(base.to_owned(), false, None)
        .await?
        .map(Zeroizing::new)
        .ok_or_else(|| "Sign in to Carbon again.".into())
}

async fn saved(base: &str, owner: &str) -> Result<Option<Value>, String> {
    let key = account(base, owner);
    let bytes = tokio::task::spawn_blocking(move || load(&key))
        .await
        .map_err(|_| RETRY)??;
    bytes
        .map(|value| serde_json::from_str(&Zeroizing::new(value)).map_err(|_| RETRY.into()))
        .transpose()
}

/// Use only the subscription bound to the current Cloud revision on this Mac.
#[cfg(not(test))]
pub(crate) async fn local_claude(owner: &str, version: &str) -> Option<Zeroizing<String>> {
    let base = option_env!("VITE_CARBON_CLOUD_URL")?.trim_end_matches('/');
    bound_token(saved(base, owner).await.ok()??, version)
}

fn bound_token(mut entry: Value, version: &str) -> Option<Zeroizing<String>> {
    if entry["version"] != version {
        return None;
    }
    match entry["token"].take() {
        Value::String(token) if !token.is_empty() => Some(Zeroizing::new(token)),
        _ => None,
    }
}

/// A managed login belongs to one Carbon account on one service.
#[tauri::command]
pub async fn hosted_claude_label(
    endpoint: String,
    owner: String,
    version: String,
) -> Result<Option<String>, String> {
    let base = origin(&endpoint, option_env!("VITE_CARBON_CLOUD_URL"))?;
    Ok(saved(&base, &owner)
        .await?
        .filter(|v| v["version"] == version)
        .and_then(|v| v["label"].as_str().map(str::to_owned)))
}

fn seal(key: &str, token: &str) -> Result<String, String> {
    let failed = "Couldn’t encrypt the login for this machine.";
    if !key.starts_with("-----BEGIN PUBLIC KEY-----\n") || key.len() > 1024 {
        return Err(failed.into());
    }
    let mut file = tempfile::NamedTempFile::new().map_err(|_| failed)?;
    file.write_all(key.as_bytes()).map_err(|_| failed)?;
    let mut cmd = Command::new("/usr/bin/openssl");
    let mut child = cmd
        .env_clear()
        .args(["pkeyutl", "-encrypt", "-pubin", "-inkey"])
        .arg(file.path())
        .args([
            "-pkeyopt",
            "rsa_padding_mode:oaep",
            "-pkeyopt",
            "rsa_oaep_md:sha256",
        ])
        .stdin(Stdio::piped())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| failed)?;
    let sent = child
        .stdin
        .take()
        .ok_or(failed)?
        .write_all(token.as_bytes());
    let output = child.wait_with_output().map_err(|_| failed)?;
    if sent.is_err() || !output.status.success() || output.stdout.len() != 384 {
        return Err(failed.into());
    }
    Ok(STANDARD.encode(output.stdout))
}

/// Read the one-time public key from the authenticated receipt, never from a webview argument.
#[tauri::command]
pub async fn deliver_hosted_claude(
    endpoint: String,
    owner: String,
    workspace: String,
    project: String,
    request_id: String,
) -> Result<(), String> {
    let base = origin(&endpoint, option_env!("VITE_CARBON_CLOUD_URL"))?;
    let session = session_for(&base).await?;
    let client = client()?;
    let receipt = || {
        client
            .post(format!("{base}/desktop/receipt"))
            .bearer_auth(session.as_str())
    };
    let mut body = json!({"workspace":workspace,"project":project,"requestId":request_id});
    let current = receipt()
        .json(&body)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|_| RETRY)?
        .json::<Value>()
        .await
        .map_err(|_| RETRY)?;
    let Some(login) = current.get("login") else {
        return Ok(());
    };
    let missing = "Connect Claude on this Mac before starting a new thread.";
    let entry = saved(&base, &owner).await?.ok_or(missing)?;
    if current["requestId"] != request_id
        || current["action"] != "create"
        || current["state"] != "claimed"
        || login["binding"].as_str().is_none()
        || login["binding"] != entry["binding"]
    {
        return Err(missing.into());
    }
    let key = login["key"].as_str().ok_or(RETRY)?.to_owned();
    let token = Zeroizing::new(entry["token"].as_str().ok_or(missing)?.to_owned());
    let envelope = tokio::task::spawn_blocking(move || seal(&key, &token))
        .await
        .map_err(|_| RETRY)??;
    body["challenge"] = login["challenge"].clone();
    body["envelope"] = json!(envelope);
    let status = receipt()
        .json(&body)
        .send()
        .await
        .map_err(|_| RETRY)?
        .status();
    if status.as_u16() != 200 {
        return Err(RETRY.into());
    }
    Ok(())
}
