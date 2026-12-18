use std::{
    collections::HashMap,
    io::{BufRead, BufReader},
    sync::{LazyLock, Mutex},
    time::{Duration, SystemTime},
};

use anyhow::Context;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::{github, paths, projects, store, Fail};

#[derive(Serialize)]
pub(crate) struct LocalActivity {
    projects: Vec<projects::Project>,
    sessions: Vec<Session>,
}

#[derive(Clone, Serialize)]
struct Session {
    project: usize,
    branch: Option<String>,
    turns: Vec<(i64, u64)>,
    feedback: Vec<(i64, &'static str)>,
}

#[derive(Deserialize)]
struct Event {
    ts: DateTime<Utc>,
    subagent: Option<serde::de::IgnoredAny>,
    payload: Payload,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Payload {
    r#type: String,
    duration_ms: Option<u64>,
    text: Option<String>,
}

/// Project only the timing and trigger from a watch notification, never its body.
fn trigger(text: &str) -> Option<&'static str> {
    if !text.starts_with("[Carbon is watching pull request #") {
        return None;
    }
    if text.contains("\n- Checks failed") {
        Some("CI failures")
    } else if text.contains("\n- The branch now conflicts") {
        Some("Conflicts")
    } else if text.contains(" new comment") {
        Some("Reviews and comments")
    } else {
        None
    }
}

struct Cached {
    modified: SystemTime,
    length: u64,
    session: Session,
}

impl Session {
    /// Skip copied turns and child events so one task cannot inflate another's hours.
    fn read(&mut self, mut log: impl BufRead, since: DateTime<Utc>) -> std::io::Result<()> {
        let mut start = None;
        let mut line = String::new();
        loop {
            line.clear();
            if log.read_line(&mut line)? == 0 {
                break;
            }
            if !line.contains("\"turn_completed\"")
                && !line.contains("\"turn_started\"")
                && !line.contains("[Carbon is watching pull request #")
            {
                continue;
            }
            let Ok(Event {
                ts,
                subagent: None,
                payload,
            }) = serde_json::from_str(&line)
            else {
                continue;
            };
            if ts < since {
                continue;
            }
            let at = ts.timestamp_millis();
            match payload.r#type.as_str() {
                "turn_started" => start = Some(at),
                "turn_completed" => {
                    let elapsed = start.take().and_then(|s| u64::try_from(at - s).ok());
                    self.turns
                        .push((at, payload.duration_ms.or(elapsed).unwrap_or_default()));
                }
                "user_message" => {
                    if let Some(kind) = payload.text.as_deref().and_then(trigger) {
                        self.feedback.push((at, kind));
                    }
                }
                _ => {}
            }
        }
        Ok(())
    }
}

