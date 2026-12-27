//! What each session's turns used, for the Usage page.
//!
//! A session's log is the record while it exists. Deleting a session takes the
//! log with it, so its turns' counts are filed first in [`DELETED_FILE`] (#315):
//! dates, models, numbers and the ids that tell its records apart from a run
//! outside Carbon. Never a title, a folder or anything that was said.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    io::{ErrorKind, Read, Seek, SeekFrom, Write},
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
    store::{self, SessionIndexItem, SessionStatus},
    Fail,
};

const DELETED_FILE: &str = "deleted-usage.jsonl";

/// Where a page ends. Years of turns in one reply would pass the most a client accepts.
const PAGE_TURNS: usize = 20_000;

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

/// Asked with no `after`, as an app from before pages asks, everything at once.
#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum SessionUsageReply {
    All(Vec<SessionUsage>),
    Page {
        rows: Vec<SessionUsage>,
        /// What to pass as `after` for the rest.
        next: Option<String>,
    },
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

impl Reading {
    fn tokens(&self) -> u64 {
        let sum = |c: &Counts| {
            [c.input_tokens, c.output_tokens, c.cached_input_tokens, c.cache_write_tokens].into_iter().flatten().sum::<u64>()
        };
        if self.usage.per_model.is_empty() { sum(&self.usage) } else { self.usage.per_model.iter().map(sum).sum() }
    }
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
    let mut file = std::fs::OpenOptions::new().create(true).read(true).append(true).open(path)?;
    // A write cut short left half a line, which would swallow this one too.
    if file.metadata()?.len() > 0 {
        let mut last = [0];
        file.seek(SeekFrom::End(-1))?;
        file.read_exact(&mut last)?;
        if last != [b'\n'] {
            line.insert(0, b'\n');
        }
    }
    file.write_all(&line).and_then(|()| file.sync_data()).context("could not keep the deleted session's usage")
}

/// Every session deleted since #315 that `items` does not still hold. A delete
/// tried twice is filed twice, and the last one counts.
fn read_deleted(path: &Path, items: &[SessionIndexItem]) -> anyhow::Result<Vec<Deleted>> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e).context("could not read deleted sessions' usage"),
    };
    let held: HashSet<&str> = items.iter().map(|item| item.session_id.as_str()).collect();
    let entries: HashMap<String, Deleted> = bytes
        .split(|byte| *byte == b'\n')
        .filter_map(|line| serde_json::from_slice::<Deleted>(line).ok())
        .filter(|entry| !held.contains(entry.id.as_str()))
        .map(|entry| (entry.id.clone(), entry))
        .collect();
    Ok(entries.into_values().collect())
}

fn ids(item: &SessionIndexItem) -> impl Iterator<Item = &String> {
    std::iter::once(&item.session_id).chain(&item.thread_id).chain(&item.past_threads)
}

/// Every id an agent's own records could name one of Carbon's sessions by, deleted ones included.
pub(crate) fn carbon_threads(home: &Path, items: &[SessionIndexItem]) -> anyhow::Result<HashSet<String>> {
    let mut known: HashSet<String> = items.iter().flat_map(ids).cloned().collect();
    for entry in read_deleted(&home.join(DELETED_FILE), items)? {
        known.insert(entry.id);
        known.extend(entry.threads);
    }
    Ok(known)
}

/// What the sessions' logs say of Codex's threads, whose own records hold the same tokens.
#[derive(Default)]
pub(crate) struct CodexLogs {
    /// Threads whose log counted nothing, as logs did before they carried
    /// Codex's total. Their rollouts are the only count there is.
    pub uncounted: HashSet<String>,
    /// Every running total a log recorded. A session that left Codex before
    /// `past_threads` was kept no longer names its thread, but its rollout ends
    /// on one of these.
    pub totals: HashSet<u64>,
}

