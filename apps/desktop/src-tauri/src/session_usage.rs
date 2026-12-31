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
    token_ledger::QUARTER_MS,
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

/// Input not read from cache, output, cache reads, and how much of the first was
/// written to the cache. Two totals are compared without the last, since
/// Carbon's log of a Codex turn has writes as plain input.
pub(crate) type Figures = [u64; 4];

fn same(a: Figures, b: Figures) -> bool {
    a[..3] == b[..3]
}

impl Reading {
    /// The Codex thread's running total, where the reading carries one.
    fn codex_total(&self) -> Option<(i64, Figures)> {
        if self.at == 0 || self.harness != Harness::Codex {
            return None;
        }
        let of = |c: &Counts| {
            let [input, output, reads, writes] =
                [c.input_tokens, c.output_tokens, c.cached_input_tokens, c.cache_write_tokens].map(Option::unwrap_or_default);
            [input + writes, output, reads, writes]
        };
        let total = self.usage.per_model.first().map_or_else(|| of(&self.usage), of);
        (total != [0; 4]).then(|| (self.at.div_euclid(QUARTER_MS), total))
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

fn read_ahead(dir: &Path, items: &[SessionIndexItem], since: i64) {
    session_log::read_ahead(items.iter().map(|item| log_path(dir, item)).filter(|path| !untouched_since(path, since)));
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
    sessions: Vec<CodexLog>,
    /// Every session naming a thread. More than one does while a fork that has
    /// not been sent holds its parent's.
    owners: HashMap<String, Vec<usize>>,
}

struct CodexLog {
    /// The running total at each turn's end, and the quarter hour it ended in.
    /// One list for each thread the turns show: a total never falls within a
    /// thread, and one does not go on past another agent's turn.
    threads: Vec<Vec<(i64, Figures)>>,
    /// The thread a turn is running on, whose tokens the log counts when it ends.
    running: Option<String>,
    /// Not written to since the window opened, so nothing its threads did falls inside it.
    unread: bool,
    deleted: bool,
}

/// One rollout, as the ledger has it.
pub(crate) struct CodexRun<'a> {
    pub thread: &'a str,
    pub by_carbon: bool,
    /// The first and last quarter hours it spent in.
    pub first: i64,
    pub last: i64,
    pub total: Option<Figures>,
}

impl CodexRun<'_> {
    /// Whether the thread could have stood at this total then.
    fn may_have(&self, (at, total): &(i64, Figures)) -> bool {
        (self.first..=self.last + 1).contains(at) && self.total.is_none_or(|last| total[..3].iter().zip(last).all(|(then, last)| *then <= last))
    }
}

/// How much of a rollout a session's log already counts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Counted {
    Nothing,
    /// The thread's running total when the log last held it.
    UpTo(Figures),
    All,
}

/// Whether the rollout ends on one of these totals.
fn ends(totals: &[(i64, Figures)], run: &CodexRun) -> bool {
    totals.iter().any(|(_, total)| run.total.is_some_and(|last| same(*total, last)))
}

fn threads(turns: &[Reading]) -> Vec<Vec<(i64, Figures)>> {
    let mut threads: Vec<Vec<(i64, Figures)>> = vec![Vec::new()];
    for turn in turns {
        let total = turn.codex_total();
        let last = threads.last().and_then(|totals| totals.last());
        let fell = last.zip(total).is_some_and(|((_, last), (_, now))| last[..3].iter().zip(now).any(|(last, now)| now < *last));
        if turn.harness != Harness::Codex || fell {
            threads.push(Vec::new());
        }
        threads.last_mut().into_iter().for_each(|totals| totals.extend(total));
    }
    threads.retain(|totals| !totals.is_empty());
    threads
}