/// Keep detached projects in the report while their sessions are still indexed.
pub(crate) async fn local_activity() -> Result<LocalActivity, Fail> {
    let items = store::cached_index().await?;
    let dir = store::get_sessions_dir().await?;
    let atoms = store::get_home_app_dir().await?.join("atoms");
    let attached = projects::list_projects().await?;
    Ok(tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        // Sync runs periodically, so unchanged logs should cost a stat, not a full transcript read.
        static CACHE: LazyLock<Mutex<HashMap<String, Cached>>> = LazyLock::new(Default::default);
        let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        let mut next = HashMap::new();
        let mut projects = attached;
        let mut index: HashMap<_, _> = projects
            .iter()
            .enumerate()
            .map(|(i, p)| (p.path.clone(), i))
            .collect();
        let mut sessions = Vec::new();
        let cutoff = Utc::now() - chrono::Duration::days(732);
        for item in items.iter() {
            let path = std::path::Path::new(&item.project_path);
            if path.starts_with(&atoms) {
                continue;
            }
            let since = item
                .created
                .parse::<DateTime<Utc>>()
                .unwrap_or(cutoff)
                .max(cutoff);
            let project = *index.entry(item.project_path.clone()).or_insert_with(|| {
                projects.push(projects::Project {
                    path: item.project_path.clone(),
                    name: path
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into_owned(),
                    remote: paths::project_remote(&item.project_path),
                    folders: vec![],
                    icon: None,
                    color: None,
                    pinned: false,
                    space: None,
                    last_selected: item.modified.clone(),
                });
                projects.len() - 1
            });
            if item
                .modified
                .parse::<DateTime<Utc>>()
                .is_ok_and(|at| at < cutoff)
            {
                continue;
            }
            let path = dir.join(format!("{}.jsonl", item.session_id));
            let meta = match path.metadata() {
                Ok(meta) => meta,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => return Err(e.into()),
            };
            let modified = meta.modified()?;
            let length = meta.len();
            let mut session = match cache.remove(&item.session_id) {
                Some(hit) if hit.modified == modified && hit.length == length => hit.session,
                _ => {
                    let mut session = Session {
                        project,
                        branch: None,
                        turns: vec![],
                        feedback: vec![],
                    };
                    session.read(BufReader::new(std::fs::File::open(path)?), since)?;
                    session
                }
            };
            session.project = project;
            session.branch.clone_from(&item.branch);
            session
                .turns
                .retain(|(at, _)| *at >= since.timestamp_millis());
            session
                .feedback
                .retain(|(at, _)| *at >= since.timestamp_millis());
            if !session.turns.is_empty() || !session.feedback.is_empty() {
                sessions.push(session.clone());
            }
            next.insert(
                item.session_id.clone(),
                Cached {
                    modified,
                    length,
                    session,
                },
            );
        }
        *cache = next;
        Ok(LocalActivity { projects, sessions })
    })
    .await
    .context("could not summarize local activity")??)
}

/// Read PR metadata using the same GitHub account as the pull request panel.
pub(crate) async fn activity_pulls(repo: String) -> Result<serde_json::Value, String> {
    let valid = |part: &str| {
        !part.is_empty()
            && !part.starts_with('-')
            && part != "."
            && part != ".."
            && part
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
    };
    if !repo
        .split_once('/')
        .is_some_and(|(owner, name)| valid(owner) && valid(name))
    {
        return Err("Invalid GitHub repository".into());
    }
    let since = (Utc::now() - chrono::Duration::days(732)).date_naive();
    let args = [
        "pr",
        "list",
        "--repo",
        &format!("github.com/{repo}"),
        "--state",
        "all",
        "--search",
        &format!("updated:>={since} sort:updated-desc"),
        "--limit",
        "1000",
        "--json",
        "number,headRefName,createdAt,mergedAt,closedAt,isCrossRepository,author",
    ];
    let result = tokio::time::timeout(Duration::from_secs(40), github::gh(".", &args))
        .await
        .map_err(|_| "GitHub took too long")??;
    serde_json::from_str(&result).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_only_this_sessions_turns_and_watch_triggers() {
        let mut session = Session {
            project: 0,
            branch: None,
            turns: vec![],
            feedback: vec![],
        };
        let log = r#"{"ts":"2026-01-01T10:00:00Z","payload":{"type":"turn_completed","durationMs":100}}
{"ts":"2026-01-02T10:00:00Z","payload":{"type":"turn_started"}}
{"ts":"2026-01-02T10:00:01Z","subagent":{},"payload":{"type":"turn_completed"}}
{"ts":"2026-01-02T10:00:04Z","payload":{"type":"turn_completed"}}
{"ts":"2026-01-02T10:00:05Z","payload":{"type":"user_message","text":"[Carbon is watching pull request #12 for you: url]\n- Checks failed"}}
{"ts":"2026-01-02T10:00:06Z","payload":{"type":"turn_completed","durationMs":750}}"#;
        session
            .read(log.as_bytes(), "2026-01-02T00:00:00Z".parse().unwrap())
            .unwrap();
        assert_eq!(
            session.turns.iter().map(|t| t.1).collect::<Vec<_>>(),
            [4000, 750]
        );
        assert_eq!(session.feedback[0].1, "CI failures");
    }
}