/// Reads the logs written to since `since`, the same ones the page itself asks for.
pub(crate) fn codex_logs(home: &Path, sessions: &Path, items: &[SessionIndexItem], since: i64) -> anyhow::Result<CodexLogs> {
    let mut logs = CodexLogs::default();
    let mut file = |turns: &[Reading], ids: &mut dyn Iterator<Item = &String>| {
        let mut counted = turns.iter().filter(|t| t.at > 0 && t.harness == Harness::Codex).map(Reading::tokens).filter(|n| *n > 0).peekable();
        if counted.peek().is_none() {
            logs.uncounted.extend(ids.cloned());
        }
        logs.totals.extend(counted);
    };
    for item in items {
        let path = log_path(sessions, item);
        // A first turn still running is counted when it ends.
        if untouched_since(&path, since) || item.status == SessionStatus::InProgress {
            continue;
        }
        let turns = session_log::with(&path, |log| readings(log.turns(), created(item)))?.unwrap_or_default();
        file(&turns, &mut ids(item));
    }
    for entry in read_deleted(&home.join(DELETED_FILE), items)? {
        file(&entry.turns, &mut std::iter::once(&entry.id).chain(&entry.threads));
    }
    Ok(logs)
}

/// Asked of the file first, so a log from before the window is never read.
fn untouched_since(path: &Path, since: i64) -> bool {
    let modified = std::fs::metadata(path).and_then(|meta| meta.modified());
    modified.is_ok_and(|at| DateTime::<Utc>::from(at).timestamp_millis() < since)
}

/// Read active, archived and deleted Carbon sessions without sending transcripts to the renderer.
pub(crate) async fn session_usage(since: i64, after: Option<String>) -> Result<SessionUsageReply, Fail> {
    // A baseline sits at 0, which must stay outside every window.
    let since = since.max(1);
    let dir = store::get_sessions_dir().await?;
    let deleted = store::get_home_app_dir().await?.join(DELETED_FILE);
    let items = store::cached_index().await?;
    Ok(tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        let deleted = read_deleted(&deleted, &items)?;
        Ok(match after {
            Some(after) => {
                let (rows, next) = page(&dir, &items, deleted, since, &after, PAGE_TURNS)?;
                SessionUsageReply::Page { rows, next }
            }
            None => SessionUsageReply::All(page(&dir, &items, deleted, since, "", usize::MAX)?.0),
        })
    })
    .await
    .context("could not summarize session usage")??)
}

