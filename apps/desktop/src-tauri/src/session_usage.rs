//! What each session's turns used, for the Usage page.
//!
//! A session's log is the record while it exists. Deleting a session takes the
//! log with it, so its turns' counts are filed first in [`DELETED_FILE`] (#315):
//! dates, models, numbers and the ids that tell its records apart from a run
//! outside Carbon. Never a title, a folder or anything that was said.

use std::{
    collections::{HashMap, HashSet},
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};

use anyhow::Context;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::{
    events::{usage::CompletedTurn, ModelUsage, Usage},
    harness::Harness,
    session_log,
    store::{self, SessionIndexItem},
    Fail,
};

const DELETED_FILE: &str = "deleted-usage.jsonl";

/// One write at a time, so two deletes never share a line.
static DELETED: Mutex<()> = Mutex::new(());

#[derive(Serialize)]
pub(crate) struct SessionUsage {
    id: String,
    title: String,
    model: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    deleted: bool,
    turns: Vec<Reading>,
}

/// One line of [`DELETED_FILE`].
#[derive(Serialize, Deserialize)]
struct Deleted {
    id: String,
    /// The ids its agents knew it by, where not its own.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    threads: Vec<String>,
    model: String,
    turns: Vec<Reading>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Reading {
    /// Unix milliseconds. 0 on a reading kept only to count the next one against.
    at: i64,
    harness: Harness,
    usage: Counts,
}

/// The part of [`Usage`] the page counts and prices. A year of whole ones is
/// megabytes of nulls.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Counts {
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    input_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    output_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cached_input_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cache_write_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cost_usd: Option<f64>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    per_model: Vec<Counts>,
}

impl From<&Usage> for Counts {
    fn from(usage: &Usage) -> Self {
        Self {
            model: usage.model.clone(),
            input_tokens: usage.input_tokens,
            output_tokens: usage.output_tokens,
            cached_input_tokens: usage.cached_input_tokens,
            cache_write_tokens: usage.cache_write_tokens,
            cost_usd: usage.cost_usd,
            per_model: usage.per_model.iter().map(Counts::from).collect(),
        }
    }
}

impl From<&ModelUsage> for Counts {
    fn from(row: &ModelUsage) -> Self {
        Self {
            model: Some(row.model.clone()),
            input_tokens: row.input_tokens,
            output_tokens: row.output_tokens,
            cached_input_tokens: row.cached_input_tokens,
            cache_write_tokens: row.cache_write_tokens,
            cost_usd: row.cost_usd,
            per_model: Vec::new(),
        }
    }
}

/// Keeps one baseline before the window, at 0, so cumulative counters exclude inherited and older turns.
fn since_start<T>(turns: impl Iterator<Item = (i64, T)>, since: i64) -> Vec<(i64, T)> {
    let mut kept = Vec::new();
    for (at, turn) in turns {
        if at < since {
            kept.clear();
        }
        kept.push((at, turn));
    }
    if kept.last().is_some_and(|(at, _)| *at < since) {
        kept.clear();
    }
    if let Some((at, _)) = kept.first_mut().filter(|(at, _)| *at < since) {
        *at = 0;
    }
    kept
}

fn readings(completed: &[CompletedTurn], since: i64) -> Vec<Reading> {
    let turns = completed
        .iter()
        .filter(|turn| turn.main)
        .filter_map(|turn| Some((turn.at?.timestamp_millis(), (turn.harness, turn.usage.as_ref()?))));
    since_start(turns, since)
        .into_iter()
        .map(|(at, (harness, usage))| Reading { at, harness, usage: usage.into() })
        .collect()
}

fn log_path(dir: &Path, item: &SessionIndexItem) -> PathBuf {
    dir.join(format!("{}.jsonl", item.session_id))
}

fn created(item: &SessionIndexItem) -> i64 {
    DateTime::parse_from_rfc3339(&item.created).map_or(1, |date| date.timestamp_millis())
}

/// Files a session's usage before its log is deleted. One filed for a delete
/// that then failed is ignored while the index still holds the session.
pub(crate) async fn keep_deleted(session_id: &str) -> anyhow::Result<()> {
    let Some(item) = store::get_session_index_item(session_id).await? else { return Ok(()) };
    let dir = store::get_sessions_dir().await?;
    let file = store::get_home_app_dir().await?.join(DELETED_FILE);
    tokio::task::spawn_blocking(move || {
        let turns = session_log::with(&log_path(&dir, &item), |log| readings(log.turns(), created(&item)))?;
        file_deleted(&file, &Deleted {
            threads: item.thread_id.iter().chain(&item.past_threads).cloned().collect(),
            id: item.session_id,
            model: item.model.as_str().to_owned(),
            turns: turns.unwrap_or_default(),
        })
    })
    .await?
}

fn file_deleted(path: &Path, entry: &Deleted) -> anyhow::Result<()> {
    let mut line = serde_json::to_vec(entry)?;
    line.push(b'\n');
    let _one = DELETED.lock().unwrap_or_else(|e| e.into_inner());
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path)?;
    file.write_all(&line).context("could not keep the deleted session's usage")
}