impl CodexLogs {
    /// How much of this rollout a log already counts, `all` being every rollout
    /// there is.
    ///
    /// A log from before it carried Codex's total counts nothing, so its
    /// thread is left to the rollout. That is asked per thread, since one
    /// session can hold an old thread and a new one.
    pub(crate) fn count<'a>(&self, run: &CodexRun, all: impl Iterator<Item = &'a CodexRun<'a>> + Clone) -> Counted {
        let Some(owners) = self.owners.get(run.thread) else {
            // A session that left Codex before `past_threads` was kept names its
            // thread nowhere. Only a rollout Carbon opened, ending when a turn
            // did and on all of its figures, is taken for that thread.
            let ended = run.by_carbon
                && self.sessions.iter().flat_map(|log| &log.threads).flatten().any(|(at, total)| {
                    run.total.is_some_and(|last| same(*total, last)) && (run.last..=run.last + 1).contains(at)
                });
            return if ended { Counted::All } else { Counted::Nothing };
        };
        let mut last: Option<Figures> = None;
        for owner in owners {
            let log = &self.sessions[*owner];
            if log.unread || log.running.as_deref() == Some(run.thread) || log.threads.iter().any(|totals| ends(totals, run)) {
                return Counted::All;
            }
            // Its last turn may never have closed, leaving the rollout past what
            // the log holds. The newest total it could have stood at says how
            // far it was counted, unless that is another of the session's threads.
            let others = all.clone().filter(|other| {
                other.thread != run.thread && self.owners.get(other.thread).is_some_and(|owners| owners.contains(owner))
            });
            for totals in &log.threads {
                let others = others.clone().filter(|other| ends(totals, other));
                let held = totals.iter().filter(|total| run.may_have(total) && !others.clone().any(|other| other.may_have(total)));
                last = last.into_iter().chain(held.map(|(_, total)| *total)).max_by_key(|total| total[..3].iter().sum::<u64>());
            }
        }
        match (last, run.total) {
            (None, _) => Counted::Nothing,
            (Some(_), None) => Counted::All,
            (Some(logged), Some(_)) => Counted::UpTo(logged),
        }
    }

    /// Whether only deleted sessions name it, whose folder went with them.
    pub(crate) fn deleted(&self, thread: &str) -> bool {
        self.owners.get(thread).is_some_and(|owners| owners.iter().all(|owner| self.sessions[*owner].deleted))
    }

    fn file<'a>(&mut self, ids: impl Iterator<Item = &'a String>, log: CodexLog) {
        for id in ids {
            self.owners.entry(id.clone()).or_default().push(self.sessions.len());
        }
        self.sessions.push(log);
    }
}

/// Reads the logs written to since `since`, the same ones the page itself asks for.
pub(crate) fn codex_logs(home: &Path, sessions: &Path, items: &[SessionIndexItem], since: i64) -> anyhow::Result<CodexLogs> {
    let mut logs = CodexLogs::default();
    read_ahead(sessions, items, since);
    for item in items {
        let path = log_path(sessions, item);
        let unread = untouched_since(&path, since);
        let turns = if unread { None } else { session_log::with(&path, |log| readings(log.turns(), created(item)))? };
        logs.file(ids(item), CodexLog {
            threads: threads(&turns.unwrap_or_default()),
            running: item.thread_id.clone().filter(|_| item.status == SessionStatus::InProgress),
            unread,
            deleted: false,
        });
    }
    for entry in read_deleted(&home.join(DELETED_FILE), items)? {
        let log = CodexLog { threads: threads(&entry.turns), running: None, unread: false, deleted: true };
        logs.file(std::iter::once(&entry.id).chain(&entry.threads), log);
    }
    Ok(logs)
}

/// When each Claude Code thread's turns ended, in Unix milliseconds, and
/// whether the log got what they spent: a turn whose agent died reports nothing.
#[derive(Default)]
pub(crate) struct ClaudeTurns(HashMap<String, Vec<(i64, bool)>>);