/// Sessions by id from past `after`, until `most` turns are held. In id order,
/// since one deleted or used between two pages must not move the rest.
fn page(
    dir: &Path,
    items: &[SessionIndexItem],
    deleted: Vec<Deleted>,
    since: i64,
    after: &str,
    most: usize,
) -> anyhow::Result<(Vec<SessionUsage>, Option<String>)> {
    enum From<'a> {
        Log(&'a SessionIndexItem),
        Kept(Deleted),
    }
    let mut sessions: BTreeMap<String, From> = items.iter().map(|item| (item.session_id.clone(), From::Log(item))).collect();
    sessions.extend(deleted.into_iter().map(|entry| (entry.id.clone(), From::Kept(entry))));

    let mut rows = Vec::new();
    let mut held = 0;
    let mut left = sessions.into_iter().filter(|(id, _)| id.as_str() > after).peekable();
    while let Some((id, from)) = left.next() {
        let (title, model, deleted, turns) = match from {
            From::Log(item) => {
                let path = log_path(dir, item);
                if untouched_since(&path, since) {
                    continue;
                }
                let turns = session_log::with(&path, |log| readings(log.turns(), since.max(created(item))))?;
                (item.title.clone(), item.model.as_str().to_owned(), false, turns.unwrap_or_default())
            }
            From::Kept(Deleted { model, turns, .. }) => {
                let turns = since_start(turns.into_iter().map(|turn| (turn.at, turn)), since);
                (String::new(), model, true, turns.into_iter().map(|(at, turn)| Reading { at, ..turn }).collect())
            }
        };
        if turns.is_empty() {
            continue;
        }
        held += turns.len();
        rows.push(SessionUsage { id: id.clone(), title, model, deleted, turns });
        if held >= most && left.peek().is_some() {
            return Ok((rows, Some(id)));
        }
    }
    Ok((rows, None))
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

        assert!(read_deleted(&path, &[item("s")]).unwrap().is_empty());
        std::fs::remove_file(&path).unwrap();
    }

    fn item(id: &str) -> SessionIndexItem {
        serde_json::from_value(serde_json::json!({
            "sessionId": id, "threadId": format!("thread-{id}"), "harness": "codex", "cwd": "/p", "projectPath": "/p",
            "branch": null, "worktreeName": null, "title": "t", "model": "m",
            "created": "2026-01-01T00:00:00Z", "modified": "m", "archived": false, "pinned": false,
        }))
        .unwrap()
    }

    fn kept(id: &str, turns: Vec<Reading>) -> Deleted {
        Deleted { id: id.into(), threads: vec![format!("thread-{id}")], model: "m".into(), turns }
    }

    fn tempdir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("carbon-usage-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_line_cut_short_costs_only_itself() {
        let dir = tempdir();
        let path = dir.join(DELETED_FILE);
        file_deleted(&path, &kept("first", readings(&completed(), 1))).unwrap();
        // Half a retry, ending inside a two-byte character.
        let mut bytes = std::fs::read(&path).unwrap();
        bytes.extend(b"{\"id\":\"second\",\"model\":\"\xc3");
        std::fs::write(&path, bytes).unwrap();
        file_deleted(&path, &kept("second", readings(&completed(), 1))).unwrap();
        let mut ids: Vec<_> = read_deleted(&path, &[]).unwrap().into_iter().map(|entry| entry.id).collect();
        ids.sort();
        assert_eq!(ids, ["first", "second"]);
    }

    #[test]
    fn pages_hold_every_session_once() {
        let entries = || ["a", "b", "c", "d"].map(|id| kept(id, readings(&completed(), 1))).into();
        let mut seen = Vec::new();
        let mut after = String::new();
        loop {
            let (rows, next) = page(Path::new("/none"), &[], entries(), 1, &after, 4).unwrap();
            seen.push(rows.iter().map(|row| row.id.clone()).collect::<Vec<_>>());
            let Some(next) = next else { break };
            after = next;
        }
        // Three turns each: the second session takes a page past four.
        assert_eq!(seen, [["a", "b"], ["c", "d"]]);
        assert_eq!(page(Path::new("/none"), &[], entries(), 1, "", usize::MAX).unwrap().0.len(), 4);
    }

    #[test]
    fn a_log_with_no_counts_leaves_its_codex_thread_to_the_rollout() {
        let dir = tempdir();
        let log = |id: &str, usage: serde_json::Value| {
            let line = serde_json::json!({ "ts": "2026-01-02T00:00:00Z", "harness": "codex", "subagent": null,
                "payload": { "type": "turn_completed", "usage": usage } });
            std::fs::write(dir.join(format!("{id}.jsonl")), format!("{line}\n")).unwrap();
        };
        log("old", serde_json::json!({ "contextWindow": { "usedTokens": 5, "maxTokens": 10 } }));
        log("new", serde_json::json!({ "perModel": [{ "model": "codex", "inputTokens": 60, "cachedInputTokens": 30, "outputTokens": 10 }] }));
        let mut running = item("running");
        running.status = SessionStatus::InProgress;
        file_deleted(&dir.join(DELETED_FILE), &kept("gone", vec![])).unwrap();
        let logs = codex_logs(&dir, &dir, &[item("old"), item("new"), running], 1).unwrap();
        assert_eq!(logs.uncounted, ["old", "thread-old", "gone", "thread-gone"].map(String::from).into());
        assert_eq!(logs.totals, HashSet::from([100]));
    }
}