/// Every session deleted since #315 that `items` does not still hold. A delete
/// tried twice is filed twice, and the last one counts.
fn read_deleted(path: &Path, items: &[SessionIndexItem]) -> anyhow::Result<Vec<Deleted>> {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e).context("could not read deleted sessions' usage"),
    };
    let held: HashSet<&str> = items.iter().map(|item| item.session_id.as_str()).collect();
    let entries: HashMap<String, Deleted> = text
        .lines()
        .filter_map(|line| serde_json::from_str::<Deleted>(line).ok())
        .filter(|entry| !held.contains(entry.id.as_str()))
        .map(|entry| (entry.id.clone(), entry))
        .collect();
    Ok(entries.into_values().collect())
}

/// Every id an agent's own records could name one of Carbon's sessions by, deleted ones included.
pub(crate) fn carbon_threads(home: &Path, items: &[SessionIndexItem]) -> anyhow::Result<HashSet<String>> {
    let mut ids: HashSet<String> = items
        .iter()
        .flat_map(|item| std::iter::once(&item.session_id).chain(&item.thread_id).chain(&item.past_threads))
        .cloned()
        .collect();
    for entry in read_deleted(&home.join(DELETED_FILE), items)? {
        ids.insert(entry.id);
        ids.extend(entry.threads);
    }
    Ok(ids)
}

/// Read active, archived and deleted Carbon sessions without sending transcripts to the renderer.
pub(crate) async fn session_usage(since: i64) -> Result<Vec<SessionUsage>, Fail> {
    // A baseline sits at 0, which must stay outside every window.
    let since = since.max(1);
    let dir = store::get_sessions_dir().await?;
    let deleted = store::get_home_app_dir().await?.join(DELETED_FILE);
    let items = store::cached_index().await?;
    Ok(tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        let mut rows = Vec::new();
        for item in items.iter() {
            let path = log_path(&dir, item);
            // Asked of the file first, so a log untouched since the window opened is never read.
            let modified = std::fs::metadata(&path).and_then(|meta| meta.modified());
            if modified.is_ok_and(|at| DateTime::<Utc>::from(at).timestamp_millis() < since) {
                continue;
            }
            let turns = session_log::with(&path, |log| readings(log.turns(), since.max(created(item))))?;
            let turns = turns.unwrap_or_default();
            if turns.is_empty() {
                continue;
            }
            rows.push(SessionUsage {
                id: item.session_id.clone(),
                title: item.title.clone(),
                model: item.model.as_str().to_owned(),
                deleted: false,
                turns,
            });
        }
        for Deleted { id, model, turns, .. } in read_deleted(&deleted, &items)? {
            let turns = since_start(turns.into_iter().map(|turn| (turn.at, turn)), since);
            if !turns.is_empty() {
                let turns = turns.into_iter().map(|(at, turn)| Reading { at, ..turn }).collect();
                rows.push(SessionUsage { id, title: String::new(), model, deleted: true, turns });
            }
        }
        Ok(rows)
    })
    .await
    .context("could not summarize session usage")??)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn completed() -> Vec<CompletedTurn> {
        let log = [1, 2, 3, 4]
            .map(|i| {
                serde_json::json!({
                    "ts": format!("2026-01-0{i}T00:00:00Z"), "harness": "codex",
                    "subagent": if i == 4 { Some("child") } else { None },
                    "payload": { "type": "turn_completed", "usage": { "inputTokens": i } }
                })
                .to_string()
            })
            .join("\n");
        let mut reader = crate::events::usage::TurnReader::default();
        log.lines().filter_map(|line| reader.read(line)).collect()
    }

    fn inputs(rows: &[Reading]) -> Vec<(i64, u64)> {
        rows.iter().map(|r| (r.at, r.usage.input_tokens.unwrap())).collect()
    }

    const THIRD: i64 = 1767398400000;

    #[test]
    fn keeps_only_the_baseline_and_completed_main_turns() {
        let turns = completed();
        assert_eq!(inputs(&readings(&turns, THIRD)), [(0, 2), (THIRD, 3)]);
        assert!(readings(&turns, i64::MAX).is_empty());
    }

    #[test]
    fn a_deleted_session_is_counted_as_it_was_and_never_beside_the_live_one() {
        let path = std::env::temp_dir().join(format!("carbon-deleted-{}.jsonl", uuid::Uuid::now_v7()));
        assert!(read_deleted(&path, &[]).unwrap().is_empty());
        let filed = |id: &str, turns| Deleted { id: id.into(), threads: vec!["thread".into()], model: "m".into(), turns };
        file_deleted(&path, &filed("s", vec![])).unwrap();
        // The delete failed after filing, and the session went on for a turn before the next try.
        file_deleted(&path, &filed("s", readings(&completed(), 1))).unwrap();

        let kept = read_deleted(&path, &[]).unwrap();
        assert_eq!(kept.len(), 1);
        let turns = since_start(kept[0].turns.iter().map(|t| (t.at, t.usage.input_tokens.unwrap())), THIRD);
        assert_eq!(turns, [(0, 2), (THIRD, 3)], "a window over the filed turns is the one over the log");

        let item: SessionIndexItem = serde_json::from_value(serde_json::json!({
            "sessionId": "s", "harness": "codex", "cwd": "/p", "projectPath": "/p",
            "branch": null, "worktreeName": null, "title": "t", "model": "m",
            "created": "2026-01-01T00:00:00Z", "modified": "m", "archived": false, "pinned": false,
        }))
        .unwrap();
        assert!(read_deleted(&path, &[item]).unwrap().is_empty());
        std::fs::remove_file(&path).unwrap();
    }
}