impl ClaudeTurns {
    /// Whether a log counts what the thread spent at `at`.
    pub(crate) fn count(&self, thread: &str, at: i64) -> bool {
        let turns = self.0.get(thread).into_iter().flatten();
        turns.filter(|(ended, _)| *ended >= at).min_by_key(|(ended, _)| *ended).is_some_and(|(_, counted)| *counted)
    }

    #[cfg(test)]
    pub(crate) fn of(thread: &str, turns: &[(i64, bool)]) -> Self {
        Self(HashMap::from([(thread.to_owned(), turns.to_vec())]))
    }
}

/// Reads the logs of these threads alone, whatever their age. A deleted
/// session kept only the turns that reported.
pub(crate) fn claude_turns(home: &Path, sessions: &Path, items: &[SessionIndexItem], threads: &HashSet<&str>) -> anyhow::Result<ClaudeTurns> {
    let mut found = ClaudeTurns::default();
    if threads.is_empty() {
        return Ok(found);
    }
    let mut file = |ids: Vec<&String>, turns: Vec<(i64, bool)>| {
        for id in ids.into_iter().filter(|id| threads.contains(id.as_str())) {
            found.0.entry(id.clone()).or_default().extend(&turns);
        }
    };
    for item in items.iter().filter(|item| ids(item).any(|id| threads.contains(id.as_str()))) {
        let turns = session_log::with(&log_path(sessions, item), |log| {
            let turns = log.turns().iter().filter(|turn| turn.main && turn.harness == Harness::ClaudeCode);
            turns.filter_map(|turn| Some((turn.at?.timestamp_millis(), turn.usage.is_some()))).collect()
        })?;
        file(ids(item).collect(), turns.unwrap_or_default());
    }
    for entry in read_deleted(&home.join(DELETED_FILE), items)? {
        let turns = entry.turns.iter().filter(|turn| turn.harness == Harness::ClaudeCode).map(|turn| (turn.at, true)).collect();
        file(std::iter::once(&entry.id).chain(&entry.threads).collect(), turns);
    }
    Ok(found)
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

/// Sessions by id from `after` on, `most` turns to a page. In id order, since
/// one deleted or used between two pages must not move the rest. `after` is an
/// id, then how many of its turns were given: a session cut by a page's end goes
/// on in the next under the same id.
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

    // Later pages find them read already.
    if after.is_empty() {
        read_ahead(dir, items, since);
    }
    let (after, given) = after.split_once('#').unwrap_or((after, "0"));
    let given: usize = given.parse().unwrap_or(0);
    let mut rows = Vec::new();
    let mut room = most;
    for (id, from) in sessions.into_iter().filter(|(id, _)| id.as_str() >= after) {
        let (title, model, deleted, mut turns) = match from {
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
        let given = if id == after { given.min(turns.len()) } else { 0 };
        turns.drain(..given);
        if turns.is_empty() {
            continue;
        }
        if room == 0 {
            return Ok((rows, Some(format!("{id}#{given}"))));
        }
        let cut = (turns.len() > room).then(|| format!("{id}#{}", given + room));
        turns.truncate(room);
        room -= turns.len();
        rows.push(SessionUsage { id, title, model, deleted, turns });
        if cut.is_some() {
            return Ok((rows, cut));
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
    fn pages_hold_every_turn_once() {
        let entries = || ["a", "b", "c", "d"].map(|id| kept(id, readings(&completed(), 1))).into();
        let mut seen = Vec::new();
        let mut after = String::new();
        loop {
            let (rows, next) = page(Path::new("/none"), &[], entries(), 1, &after, 4).unwrap();
            seen.push(rows.iter().map(|row| (row.id.clone(), row.turns.len())).collect::<Vec<_>>());
            let Some(next) = next else { break };
            after = next;
        }
        // Three turns each, so a page's end falls inside a session.
        let expected = [vec![("a", 3), ("b", 1)], vec![("b", 2), ("c", 2)], vec![("c", 1), ("d", 3)]];
        assert_eq!(seen, expected.map(|page| page.into_iter().map(|(id, turns)| (id.to_owned(), turns)).collect::<Vec<_>>()));
        assert_eq!(page(Path::new("/none"), &[], entries(), 1, "", usize::MAX).unwrap().0.len(), 4);
    }

    /// A log of Codex turns, each the hour it ended in and the thread's total after it.
    fn codex_log(dir: &Path, id: &str, turns: &[(i64, Option<u64>)]) {
        std::fs::write(dir.join(format!("{id}.jsonl")), codex_turns(turns)).unwrap();
    }

    fn codex_turns(turns: &[(i64, Option<u64>)]) -> String {
        turns
            .iter()
            .map(|(hour, total)| {
                let usage = match total {
                    Some(total) => serde_json::json!({ "perModel": [{ "model": "codex", "inputTokens": total, "outputTokens": 0 }] }),
                    None => serde_json::json!({ "contextWindow": { "usedTokens": 5, "maxTokens": 10 } }),
                };
                let at = DateTime::from_timestamp(hour * 3600, 0).unwrap().to_rfc3339();
                let line = serde_json::json!({ "ts": at, "harness": "codex", "subagent": null, "payload": { "type": "turn_completed", "usage": usage } });
                format!("{line}\n")
            })
            .collect()
    }

    /// The hour every session here was created in.
    const BORN: i64 = 1767225600 / 3600;

    /// A rollout that spent from hour `first` to hour `last` and ended on `total`.
    fn run(thread: &str, first: i64, last: i64, total: u64) -> CodexRun<'_> {
        CodexRun { thread, by_carbon: true, first: first * 4, last: last * 4, total: Some([total, 0, 0, 0]) }
    }

    fn counts(logs: &CodexLogs, run: CodexRun) -> bool {
        logs.count(&run, std::iter::once(&run)) != Counted::Nothing
    }

    #[test]
    fn a_thread_that_died_uncounted_is_not_covered_by_the_one_after_it() {
        let dir = tempdir();
        codex_log(&dir, "s", &[(BORN, None), (BORN, Some(50)), (BORN, Some(100))]);
        let mut session = item("s");
        session.past_threads = vec!["died".into()];
        let logs = codex_logs(&dir, &dir, &[session], 1).unwrap();
        let runs = [run("died", BORN, BORN, 80), run("thread-s", BORN, BORN, 100)];
        assert_eq!(runs.each_ref().map(|run| logs.count(run, runs.iter())), [Counted::Nothing, Counted::All]);
    }

    #[test]
    fn a_thread_that_died_part_counted_adds_only_the_rest() {
        let dir = tempdir();
        let mut session = item("s");
        session.past_threads = vec!["died".into()];
        let runs = [run("died", BORN, BORN, 80), run("thread-s", BORN, BORN, 100)];
        // Told apart by another agent's turn between them, or by a total that fell.
        let claude = codex_turns(&[(BORN, None)]).replace("codex", "claude_code");
        for log in [
            codex_turns(&[(BORN, Some(50))]) + &claude + &codex_turns(&[(BORN, Some(100))]),
            codex_turns(&[(BORN, Some(50)), (BORN, Some(20)), (BORN, Some(100))]),
        ] {
            std::fs::write(dir.join("s.jsonl"), log).unwrap();
            let logs = codex_logs(&dir, &dir, std::slice::from_ref(&session), 1).unwrap();
            assert_eq!(runs.each_ref().map(|run| logs.count(run, runs.iter())), [Counted::UpTo([50, 0, 0, 0]), Counted::All]);
        }
    }

    #[test]
    fn cache_writes_count_as_input_whichever_way_the_log_has_them() {
        let reading = |usage: serde_json::Value| {
            serde_json::from_value::<Reading>(serde_json::json!({ "at": 1, "harness": "codex", "usage": { "perModel": [usage] } })).unwrap()
        };
        let apart = reading(serde_json::json!({ "inputTokens": 94, "outputTokens": 5, "cachedInputTokens": 7, "cacheWriteTokens": 6 }));
        let within = reading(serde_json::json!({ "inputTokens": 100, "outputTokens": 5, "cachedInputTokens": 7 }));
        let [apart, within] = [apart, within].map(|reading| reading.codex_total().unwrap().1);
        assert_eq!((apart, within), ([100, 5, 7, 6], [100, 5, 7, 0]));
        assert!(same(apart, within));
    }

    #[test]
    fn a_thread_is_left_to_its_rollout_only_where_no_log_counted_it() {
        let dir = tempdir();
        codex_log(&dir, "old", &[(BORN + 1, None)]);
        // An old thread, then one from after logs carried the total.
        codex_log(&dir, "both", &[(BORN + 1, None), (BORN + 9, Some(100))]);
        let mut both = item("both");
        both.past_threads = vec!["before".into()];
        let mut running = item("running");
        running.status = SessionStatus::InProgress;
        file_deleted(&dir.join(DELETED_FILE), &kept("gone", vec![])).unwrap();
        let logs = codex_logs(&dir, &dir, &[item("old"), both, running], 1).unwrap();

        assert!(!counts(&logs, run("thread-old", BORN, BORN + 1, 80)));
        assert!(!counts(&logs, run("before", BORN, BORN + 1, 80)));
        assert!(counts(&logs, run("thread-both", BORN + 8, BORN + 9, 100)));
        // Its last turn never closed, so the rollout went past what the log holds.
        assert!(counts(&logs, run("thread-both", BORN + 8, BORN + 20, 130)));
        assert!(counts(&logs, run("thread-running", BORN, BORN + 1, 5)));
        assert!(!counts(&logs, run("thread-gone", BORN, BORN + 1, 80)));
        assert!(logs.deleted("thread-gone") && !logs.deleted("thread-old"));
    }

    #[test]
    fn a_fork_not_yet_sent_never_doubles_its_parent() {
        let dir = tempdir();
        codex_log(&dir, "parent", &[(BORN + 1, Some(100))]);
        codex_log(&dir, "fork", &[(BORN + 1, Some(100))]);
        let mut fork = item("fork");
        fork.created = "2026-01-05T00:00:00Z".into();
        fork.thread_id = Some("thread-parent".into());
        let logs = codex_logs(&dir, &dir, &[item("parent"), fork], 1).unwrap();
        assert!(counts(&logs, run("thread-parent", BORN, BORN + 1, 100)));
        // Deleted unsent, it still names the parent's thread.
        file_deleted(&dir.join(DELETED_FILE), &Deleted { threads: vec!["thread-parent".into()], ..kept("fork", vec![]) }).unwrap();
        let logs = codex_logs(&dir, &dir, &[item("parent")], 1).unwrap();
        assert!(counts(&logs, run("thread-parent", BORN, BORN + 1, 100)));
        assert!(!logs.deleted("thread-parent"));
    }

    #[test]
    fn a_thread_no_session_names_is_known_by_who_when_and_how_much() {
        let dir = tempdir();
        codex_log(&dir, "left", &[(BORN + 2, Some(100))]);
        let mut left = item("left");
        left.thread_id = None;
        // Its turn with the next agent is running, which hides nothing it did before.
        left.status = SessionStatus::InProgress;
        let logs = codex_logs(&dir, &dir, &[left], 1).unwrap();
        assert!(counts(&logs, run("lost", BORN, BORN + 2, 100)));
        assert!(!counts(&logs, CodexRun { by_carbon: false, ..run("terminal", BORN, BORN + 2, 100) }));
        assert!(!counts(&logs, run("later", BORN, BORN + 7, 100)));
        assert!(!counts(&logs, run("other", BORN, BORN + 2, 110)));
    }
}
