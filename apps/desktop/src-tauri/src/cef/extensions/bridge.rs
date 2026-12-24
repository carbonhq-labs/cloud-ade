//! Carbon's own extension, which does what only an extension may: turn another
//! one off with its data kept, and tell tabs apart by the numbers extensions
//! know them by.
//!
//! Carbon talks to its worker over the pipe. The attached session is also what
//! keeps the worker awake.

use super::pipe;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::Path;
use std::time::Duration;
use tokio::sync::Mutex;

/// The hash of the key in its manifest. The other half of that key was thrown
/// away, so nothing else can be built with this id.
pub const ID: &str = "hhclhboophdgfpoklappplnjfpakbdma";
const FILES: [(&str, &str); 2] = [("manifest.json", include_str!("bridge/manifest.json")), ("worker.js", include_str!("bridge/worker.js"))];

struct Worker {
    target: String,
    session: String,
}

/// One a profile: after a clear the old profile runs on until Carbon quits.
static WORKERS: Mutex<Vec<Worker>> = Mutex::const_new(Vec::new());

pub fn write(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    FILES.iter().try_for_each(|(name, text)| std::fs::write(dir.join(name), text))
}

async fn targets() -> Result<Vec<Value>, String> {
    let mut found = pipe::ask("Target.getTargets", json!({ "filter": [{ "type": "service_worker" }] }), None).await?;
    Ok(found["targetInfos"].as_array_mut().map(std::mem::take).unwrap_or_default())
}

/// A session with every worker of the bridge's, new ones attached to.
async fn sessions() -> Result<Vec<String>, String> {
    let mut workers = WORKERS.lock().await;
    let url = format!("chrome-extension://{ID}/");
    // It starts with Chromium, but a moment after.
    for _ in 0..20 {
        let live: HashSet<String> = targets()
            .await?
            .iter()
            .filter(|t| t["url"].as_str().is_some_and(|u| u.starts_with(&url)))
            .filter_map(|t| t["targetId"].as_str().map(str::to_owned))
            .collect();
        workers.retain(|w| live.contains(&w.target));
        for target in live {
            if workers.iter().any(|w| w.target == target) {
                continue;
            }
            let attached = pipe::ask("Target.attachToTarget", json!({ "targetId": target, "flatten": true }), None).await?;
            let session = attached["sessionId"].as_str().ok_or("Chromium gave no session")?.to_owned();
            // How it speaks to Carbon unasked, which `tabs::heard` answers.
            pipe::ask("Runtime.enable", json!({}), Some(&session)).await?;
            pipe::ask("Runtime.addBinding", json!({ "name": "carbonSays" }), Some(&session)).await?;
            workers.push(Worker { target, session });
        }
        if !workers.is_empty() {
            return Ok(workers.iter().map(|w| w.session.clone()).collect());
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
    Err("Carbon’s own extension didn’t start.".into())
}

/// Runs `expression` in every bridge worker and answers with the first value.
pub async fn run(expression: String) -> Result<Value, String> {
    let mut answer = Err("Carbon’s own extension didn’t start.".to_owned());
    for session in sessions().await? {
        let said = run_in(&session, &expression).await;
        if answer.is_err() {
            answer = said;
        }
    }
    answer
}

pub async fn run_in(session: &str, expression: &str) -> Result<Value, String> {
    let params = json!({ "expression": expression, "awaitPromise": true, "returnByValue": true, "userGesture": true });
    let mut said = pipe::ask("Runtime.evaluate", params, Some(session)).await?;
    match said["exceptionDetails"]["exception"]["description"].as_str() {
        Some(error) => Err(error.lines().next().unwrap_or(error).to_owned()),
        None => Ok(said["result"]["value"].take()),
    }
}

pub async fn set_enabled(id: &str, on: bool) -> Result<(), String> {
    run(format!("carbon.setEnabled({}, {on})", json!(id))).await.map(drop)
}

/// Deletes what an extension that is not running stored as a site would, which
/// lies in files it shares with every site.
pub async fn forget(id: &str) -> Result<(), String> {
    run(format!("carbon.forget({})", json!(id))).await.map(drop)
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;

    #[test]
    fn its_id_is_the_one_its_key_gives() {
        let manifest: Value = serde_json::from_str(FILES[0].1).unwrap();
        let key = base64::engine::general_purpose::STANDARD.decode(manifest["key"].as_str().unwrap()).unwrap();
        assert_eq!(super::super::package::id_of(&key), ID);
    }
}
