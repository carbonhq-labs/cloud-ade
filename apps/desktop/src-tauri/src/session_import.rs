use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
};

const LIMIT: u64 = 16 * 1024 * 1024;
type Files = HashMap<String, PathBuf>;
static SOURCES: LazyLock<Mutex<HashMap<(String, String), Files>>> = LazyLock::new(Default::default);

#[derive(Serialize)]
pub(crate) struct Source {
    id: String,
    date: u64,
    cwd: String,
    repo: Option<String>,
    deleted: bool,
    version: Option<String>,
}

fn digest(text: &str) -> String {
    Sha256::digest(text)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

#[tauri::command]
pub(crate) async fn session_import_access(
    scope: String,
    allow: Option<bool>,
) -> Result<Option<String>, String> {
    let path = crate::store::config_dir()
        .await
        .map_err(|e| e.to_string())?
        .join(format!("session-access-{}", digest(&scope)));
    if let Some(allow) = allow {
        let value = if allow {
            crate::events::now_rfc3339()
        } else {
            String::new()
        };
        crate::store::write_atomic(&path, &value)
            .await
            .map_err(|e| e.to_string())?;
        SOURCES.lock().unwrap().retain(|(s, _), _| s != &scope);
    }
    Ok(tokio::fs::read_to_string(path)
        .await
        .ok()
        .filter(|s| !s.is_empty()))
}

async fn consent(scope: &str) -> Result<String, String> {
    session_import_access(scope.to_string(), None)
        .await?
        .ok_or("Allow session access first.".into())
}

fn root(agent: &str) -> Result<PathBuf, String> {
    let (key, default, folder) = match agent {
        "claude_code" => ("CLAUDE_CONFIG_DIR", ".claude", "projects"),
        "codex" => ("CODEX_HOME", ".codex", "sessions"),
        _ => return Err("Unknown agent".into()),
    };
    let base = std::env::var_os(key)
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| std::env::home_dir().map(|p| p.join(default)))
        .ok_or("Home unavailable")?;
    Ok(base.join(folder))
}

fn github(cwd: &str) -> Option<String> {
    let repo = git2::Repository::discover(cwd).ok()?;
    let origin = repo.find_remote("origin").ok()?;
    let url = origin.url().ok()?.trim_end_matches('/');
    let slug = url
        .strip_prefix("git@github.com:")
        .or_else(|| url.strip_prefix("https://github.com/"))?;
    let slug = slug.strip_suffix(".git").unwrap_or(slug);
    (slug.split('/').count() == 2
        && slug
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_/.".contains(&b)))
    .then(|| slug.into())
}

fn identity(path: &Path, file: &File) -> Option<(String, u64)> {
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > LIMIT {
        return None;
    }
    let time = meta
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?;
    Some((
        digest(&format!("{path:?}:{}:{}", time.as_nanos(), meta.len())),
        time.as_millis() as u64,
    ))
}

fn scan(
    base: &Path,
    depth: usize,
    files: &mut Files,
    rows: &mut Vec<Source>,
    repos: &mut HashMap<String, Option<String>>,
) {
    let Ok(entries) = fs::read_dir(base) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() && depth > 0 && entry.file_name() != "subagents" {
            scan(&path, depth - 1, files, rows, repos);
        }
        if !kind.is_file() || path.extension().is_none_or(|ext| ext != "jsonl") {
            continue;
        }
        let Ok(file) = File::open(&path) else {
            continue;
        };
        let Some((id, date)) = identity(&path, &file) else {
            continue;
        };
        for line in BufReader::new(file.take(128 * 1024))
            .lines()
            .map_while(Result::ok)
        {
            let Ok(row) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let data = if row["type"] == "session_meta" {
                &row["payload"]
            } else {
                &row
            };
            let Some(cwd) = data["cwd"].as_str().filter(|p| Path::new(p).is_absolute()) else {
                continue;
            };
            let repo = repos
                .entry(cwd.into())
                .or_insert_with(|| github(cwd))
                .clone();
            let version = data["version"]
                .as_str()
                .or_else(|| data["cli_version"].as_str())
                .filter(|s| s.len() < 32 && s.bytes().all(|b| b.is_ascii_digit() || b == b'.'))
                .map(String::from);
            files.insert(id.clone(), path);
            rows.push(Source {
                id,
                date,
                cwd: cwd.into(),
                repo,
                version,
                deleted: !Path::new(cwd).is_dir(),
            });
            break;
        }
    }
}

#[tauri::command]
pub(crate) async fn session_sources(scope: String, agent: String) -> Result<Vec<Source>, String> {
    let allowed = consent(&scope).await?;
    let base = root(&agent)?;
    let (files, rows) = tokio::task::spawn_blocking(move || {
        let mut files = Files::new();
        let mut rows = Vec::new();
        if let Ok(base) = base.canonicalize() {
            scan(&base, 3, &mut files, &mut rows, &mut HashMap::new());
        }
        rows.sort_by_key(|r| std::cmp::Reverse(r.date));
        (files, rows)
    })
    .await
    .map_err(|e| e.to_string())?;
    if consent(&scope).await? != allowed {
        return Err("Access changed.".into());
    }
    SOURCES.lock().unwrap().insert((scope, agent), files);
    Ok(rows)
}

#[tauri::command]
pub(crate) async fn read_source_session(
    scope: String,
    agent: String,
    id: String,
) -> Result<String, String> {
    let allowed = consent(&scope).await?;
    let path = SOURCES
        .lock()
        .unwrap()
        .get(&(scope.clone(), agent))
        .and_then(|f| f.get(&id))
        .cloned()
        .ok_or("Find sessions again.")?;
    let text = tokio::task::spawn_blocking(move || -> Result<String, String> {
        let changed = "Session changed. Find sessions again.";
        if path.canonicalize().ok().as_ref() != Some(&path) {
            return Err(changed.into());
        }
        let mut file = File::open(&path).map_err(|_| changed)?;
        let mut text = String::new();
        (&mut file)
            .take(LIMIT + 1)
            .read_to_string(&mut text)
            .map_err(|_| changed)?;
        if identity(&path, &file).is_none_or(|(key, _)| key != id) {
            return Err(changed.into());
        }
        Ok(text)
    })
    .await
    .map_err(|e| e.to_string())??;
    if consent(&scope).await? != allowed {
        return Err("Access changed.".into());
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn discovery_only_returns_session_metadata() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(dir.join("subagents")).unwrap();
        let row = r#"{"type":"session_meta","payload":{"cwd":"/missing/project","cli_version":"2.1","title":"private"}}"#;
        for path in ["a.jsonl", "subagents/b.jsonl", "other.json"] {
            fs::write(dir.join(path), row).unwrap();
        }
        fs::write(
            dir.join("c.jsonl"),
            r#"{"cwd":"/missing","version":"1.0","message":"private"}"#,
        )
        .unwrap();
        let mut rows = vec![];
        scan(&dir, 3, &mut Files::new(), &mut rows, &mut HashMap::new());
        assert_eq!(rows.len(), 2);
        assert!(!serde_json::to_string(&rows).unwrap().contains("private"));
        fs::remove_dir_all(dir).unwrap();
    }
}
