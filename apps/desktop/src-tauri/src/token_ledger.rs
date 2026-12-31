//! Every token the agents on this machine have spent, by hour and working
//! directory, for the activity card and the profile (#420).
//!
//! Claude Code and Codex are read from their own records rather than Carbon's
//! logs, so a run in a terminal or another app counts, and so do Codex's
//! subagents. Cache reads count too: they are nearly all of an agent's tokens,
//! and the figure has to agree with what the agents report. Every other
//! harness is read from Carbon's session logs.
//!
//! **Those records are read only once the reader agrees** (#10), the
//! `read_agent_records` setting. Until then nothing in either agent's folder
//! is opened, and the sessions Carbon ran of both are counted off its own logs
//! instead. The gate lives here, in the core, so a headless server holds it too.
//!
//! Neither record is a contract. Both are read a field at a time, and a line
//! that will not parse costs only itself.
//!
//! Counts land in a ledger under the Carbon home, one entry per source file.
//! That keeps a read incremental — Codex alone keeps gigabytes of compressed
//! rollouts — and keeps counting what Claude Code deletes after 30 days.
//!
//! Beside the totals sits what each model spent (#315), which the Usage page
//! draws for the runs Carbon has no log of. **A tally from before that has no
//! `detail` and is read again only while its file exists**; one whose file is
//! gone is the only copy of that count, so `VERSION` must not be raised for it.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs::File,
    io::{BufRead, BufReader, ErrorKind, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::UNIX_EPOCH,
};

use anyhow::Context;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{events::usage::turns_since, harness::Harness, session_log, session_usage::{self, ClaudeTurns, CodexLogs, CodexRun, Counted, Figures}, settings, store, Fail};

/// Raised when what a tally means changes, so every file is read again.
const VERSION: u32 = 1;
const LEDGER_FILE: &str = "token-ledger.json";
pub(crate) const QUARTER_MS: i64 = 900_000;

/// Hours since the Unix epoch, UTC. An hour rather than a day so the reader
/// can file each one under its own local calendar day.
type Hours = BTreeMap<i64, u64>;

/// New input, output, cache reads, cache writes, and tokens the record never split.
type Split = [u64; 5];
/// By working directory, then model, then quarter hour since the epoch, UTC:
/// midnight falls inside an hour in some time zones, and on a quarter in all of
/// them. An empty model is one the record never named.
type Detail = HashMap<String, HashMap<String, BTreeMap<i64, Split>>>;

/// What the agents on this machine spent, per working directory.
#[derive(Debug, Default, Serialize, TS)]
#[ts(export, export_to = "TokenActivity.ts")]
#[serde(rename_all = "camelCase")]
pub(crate) struct TokenActivity {
    pub by_cwd: Vec<CwdTokens>,
    /// Counted in a Carbon log with no readable time.
    pub undated: u64,
    /// Whether Claude Code's and Codex's own records were read. False means
    /// only the sessions Carbon ran of those two are counted.
    pub reads_agent_records: bool,
}

#[derive(Debug, Serialize, TS)]
#[ts(export, export_to = "TokenActivity.ts")]
#[serde(rename_all = "camelCase")]
pub(crate) struct CwdTokens {
    pub cwd: String,
    /// `[hour since the epoch, tokens]`, oldest first.
    pub hours: Vec<(i64, u64)>,
}

/// What Claude Code and Codex spent outside the sessions Carbon has a log of.
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OutsideUsage {
    reads_agent_records: bool,
    runs: Vec<OutsideRuns>,
}

/// Every such run of one agent in one directory.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OutsideRuns {
    harness: Harness,
    starter: Starter,
    /// Empty for a session since deleted, whose folder is not shown again.
    cwd: String,
    /// `[quarter hour since the epoch, model, new input, output, cache reads,
    /// cache writes, tokens of no known kind]`. A count kept by the hour alone
    /// sits at that hour's start.
    spent: Vec<(i64, String, u64, u64, u64, u64, u64)>,
}

#[derive(Default, Serialize, Deserialize)]
struct Ledger {
    version: u32,
    files: HashMap<String, Tally>,
}

/// One source file's counts, and what it takes to read on from where it left off.
#[derive(Default, Clone, Serialize, Deserialize)]
struct Tally {
    path: PathBuf,
    len: u64,
    modified_ms: u64,
    /// Bytes counted so far, always at a line's end. A compressed file is read whole.
    read: u64,
    by_cwd: HashMap<String, Hours>,
    /// Claude Code: the requests this file counted. Claude Code writes a
    /// request's usage once per content block, and a fork or resume copies
    /// it into a second transcript, so each request counts once, here.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    requests: Vec<u64>,
    /// Claude Code: the requests in this file that another had counted first,
    /// where one of the two is a Carbon thread's and the other is not. They stay
    /// counted there, and [`outside`] settles which of the two they are drawn for.
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    shared: HashMap<u64, Shared>,
    /// Codex: the thread's last running total, which the next reading is diffed against.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    total: Option<u64>,
    /// Codex: the thread's working directory, from its first line.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cwd: Option<String>,
    /// What each model spent, adding up to `by_cwd`. `None` where the file was
    /// counted before this was kept.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    detail: Option<Detail>,
    /// Codex: `total`, split.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    total_split: Option<Split>,
    /// Codex: the model the thread is on, which the next reading is filed under.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    #[serde(default, skip_serializing_if = "Starter::is_other")]
    starter: Starter,
}

/// What one request spent.
#[derive(Clone, Serialize, Deserialize)]
struct Shared {
    cwd: String,
    model: String,
    /// Unix milliseconds.
    at: i64,
    split: Split,
}

/// Codex: who opened the thread.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Starter {
    #[default]
    Other,
    Carbon,
    /// An agent inside a thread Carbon opened. It keeps a total of its own,
    /// which the session's log leaves out.
    CarbonSubagent,
}

impl Starter {
    fn is_other(&self) -> bool {
        *self == Self::Other
    }
}

impl Tally {
    /// The first and last quarter hours it spent in.
    fn span(&self) -> Option<(i64, i64)> {
        let quarters: Vec<i64> = match &self.detail {
            Some(detail) => detail.values().flat_map(|models| models.values()).flat_map(|hours| hours.keys().copied()).collect(),
            None => self.by_cwd.values().flat_map(|hours| hours.keys()).flat_map(|hour| [hour * 4, hour * 4 + 3]).collect(),
        };
        Some((*quarters.iter().min()?, *quarters.iter().max()?))
    }

    fn count(&mut self, cwd: String, model: String, quarter: i64, split: Split, tokens: u64) {
        *self.by_cwd.entry(cwd.clone()).or_default().entry(quarter.div_euclid(4)).or_default() += tokens;
        let models = self.detail.get_or_insert_default().entry(cwd).or_default();
        let kept = models.entry(model).or_default().entry(quarter).or_default();
        for (kept, spent) in kept.iter_mut().zip(split) {
            *kept += spent;
        }
    }

    /// Takes a request counted here back out of what was spent, from its own
    /// folder first: a copy can name another. `by_cwd` is left as it is where
    /// `detail` holds the count.
    fn take_off(&mut self, request: &Shared) {
        let Shared { cwd, model, at, split } = request;
        let quarter = at.div_euclid(QUARTER_MS);
        match &mut self.detail {
            Some(detail) => {
                let mut left = *split;
                let mut take = |models: &mut HashMap<String, BTreeMap<i64, Split>>| {
                    let Some(kept) = models.get_mut(model).and_then(|quarters| quarters.get_mut(&quarter)) else { return };
                    for (kept, left) in kept.iter_mut().zip(&mut left) {
                        let taken = (*kept).min(*left);
                        *kept -= taken;
                        *left -= taken;
                    }
                };
                detail.get_mut(cwd).into_iter().for_each(&mut take);
                detail.values_mut().for_each(take);
            }
            None => {
                let mut left: u64 = split.iter().sum();
                let mut take = |hours: &mut Hours| {
                    let Some(kept) = hours.get_mut(&quarter.div_euclid(4)) else { return };
                    let taken = (*kept).min(left);
                    *kept -= taken;
                    left -= taken;
                };
                self.by_cwd.get_mut(cwd).into_iter().for_each(&mut take);
                self.by_cwd.values_mut().for_each(take);
            }
        }
    }

    /// Codex: what it spent past the total its session's log last held, from
    /// its newest spending back.
    fn past(&self, logged: Figures) -> Tally {
        let [fresh, output, reads, writes] = self.total_split.map(figures).unwrap_or_default();
        // Input and cache writes together, as most logs have them. Told apart
        // first, writes the log held as input would be taken from an older day.
        let mut left: Figures = [
            fresh.saturating_sub(logged[0]),
            output.saturating_sub(logged[1]),
            reads.saturating_sub(logged[2]),
            writes.saturating_sub(logged[3]),
        ];
        let mut spent: Vec<(i64, bool, &String, &String, Split)> = Vec::new();
        for (cwd, models) in self.detail.iter().flatten() {
            for (model, quarters) in models {
                // Within a quarter hour, the model it ended on came last.
                let newest = self.model.as_ref() == Some(model);
                spent.extend(quarters.iter().map(|(quarter, split)| (*quarter, newest, cwd, model, *split)));
            }
        }
        spent.sort_by(|a, b| b.cmp(a));
        let mut past = Tally { starter: self.starter, detail: Some(Detail::default()), ..Tally::default() };
        for (quarter, _, cwd, model, split) in spent {
            let [input, output, reads, writes, _] = split;
            let fresh = (input + writes).min(left[0]);
            let written = writes.min(left[3]).min(fresh).max(fresh.saturating_sub(input));
            let taken = [fresh - written, output.min(left[1]), reads.min(left[2]), written, 0];
            left = [left[0] - fresh, left[1] - taken[1], left[2] - taken[2], left[3].saturating_sub(written)];
            past.count(cwd.clone(), model.clone(), quarter, taken, taken.iter().sum());
        }
        past
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Source {
    Claude,
    Codex,
}

struct Found {
    key: String,
    path: PathBuf,
    source: Source,
}

static LEDGER: Mutex<Option<Ledger>> = Mutex::new(None);

/// Bumped by every no. A read that began before one must not save what it
/// read, or a long first read would write the ledger back after it was deleted.
static REVOKED: AtomicU64 = AtomicU64::new(0);

/// Whether the reader has agreed to the ledger reading Claude Code's and
/// Codex's records; `None` where they have never answered.
pub(crate) async fn agent_records_reading() -> Result<Option<bool>, Fail> {
    Ok(settings::read().await.read_agent_records)
}

/// Records the reader's answer. A no deletes the ledger, which holds nothing
/// but what was read from those folders.
pub(crate) async fn set_agent_records_reading(on: bool) -> Result<(), Fail> {
    settings::update(|s| s.read_agent_records = Some(on)).await?;
    if !on {
        let path = store::get_home_app_dir().await?.join(LEDGER_FILE);
        REVOKED.fetch_add(1, Ordering::SeqCst);
        tokio::task::spawn_blocking(move || forget(&mut LEDGER.lock().unwrap_or_else(|e| e.into_inner()), &path))
            .await
            .context("could not delete the token ledger")??;
    }
    Ok(())
}

fn forget(ledger: &mut Option<Ledger>, path: &Path) -> anyhow::Result<()> {
    *ledger = None;
    match std::fs::remove_file(path) {
        Err(e) if e.kind() != ErrorKind::NotFound => Err(e).context("could not delete the token ledger"),
        _ => Ok(()),
    }
}

/// Reads on from where each file was left, saves the ledger, and answers the totals.
pub(crate) async fn token_activity() -> Result<TokenActivity, Fail> {
    let items = store::cached_index().await?;
    let sessions = store::get_sessions_dir().await?;
    let records = Records::ask().await?;
    let activity = tokio::task::spawn_blocking(move || -> anyhow::Result<TokenActivity> {
        let carbon = session_usage::carbon_threads(&records.home, &items)?;
        let read = records.read(&carbon, |ledger| {
            let mut by_cwd: HashMap<String, Hours> = HashMap::new();
            for tally in ledger.files.values() {
                merge(&mut by_cwd, &tally.by_cwd);
            }
            Ok(by_cwd)
        })?;
        let reads_agent_records = read.is_some();
        let mut by_cwd = read.unwrap_or_default();
        let undated = carbon_logs(&items, &sessions, !reads_agent_records, &mut by_cwd)?;

        let mut by_cwd: Vec<CwdTokens> = by_cwd
            .into_iter()
            .filter(|(_, hours)| !hours.is_empty())
            .map(|(cwd, hours)| CwdTokens { cwd, hours: hours.into_iter().collect() })
            .collect();
        by_cwd.sort_by(|a, b| a.cwd.cmp(&b.cwd));
        Ok(TokenActivity { by_cwd, undated, reads_agent_records })
    })
    .await
    .context("could not count token usage")??;
    Ok(activity)
}

/// Everything the agents' records hold since `since` that no session log
/// covers, for the Usage page. `since` is in Unix milliseconds.
pub(crate) async fn outside_usage(since: i64) -> Result<OutsideUsage, Fail> {
    let items = store::cached_index().await?;
    let sessions = store::get_sessions_dir().await?;
    let records = Records::ask().await?;
    let usage = tokio::task::spawn_blocking(move || -> anyhow::Result<OutsideUsage> {
        let carbon = session_usage::carbon_threads(&records.home, &items)?;
        let runs = records.read(&carbon, |ledger| {
            let logs = session_usage::codex_logs(&records.home, &sessions, &items, since)?;
            let noted: HashSet<&str> = shared(ledger, &carbon).iter().map(|(thread, ..)| *thread).collect();
            let turns = session_usage::claude_turns(&records.home, &sessions, &items, &noted)?;
            Ok(outside(ledger, &carbon, &logs, &turns, since))
        })?;
        Ok(OutsideUsage { reads_agent_records: runs.is_some(), runs: runs.unwrap_or_default() })
    })
    .await
    .context("could not count usage outside Carbon")??;
    Ok(usage)
}

fn outside(ledger: &Ledger, carbon: &HashSet<String>, logs: &CodexLogs, turns: &ClaudeTurns, since: i64) -> Vec<OutsideRuns> {
    let threads: Vec<(CodexRun, &Tally)> = ledger
        .files
        .iter()
        .filter_map(|(key, tally)| {
            let ("codex", thread) = run_of(key)? else { return None };
            let (first, last) = tally.span()?;
            let total = tally.total_split.map(figures);
            Some((CodexRun { thread, by_carbon: tally.starter == Starter::Carbon, first, last, total }, tally))
        })
        .collect();
    // Those a log holds a part of, down to the rest.
    let mut trimmed: Vec<(bool, Starter, bool, Tally)> = Vec::new();
    let mut whole: Vec<(bool, Starter, bool, &Tally)> = Vec::new();
    for (run, tally) in &threads {
        let ours = carbon.contains(run.thread);
        let starter = if ours { Starter::Carbon } else { tally.starter };
        let deleted = ours && logs.deleted(run.thread);
        match logs.count(run, threads.iter().map(|(run, _)| run)) {
            Counted::All => {}
            Counted::UpTo(logged) => trimmed.push((true, starter, deleted, tally.past(logged))),
            Counted::Nothing => whole.push((true, starter, deleted, tally)),
        }
    }

    let claude: Vec<(&str, &Tally)> = ledger
        .files
        .iter()
        .filter_map(|(key, tally)| match run_of(key)? {
            ("claude", thread) => Some((thread, tally)),
            _ => None,
        })
        .collect();
    let shared = shared(ledger, carbon);
    let counted: HashMap<u64, &Shared> =
        shared.iter().filter(|(thread, _, spent)| turns.count(thread, spent.at)).map(|(_, request, spent)| (*request, *spent)).collect();
    // What Carbon's threads counted first and no log got: drawn for one of the
    // runs outside it, as where that run had counted it.
    let mut missed: HashSet<u64> = shared.iter().map(|(_, request, _)| *request).filter(|request| !counted.contains_key(request)).collect();
    for (_, tally) in claude.into_iter().filter(|(thread, _)| !carbon.contains(*thread)) {
        let held: Vec<&Shared> = match counted.is_empty() {
            true => Vec::new(),
            false => tally.requests.iter().filter_map(|request| counted.get(request).copied()).collect(),
        };
        let missing: Vec<&Shared> = tally.shared.iter().filter(|(request, _)| missed.remove(request)).map(|(_, spent)| spent).collect();
        if held.is_empty() && missing.is_empty() {
            whole.push((false, tally.starter, false, tally));
            continue;
        }
        let mut tally = tally.clone();
        held.into_iter().for_each(|request| tally.take_off(request));
        trimmed.push((false, tally.starter, false, tally));
        if !missing.is_empty() {
            let mut added = Tally::default();
            for Shared { cwd, model, at, split } in missing {
                added.count(cwd.clone(), model.clone(), at.div_euclid(QUARTER_MS), *split, split.iter().sum());
            }
            trimmed.push((false, Starter::Other, false, added));
        }
    }

    let mut runs: BTreeMap<(bool, Starter, &str), BTreeMap<(i64, &str), Split>> = BTreeMap::new();
    let trimmed = trimmed.iter().map(|(codex, starter, deleted, tally)| (*codex, *starter, *deleted, tally));
    for (codex, starter, deleted, tally) in whole.into_iter().chain(trimmed) {
        let mut add = |cwd, quarter: i64, model, split: Split| {
            // A request taken off can leave nothing behind.
            if quarter * QUARTER_MS < since || split == Split::default() {
                return;
            }
            let cwd = if deleted { "" } else { cwd };
            let spent = runs.entry((codex, starter, cwd)).or_default().entry((quarter, model)).or_default();
            for (kept, tokens) in spent.iter_mut().zip(split) {
                *kept += tokens;
            }
        };
        match &tally.detail {
            Some(detail) => {
                for (cwd, models) in detail {
                    for (model, quarters) in models {
                        quarters.iter().for_each(|(quarter, split)| add(cwd, *quarter, model, *split));
                    }
                }
            }
            None => {
                for (cwd, hours) in &tally.by_cwd {
                    hours.iter().for_each(|(hour, tokens)| add(cwd, *hour * 4, "", unsplit(*tokens)));
                }
            }
        }
    }
    runs.into_iter()
        .map(|((codex, starter, cwd), spent)| OutsideRuns {
            harness: if codex { Harness::Codex } else { Harness::ClaudeCode },
            starter,
            cwd: cwd.to_owned(),
            spent: spent
                .into_iter()
                .map(|((quarter, model), [input, output, reads, writes, unsplit])| (quarter, model.to_owned(), input, output, reads, writes, unsplit))
                .collect(),
        })
        .collect()
}

/// Every request that a Carbon thread's file and one outside Carbon both hold,
/// with the Carbon thread. Twice where two of Carbon's hold it.
fn shared<'a>(ledger: &'a Ledger, carbon: &HashSet<String>) -> Vec<(&'a str, u64, &'a Shared)> {
    let claude = || {
        ledger.files.iter().filter_map(|(key, tally)| match run_of(key)? {
            ("claude", thread) => Some((thread, tally, carbon.contains(thread))),
            _ => None,
        })
    };
    let noted: HashMap<u64, &Shared> =
        claude().filter(|(.., ours)| !ours).flat_map(|(_, tally, _)| &tally.shared).map(|(request, spent)| (*request, spent)).collect();
    let mut found = Vec::new();
    for (thread, tally, _) in claude().filter(|(.., ours)| *ours) {
        found.extend(tally.shared.iter().map(|(request, spent)| (thread, *request, spent)));
        if !noted.is_empty() {
            found.extend(tally.requests.iter().filter_map(|request| Some((thread, *request, *noted.get(request)?))));
        }
    }
    found
}

/// A thread's total as [`CodexLogs`] compares it.
fn figures([input, output, reads, writes, _]: Split) -> Figures {
    [input + writes, output, reads, writes]
}

fn unsplit(tokens: u64) -> Split {
    [0, 0, 0, 0, tokens]
}

/// The agent and the thread a ledger key names: `claude:<project>/<thread>.jsonl`,
/// `claude:<project>/<thread>/…` for its subagents, or `codex:rollout-<time>-<thread>`.
fn run_of(key: &str) -> Option<(&str, &str)> {
    let (agent, rest) = key.split_once(':')?;
    let thread = match agent {
        "claude" => rest.split(['/', '\\']).nth(1)?.trim_end_matches(".jsonl"),
        _ => rest.get(rest.len().checked_sub(36)?..)?,
    };
    Some((agent, thread))
}

/// One read of the agents' records, holding the answer it was begun under.
struct Records {
    answer: Option<bool>,
    revoked: u64,
    home: Arc<Path>,
}

impl Records {
    async fn ask() -> Result<Self, Fail> {
        // Taken before the answer, so a no landing between the two is seen.
        let revoked = REVOKED.load(Ordering::SeqCst);
        let answer = settings::read().await.read_agent_records;
        Ok(Self { answer, revoked, home: store::get_home_app_dir().await?.into() })
    }

    /// Brings the ledger up to date and answers what `take` makes of it, or
    /// `None` where the reader has not agreed. Blocks on the disk.
    fn read<T>(&self, carbon: &HashSet<String>, take: impl FnOnce(&Ledger) -> anyhow::Result<T>) -> anyhow::Result<Option<T>> {
        let mut guard = LEDGER.lock().unwrap_or_else(|e| e.into_inner());
        let revoked = || REVOKED.load(Ordering::SeqCst) != self.revoked;
        agent_records(&mut guard, self.answer, &self.home.join(LEDGER_FILE), sources, carbon, &revoked, take)
    }
}

/// Answers what `take` makes of Claude Code's and Codex's own records, or
/// `None` where the reader has not agreed. `revoked` answers true once the
/// reader says no, which stops a read at its next file, saves nothing, and
/// throws away what `take` had already made.
fn agent_records<T>(
    slot: &mut Option<Ledger>,
    answer: Option<bool>,
    path: &Path,
    found: impl FnOnce() -> Vec<Found>,
    carbon: &HashSet<String>,
    revoked: &(dyn Fn() -> bool + Sync),
    take: impl FnOnce(&Ledger) -> anyhow::Result<T>,
) -> anyhow::Result<Option<T>> {
    match answer {
        Some(true) if !revoked() => {
            let ledger = slot.get_or_insert_with(|| load(path));
            let changed = refresh(ledger, &found(), carbon, revoked);
            if !revoked() {
                if changed {
                    let json = serde_json::to_vec(&*ledger)?;
                    let temp = path.with_extension("json.tmp");
                    std::fs::write(&temp, json).context("could not save the token ledger")?;
                    std::fs::rename(&temp, path).context("could not save the token ledger")?;
                }
                let taken = take(ledger)?;
                if !revoked() {
                    return Ok(Some(taken));
                }
            }
            forget(slot, path).map(|()| None)
        }
        // Never answered: a ledger from before the question is kept unread,
        // so agreeing later costs no full read.
        None => Ok(None),
        // A no given through another home sharing these settings, as dev
        // worktrees do, still takes this home's ledger with it.
        _ => forget(slot, path).map(|()| None),
    }
}

/// Counts Carbon's own session logs into `by_cwd` and answers what had no
/// time. Claude Code and Codex sessions are left to those agents' records
/// unless `with_claude_and_codex`, since a session Carbon ran is in them too.
fn carbon_logs(
    items: &[store::SessionIndexItem],
    sessions: &Path,
    with_claude_and_codex: bool,
    by_cwd: &mut HashMap<String, Hours>,
) -> anyhow::Result<u64> {
    let mut undated = 0;
    let counted = || items.iter().filter(|item| with_claude_and_codex || !matches!(item.harness, Harness::ClaudeCode | Harness::Codex));
    let path = |item: &store::SessionIndexItem| sessions.join(format!("{}.jsonl", item.session_id));
    session_log::read_ahead(counted().map(path));
    for item in counted() {
        let hours = by_cwd.entry(item.cwd.clone()).or_default();
        session_log::with(&path(item), |log| {
            for turn in turns_since(log.turns(), &item.created) {
                let tokens = turn.fresh + turn.cache_read;
                match turn.at {
                    Some(at) if tokens > 0 => *hours.entry(at.timestamp().div_euclid(3600)).or_default() += tokens,
                    None => undated += tokens,
                    _ => {}
                }
            }
        })
        .context("could not read recorded token usage")?;
    }
    Ok(undated)
}

fn load(path: &Path) -> Ledger {
    std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Ledger>(&bytes).ok())
        .filter(|ledger| ledger.version == VERSION)
        .unwrap_or(Ledger { version: VERSION, files: HashMap::new() })
}

fn merge(into: &mut HashMap<String, Hours>, from: &HashMap<String, Hours>) {
    for (cwd, hours) in from {
        let target = into.entry(cwd.clone()).or_default();
        for (hour, tokens) in hours {
            *target.entry(*hour).or_default() += tokens;
        }
    }
}

/// Every file either agent keeps its usage in.
fn sources() -> Vec<Found> {
    let home = std::env::home_dir();
    let dir = |var: &str, default: &str| {
        std::env::var_os(var).map(PathBuf::from).or_else(|| home.as_ref().map(|h| h.join(default)))
    };
    let mut found = Vec::new();

    if let Some(root) = dir("CLAUDE_CONFIG_DIR", ".claude").map(|d| d.join("projects")) {
        // A project folder, then a session's own folder holding its subagents.
        walk(&root, 4, &mut |path| {
            if path.extension().is_some_and(|e| e == "jsonl") {
                let rel = path.strip_prefix(&root).unwrap_or(path);
                found.push(Found { key: format!("claude:{}", rel.display()), path: path.to_owned(), source: Source::Claude });
            }
        });
    }

    if let Some(root) = dir("CODEX_HOME", ".codex") {
        // Keyed by thread rather than path, since Codex compresses a rollout
        // and archives it, and each move must replace the count, not add to it.
        let mut codex: HashMap<String, PathBuf> = HashMap::new();
        for sub in ["sessions", "archived_sessions"] {
            walk(&root.join(sub), 4, &mut |path| {
                let Some(name) = path.file_name().and_then(|n| n.to_str()) else { return };
                let Some(stem) = name.strip_suffix(".jsonl.zst").or_else(|| name.strip_suffix(".jsonl")) else { return };
                let keep = codex.get(stem).is_none_or(|kept| !is_compressed(kept));
                if keep {
                    codex.insert(stem.to_owned(), path.to_owned());
                }
            });
        }
        found.extend(codex.into_iter().map(|(stem, path)| Found { key: format!("codex:{stem}"), path, source: Source::Codex }));
    }
    found
}

fn walk(dir: &Path, depth: u8, visit: &mut impl FnMut(&Path)) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        match entry.file_type() {
            Ok(t) if t.is_dir() && depth > 0 => walk(&path, depth - 1, visit),
            Ok(t) if t.is_file() => visit(&path),
            _ => {}
        }
    }
}

fn is_compressed(path: &Path) -> bool {
    path.extension().is_some_and(|e| e == "zst")
}

/// Brings every tally up to date with its file, stopping between files once
/// `stop` answers true. Answers whether anything changed. `carbon` names the
/// threads a session's log already counts.
fn refresh(ledger: &mut Ledger, found: &[Found], carbon: &HashSet<String>, stop: &(dyn Fn() -> bool + Sync)) -> bool {
    let (claude, codex): (Vec<&Found>, Vec<&Found>) = found.iter().partition(|f| f.source == Source::Claude);
    let mut changed = refresh_claude(ledger, claude, carbon, stop);
    if stop() {
        return changed;
    }

    // Codex keeps no state across files, so its rollouts — most of the
    // bytes, and compressed — are read in parallel.
    let stale: Vec<(&Found, Stat, Tally)> = codex
        .into_iter()
        .filter_map(|file| {
            let tally = ledger.files.get(&file.key).cloned().unwrap_or_default();
            stat(&file.path).filter(|s| !current(&tally, file, *s)).map(|stat| (file, stat, tally))
        })
        .collect();
    if !stale.is_empty() && !stop() {
        changed = true;
        let workers = std::thread::available_parallelism().map_or(4, |n| n.get());
        let chunk = stale.len().div_ceil(workers);
        let done: Vec<(String, Tally)> = std::thread::scope(|scope| {
            let handles: Vec<_> = stale
                .chunks(chunk)
                .map(|part| {
                    scope.spawn(move || {
                        part.iter()
                            .take_while(|_| !stop())
                            .map(|(file, stat, tally)| {
                                let mut tally = tally.clone();
                                let from_start = !reads_on(&tally, file, *stat);
                                update(&mut tally, file, *stat, from_start, &mut Seen::default());
                                (file.key.clone(), tally)
                            })
                            .collect::<Vec<_>>()
                    })
                })
                .collect();
            handles.into_iter().flat_map(|h| h.join().unwrap_or_default()).collect()
        });
        ledger.files.extend(done);
    }
    changed
}

/// The requests counted so far, and whether a run outside Carbon counted each.
#[derive(Default)]
struct Seen {
    held: HashMap<u64, bool>,
    /// Whether the file being read is a Carbon thread's.
    ours: bool,
}

/// A request belongs to the first file that counted it, and never moves: that
/// file may be gone or may not open by the time another holds it too. The later
/// one notes it where just one of them is Carbon's ([`Tally::shared`]), so the
/// order they are read in changes nothing that is drawn.
fn refresh_claude(ledger: &mut Ledger, claude: Vec<&Found>, carbon: &HashSet<String>, stop: &dyn Fn() -> bool) -> bool {
    let is_ours = |key: &str| run_of(key).is_some_and(|(_, thread)| carbon.contains(thread));
    let stale: Vec<(&Found, Stat, bool)> = claude
        .into_iter()
        .filter_map(|file| Some((file, stat(&file.path)?, is_ours(&file.key))))
        .filter(|(file, stat, _)| !ledger.files.get(&file.key).is_some_and(|tally| current(tally, file, *stat)))
        .collect();
    if stale.is_empty() {
        return false;
    }

    let mut seen = Seen::default();
    for (key, tally) in &ledger.files {
        let outside = !is_ours(key);
        seen.held.extend(tally.requests.iter().map(|request| (*request, outside)));
    }
    let mut changed = false;
    for (file, stat, ours) in stale {
        if stop() {
            break;
        }
        seen.ours = ours;
        let tally = ledger.files.entry(file.key.clone()).or_default();
        let from_start = !reads_on(tally, file, stat);
        changed |= update(tally, file, stat, from_start, &mut seen);
    }
    changed
}

/// A file's length and when it was last written, in milliseconds.
type Stat = (u64, u64);

fn stat(path: &Path) -> Option<Stat> {
    let meta = std::fs::metadata(path).ok()?;
    let modified = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64;
    Some((meta.len(), modified))
}

fn current(tally: &Tally, file: &Found, (len, modified): Stat) -> bool {
    tally.detail.is_some() && tally.path == file.path && tally.len == len && tally.modified_ms == modified
}

/// Whether the file is the one counted with more on its end. Not where it
/// moved, was compressed, is shorter than what was read, or was counted before
/// models were: that one is read from the start.
fn reads_on(tally: &Tally, file: &Found, (len, _): Stat) -> bool {
    tally.detail.is_some() && tally.path == file.path && !is_compressed(&file.path) && len >= tally.read
}

/// Reads on from where the tally stopped, or from the start. A file that is
/// gone keeps its tally, and so does one that fails a read from the start.
/// Answers whether it was read.
fn update(tally: &mut Tally, file: &Found, stat: Stat, from_start: bool, seen: &mut Seen) -> bool {
    let before = from_start.then(|| {
        for request in &tally.requests {
            seen.held.remove(request);
        }
        let fresh = Tally { path: file.path.clone(), detail: Some(Detail::default()), ..Tally::default() };
        std::mem::replace(tally, fresh)
    });
    if let Err(e) = read_lines(tally, file, seen) {
        eprintln!("[token ledger] {}: {e}", file.path.display());
        if let Some(before) = before {
            for request in &tally.requests {
                seen.held.remove(request);
            }
            seen.held.extend(before.requests.iter().map(|request| (*request, !seen.ours)));
            *tally = before;
        }
        return false;
    }
    (tally.len, tally.modified_ms) = stat;
    true
}

fn read_lines(tally: &mut Tally, file: &Found, seen: &mut Seen) -> std::io::Result<()> {
    let mut handle = File::open(&file.path)?;
    let compressed = is_compressed(&file.path);
    let reader: Box<dyn Read> = if compressed {
        Box::new(zstd::stream::read::Decoder::new(handle)?)
    } else {
        handle.seek(SeekFrom::Start(tally.read))?;
        Box::new(handle)
    };
    let mut reader = BufReader::with_capacity(1 << 20, reader);
    let mut line = Vec::new();
    loop {
        line.clear();
        let n = reader.read_until(b'\n', &mut line)?;
        // A line still being written is left for the next read.
        if n == 0 || (!compressed && line.last() != Some(&b'\n')) {
            break;
        }
        tally.read += n as u64;
        match file.source {
            Source::Claude => claude_line(tally, &line, seen),
            Source::Codex => codex_line(tally, &line),
        }
    }
    Ok(())
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack.windows(needle.len()).any(|w| w == needle)
}

fn millis_of(timestamp: &str) -> Option<i64> {
    Some(chrono::DateTime::parse_from_rfc3339(timestamp).ok()?.timestamp_millis())
}

fn quarter_of(timestamp: &str) -> Option<i64> {
    Some(millis_of(timestamp)?.div_euclid(QUARTER_MS))
}

/// For what only adds to a count: a shape never seen before must not cost the
/// line its tokens, which a count from before that field was read still holds.
fn lenient<'de, D: serde::Deserializer<'de>, T: serde::de::DeserializeOwned>(from: D) -> Result<Option<T>, D::Error> {
    Ok(serde_json::from_value(serde_json::Value::deserialize(from)?).ok())
}

/// FNV-1a: the hashes are saved, so they must not change between builds,
/// which std's hasher does not promise.
fn fnv(parts: &[&str]) -> u64 {
    let mut hash = 0xcbf29ce484222325u64;
    for part in parts {
        for byte in part.bytes().chain([0]) {
            hash ^= byte as u64;
            hash = hash.wrapping_mul(0x100000001b3);
        }
    }
    hash
}

fn claude_line(tally: &mut Tally, line: &[u8], seen: &mut Seen) {
    #[derive(Deserialize)]
    struct Line {
        #[serde(rename = "type")]
        kind: Option<String>,
        timestamp: Option<String>,
        cwd: Option<String>,
        #[serde(rename = "requestId")]
        request_id: Option<String>,
        message: Option<Message>,
    }
    #[derive(Deserialize)]
    struct Message {
        id: Option<String>,
        #[serde(default, deserialize_with = "lenient")]
        model: Option<String>,
        usage: Option<ClaudeUsage>,
    }
    #[derive(Deserialize)]
    struct ClaudeUsage {
        input_tokens: Option<u64>,
        cache_creation_input_tokens: Option<u64>,
        cache_read_input_tokens: Option<u64>,
        output_tokens: Option<u64>,
    }

    if !contains(line, b"\"usage\"") || !contains(line, b"\"assistant\"") {
        return;
    }
    let Ok(parsed) = serde_json::from_slice::<Line>(line) else { return };
    if parsed.kind.as_deref() != Some("assistant") {
        return;
    }
    let Some(Message { id, model, usage: Some(usage) }) = parsed.message else { return };
    let Some(at) = parsed.timestamp.as_deref().and_then(millis_of) else { return };
    let split = [usage.input_tokens, usage.output_tokens, usage.cache_read_input_tokens, usage.cache_creation_input_tokens, None]
        .map(Option::unwrap_or_default);
    let (cwd, model) = (parsed.cwd.unwrap_or_default(), model.unwrap_or_default());
    if let (Some(id), Some(request)) = (&id, &parsed.request_id) {
        let key = fnv(&[id, request]);
        if let Some(outside) = seen.held.get(&key) {
            // A request repeats once per content block, and its first is the one counted.
            if *outside == seen.ours {
                tally.shared.entry(key).or_insert(Shared { cwd, model, at, split });
            }
            return;
        }
        seen.held.insert(key, !seen.ours);
        tally.requests.push(key);
    }
    let tokens = split.iter().sum();
    if tokens > 0 {
        tally.count(cwd, model, at.div_euclid(QUARTER_MS), split, tokens);
    }
}

fn codex_line(tally: &mut Tally, line: &[u8]) {
    #[derive(Deserialize)]
    struct Line {
        timestamp: Option<String>,
        #[serde(rename = "type")]
        kind: Option<String>,
        payload: Option<Payload>,
    }
    #[derive(Deserialize)]
    struct Payload {
        #[serde(rename = "type")]
        kind: Option<String>,
        cwd: Option<String>,
        #[serde(default, deserialize_with = "lenient")]
        model: Option<String>,
        #[serde(default, deserialize_with = "lenient")]
        originator: Option<String>,
        source: Option<serde_json::Value>,
        info: Option<Info>,
    }
    #[derive(Deserialize)]
    struct Info {
        total_token_usage: Option<Counts>,
        last_token_usage: Option<Counts>,
    }
    // `input_tokens` already holds what was read from and written to the cache.
    #[derive(Deserialize)]
    struct Counts {
        input_tokens: Option<u64>,
        #[serde(default, deserialize_with = "lenient")]
        cached_input_tokens: Option<u64>,
        #[serde(default, deserialize_with = "lenient")]
        cache_write_input_tokens: Option<u64>,
        output_tokens: Option<u64>,
        total_tokens: Option<u64>,
    }
    impl Counts {
        fn total(&self) -> u64 {
            self.total_tokens.unwrap_or(self.input_tokens.unwrap_or(0) + self.output_tokens.unwrap_or(0))
        }
        fn split(&self) -> Split {
            let (reads, writes) = (self.cached_input_tokens.unwrap_or(0), self.cache_write_input_tokens.unwrap_or(0));
            [self.input_tokens.unwrap_or(0).saturating_sub(reads + writes), self.output_tokens.unwrap_or(0), reads, writes, 0]
        }
    }

    let meta = tally.cwd.is_none() && contains(line, b"\"session_meta\"");
    // Named at the line's start, where looking costs nothing on a long line.
    let turn = contains(&line[..line.len().min(160)], b"\"turn_context\"");
    if !meta && !turn && !contains(line, b"\"token_count\"") {
        return;
    }
    let Ok(parsed) = serde_json::from_slice::<Line>(line) else { return };
    let Some(payload) = parsed.payload else { return };
    if parsed.kind.as_deref() == Some("session_meta") {
        if payload.originator.is_some_and(|by| by == "carbon") {
            let subagent = payload.source.is_some_and(|source| source.get("subagent").is_some());
            tally.starter = if subagent { Starter::CarbonSubagent } else { Starter::Carbon };
        }
        tally.cwd = tally.cwd.take().or(payload.cwd);
        return;
    }
    if parsed.kind.as_deref() == Some("turn_context") {
        tally.model = payload.model.or(tally.model.take());
        return;
    }
    if payload.kind.as_deref() != Some("token_count") {
        return;
    }
    let Some(Info { total_token_usage: Some(total), last_token_usage }) = payload.info else { return };
    let Some(quarter) = parsed.timestamp.as_deref().and_then(quarter_of) else { return };
    let (total, split) = (total.total(), total.split());
    let (last, last_split) = last_token_usage.map_or_default(|l| (l.total(), l.split()));
    // The running total is what is diffed: Codex repeats a reading with
    // nothing new in it. A first reading, or one below the last, counts only
    // its own call, so a thread carried over from another file is not counted twice.
    let (spent, spent_split) = match (tally.total, tally.total_split) {
        (Some(before), Some(was)) if total >= before => {
            (total - before, std::array::from_fn(|i| split[i].saturating_sub(was[i])))
        }
        _ if last <= total => (last, last_split),
        _ => (total, split),
    };
    tally.total = Some(total);
    tally.total_split = Some(split);
    if spent > 0 {
        // Codex can raise the total while a part of it falls, or give a total alone.
        let spent_split = if spent_split.iter().sum::<u64>() == spent { spent_split } else { unsplit(spent) };
        let (cwd, model) = (tally.cwd.clone().unwrap_or_default(), tally.model.clone().unwrap_or_default());
        tally.count(cwd, model, quarter, spent_split, spent);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tempdir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("carbon-ledger-{}-{}", std::process::id(), uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write(dir: &Path, name: &str, lines: &[String]) -> PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, lines.iter().map(|l| format!("{l}\n")).collect::<String>()).unwrap();
        path
    }

    fn found(path: &Path, source: Source) -> Found {
        Found { key: path.display().to_string(), path: path.to_owned(), source }
    }

    fn total(ledger: &Ledger) -> u64 {
        ledger.files.values().flat_map(|t| t.by_cwd.values()).flat_map(|h| h.values()).sum()
    }

    fn assistant(id: &str, request: &str, at: &str, read: u64) -> String {
        serde_json::json!({
            "type": "assistant", "timestamp": at, "cwd": "/p", "requestId": request,
            "message": { "id": id, "usage": {
                "input_tokens": 1, "cache_creation_input_tokens": 10,
                "cache_read_input_tokens": read, "output_tokens": 5 } },
        })
        .to_string()
    }

    /// A thread whose log counted its one turn, long after everything here.
    fn reported(thread: &str) -> ClaudeTurns {
        ClaudeTurns::of(thread, &[(i64::MAX, true)])
    }

    fn token_count(at: &str, total: u64, last: u64) -> String {
        serde_json::json!({
            "timestamp": at, "type": "event_msg",
            "payload": { "type": "token_count", "info": {
                "total_token_usage": { "input_tokens": total, "total_tokens": total },
                "last_token_usage": { "input_tokens": last, "total_tokens": last } } },
        })
        .to_string()
    }

    #[test]
    fn a_claude_request_counts_once_across_lines_and_files() {
        let dir = tempdir();
        let a = write(&dir, "a.jsonl", &[
            assistant("m1", "r1", "2026-12-01T10:00:00Z", 1000),
            // The same request again, once per content block.
            assistant("m1", "r1", "2026-12-01T10:00:01Z", 1000),
            assistant("m2", "r2", "2026-12-01T11:30:00Z", 2000),
        ]);
        // A fork's copy of the first request.
        let b = write(&dir, "b.jsonl", &[assistant("m1", "r1", "2026-12-01T10:00:00Z", 1000)]);
        let mut ledger = Ledger::default();
        assert!(refresh(&mut ledger, &[found(&a, Source::Claude), found(&b, Source::Claude)], &HashSet::new(), &|| false));
        assert_eq!(total(&ledger), 1016 + 2016);

        let hours = &ledger.files[&a.display().to_string()].by_cwd["/p"];
        let ten = quarter_of("2026-12-01T10:00:00Z").unwrap() / 4;
        assert_eq!(hours.iter().map(|(h, t)| (*h, *t)).collect::<Vec<_>>(), [(ten, 1016), (ten + 1, 2016)]);
    }

    #[test]
    fn a_grown_file_is_read_on_from_where_it_stopped() {
        let dir = tempdir();
        let first = assistant("m1", "r1", "2026-12-01T10:00:00Z", 100);
        let path = write(&dir, "a.jsonl", std::slice::from_ref(&first));
        let mut ledger = Ledger::default();
        let files = [found(&path, Source::Claude)];
        refresh(&mut ledger, &files, &HashSet::new(), &|| false);
        assert!(!refresh(&mut ledger, &files, &HashSet::new(), &|| false), "an untouched file is not read again");

        // Half a line, as a file being written looks.
        let second = assistant("m2", "r2", "2026-12-01T10:05:00Z", 200);
        let (head, tail) = second.split_at(20);
        std::fs::write(&path, format!("{first}\n{head}")).unwrap();
        refresh(&mut ledger, &files, &HashSet::new(), &|| false);
        assert_eq!(total(&ledger), 116);
        std::fs::write(&path, format!("{first}\n{head}{tail}\n")).unwrap();
        refresh(&mut ledger, &files, &HashSet::new(), &|| false);
        assert_eq!(total(&ledger), 116 + 216);
    }

    #[test]
    fn a_codex_thread_counts_what_its_running_total_added() {
        let dir = tempdir();
        let meta = r#"{"timestamp":"2026-12-01T10:00:00Z","type":"session_meta","payload":{"id":"t","cwd":"/repo"}}"#.to_owned();
        let path = write(&dir, "rollout-t.jsonl", &[
            meta,
            token_count("2026-12-01T10:00:01Z", 300, 300),
            // Repeated with nothing new.
            token_count("2026-12-01T10:00:02Z", 300, 300),
            token_count("2026-12-01T12:00:00Z", 1000, 700),
        ]);
        let mut ledger = Ledger::default();
        refresh(&mut ledger, &[found(&path, Source::Codex)], &HashSet::new(), &|| false);
        let hours = &ledger.files[&path.display().to_string()].by_cwd["/repo"];
        let ten = quarter_of("2026-12-01T10:00:00Z").unwrap() / 4;
        assert_eq!(hours.iter().map(|(h, t)| (*h, *t)).collect::<Vec<_>>(), [(ten, 300), (ten + 2, 700)]);
    }

    #[test]
    fn a_compressed_rollout_replaces_its_plain_count() {
        let dir = tempdir();
        let lines = [token_count("2026-12-01T10:00:01Z", 500, 500)];
        let plain = write(&dir, "rollout-t.jsonl", &lines);
        let mut ledger = Ledger::default();
        let key = "codex:rollout-t".to_owned();
        refresh(&mut ledger, &[Found { key: key.clone(), path: plain.clone(), source: Source::Codex }], &HashSet::new(), &|| false);

        let packed = dir.join("rollout-t.jsonl.zst");
        let bytes = zstd::encode_all(std::fs::read(&plain).unwrap().as_slice(), 3).unwrap();
        std::fs::write(&packed, bytes).unwrap();
        std::fs::remove_file(&plain).unwrap();
        refresh(&mut ledger, &[Found { key, path: packed, source: Source::Codex }], &HashSet::new(), &|| false);
        assert_eq!(total(&ledger), 500);
    }

    fn agent_folder(dir: &Path) -> Vec<Found> {
        let path = write(dir, "agent.jsonl", &[assistant("m1", "r1", "2026-12-01T10:00:00Z", 100)]);
        vec![found(&path, Source::Claude)]
    }

    fn gate(slot: &mut Option<Ledger>, answer: Option<bool>, path: &Path, files: Vec<Found>, revoked: &(dyn Fn() -> bool + Sync)) -> (bool, bool, u64) {
        let opened = std::sync::atomic::AtomicBool::new(false);
        let files = || { opened.store(true, Ordering::SeqCst); files };
        let read = agent_records(slot, answer, path, files, &HashSet::new(), revoked, |ledger| Ok(total(ledger))).unwrap();
        (read.is_some(), opened.load(Ordering::SeqCst), read.unwrap_or_default())
    }

    #[test]
    fn unanswered_reads_nothing_and_keeps_an_old_ledger() {
        let dir = tempdir();
        let path = dir.join(LEDGER_FILE);
        std::fs::write(&path, "{}").unwrap();
        let (reads, opened, tokens) = gate(&mut None, None, &path, agent_folder(&dir), &|| false);
        assert_eq!((reads, opened, tokens), (false, false, 0));
        assert!(path.exists());
    }

    #[test]
    fn a_no_reads_nothing_and_deletes_the_ledger() {
        let dir = tempdir();
        let path = dir.join(LEDGER_FILE);
        std::fs::write(&path, "{}").unwrap();
        let (reads, opened, tokens) = gate(&mut Some(Ledger::default()), Some(false), &path, agent_folder(&dir), &|| false);
        assert_eq!((reads, opened, tokens), (false, false, 0));
        assert!(!path.exists());
    }

    #[test]
    fn a_yes_counts_the_agents_records_and_saves_them() {
        let dir = tempdir();
        let path = dir.join(LEDGER_FILE);
        let (reads, opened, tokens) = gate(&mut None, Some(true), &path, agent_folder(&dir), &|| false);
        assert_eq!((reads, opened, tokens), (true, true, 116));
        assert!(path.exists());
    }

    #[test]
    fn a_no_landing_mid_read_stops_it_and_saves_nothing() {
        let dir = tempdir();
        let path = dir.join(LEDGER_FILE);
        let mut slot = None;
        let asked = std::sync::atomic::AtomicU32::new(0);
        // The first check lets the read start; the no lands before the first file.
        let revoked = || asked.fetch_add(1, Ordering::SeqCst) > 0;
        let (reads, _, tokens) = gate(&mut slot, Some(true), &path, agent_folder(&dir), &revoked);
        assert_eq!((reads, tokens), (false, 0));
        assert!(slot.is_none());
        assert!(!path.exists());
    }

    #[test]
    fn a_no_landing_while_the_answer_is_made_takes_it_back() {
        let dir = tempdir();
        let path = dir.join(LEDGER_FILE);
        let mut slot = None;
        let no = std::sync::atomic::AtomicBool::new(false);
        let read = agent_records(&mut slot, Some(true), &path, || agent_folder(&dir), &HashSet::new(), &|| no.load(Ordering::SeqCst), |ledger| {
            no.store(true, Ordering::SeqCst);
            Ok(total(ledger))
        });
        assert_eq!(read.unwrap(), None);
        assert!(slot.is_none() && !path.exists());
    }

    #[test]
    fn a_forks_copied_requests_stay_with_the_carbon_thread_it_was_cut_from() {
        const OURS: &str = "11111111-1111-7111-8111-111111111111";
        let dir = tempdir();
        let copied = assistant("m1", "r1", "2026-12-01T10:00:00Z", 100);
        let fork = write(&dir, "fork.jsonl", &[copied.clone(), assistant("m2", "r2", "2026-12-01T10:00:00Z", 200)]);
        let parent = write(&dir, "parent.jsonl", &[copied]);
        // The fork's folder comes first on the disk.
        let files = [
            Found { key: "claude:-a/22222222-2222-4222-8222-222222222222.jsonl".into(), path: fork, source: Source::Claude },
            Found { key: format!("claude:-b/{OURS}.jsonl"), path: parent, source: Source::Claude },
        ];
        let carbon = HashSet::from([OURS.to_owned()]);
        let spent = |ledger: &Ledger| {
            outside(ledger, &carbon, &CodexLogs::default(), &reported(OURS), 0).iter().flat_map(|r| &r.spent).map(|s| s.2 + s.3 + s.4 + s.5 + s.6).sum::<u64>()
        };
        let mut ledger = Ledger::default();
        refresh(&mut ledger, &files, &carbon, &|| false);
        assert_eq!((spent(&ledger), total(&ledger)), (216, 116 + 216));

        // As a ledger from before this has it: counted in the fork, with no models.
        let mut ledger = Ledger::default();
        refresh(&mut ledger, &files, &HashSet::new(), &|| false);
        assert_eq!(spent(&ledger), 116 + 216);
        ledger.files.values_mut().for_each(|tally| tally.detail = None);
        refresh(&mut ledger, &files, &carbon, &|| false);
        assert_eq!((spent(&ledger), total(&ledger)), (216, 116 + 216));
    }

    #[test]
    fn a_field_of_an_unknown_shape_costs_no_tokens() {
        let dir = tempdir();
        let claude = assistant("m1", "r1", "2026-12-01T10:00:00Z", 100).replace(r#""id":"m1""#, r#""id":"m1","model":{"name":"opus"}"#);
        let codex = token_count("2026-12-01T10:00:01Z", 300, 300).replace(r#""input_tokens":300"#, r#""input_tokens":300,"cached_input_tokens":"some""#);
        assert!(claude.contains("opus") && codex.contains("some"));
        let mut ledger = Ledger::default();
        let files = [found(&write(&dir, "a.jsonl", &[claude]), Source::Claude), found(&write(&dir, "b.jsonl", &[codex]), Source::Codex)];
        refresh(&mut ledger, &files, &HashSet::new(), &|| false);
        assert_eq!(total(&ledger), 116 + 300);
    }

    #[test]
    fn a_run_is_kept_to_the_quarter_hour() {
        let dir = tempdir();
        // 00:15 in Kolkata, inside the hour that began the day before.
        let path = write(&dir, "a.jsonl", &[assistant("m1", "r1", "2026-12-01T18:45:00Z", 100)]);
        let mut ledger = Ledger::default();
        let key = "claude:-p/22222222-2222-4222-8222-222222222222.jsonl".to_owned();
        refresh(&mut ledger, &[Found { key, path, source: Source::Claude }], &HashSet::new(), &|| false);
        let midnight = quarter_of("2026-12-01T18:30:00Z").unwrap() * QUARTER_MS;
        let runs = outside(&ledger, &HashSet::new(), &CodexLogs::default(), &ClaudeTurns::default(), midnight);
        assert_eq!(runs[0].spent[0].0 * QUARTER_MS, midnight + QUARTER_MS);
    }

    #[test]
    fn carbons_own_claude_and_codex_logs_count_only_when_the_records_are_not_read() {
        let dir = tempdir();
        let item: store::SessionIndexItem = serde_json::from_value(serde_json::json!({
            "sessionId": "s", "harness": "codex", "cwd": "/p", "projectPath": "/p",
            "branch": null, "worktreeName": null, "title": "t", "model": "m",
            "created": "2026-12-01T00:00:00Z", "modified": "m", "archived": false, "pinned": false,
        }))
        .unwrap();
        let turn = serde_json::json!({
            "id": "e", "sessionId": "s", "harness": "codex", "seq": 1, "ts": "2026-12-01T10:00:00Z",
            "turnId": null, "subagent": null,
            "payload": { "type": "turn_completed", "status": "success",
                         "usage": { "inputTokens": 100, "outputTokens": 20 } },
        });
        write(&dir, "s.jsonl", &[turn.to_string()]);
        let count = |with: bool| {
            let mut by_cwd = HashMap::new();
            carbon_logs(std::slice::from_ref(&item), &dir, with, &mut by_cwd).unwrap();
            by_cwd.values().flat_map(|h| h.values()).sum::<u64>()
        };
        assert_eq!(count(false), 0, "read from Codex's own records instead");
        assert!(count(true) > 0);
    }

    #[test]
    fn a_no_deletes_the_ledger_and_its_copy_in_memory() {
        let dir = tempdir();
        let path = dir.join(LEDGER_FILE);
        std::fs::write(&path, "{}").unwrap();
        let mut ledger = Some(Ledger::default());
        forget(&mut ledger, &path).unwrap();
        assert!(ledger.is_none());
        assert!(!path.exists());
        // Saying no again, with nothing left to delete, is still a no.
        forget(&mut ledger, &path).unwrap();
    }

    fn split_total(ledger: &Ledger) -> u64 {
        ledger.files.values().flat_map(|t| &t.detail).flat_map(|d| d.values()).flat_map(|m| m.values()).flat_map(|h| h.values()).flatten().sum()
    }

    #[test]
    fn a_count_from_before_models_were_kept_is_read_again_only_while_its_file_exists() {
        let dir = tempdir();
        let here = write(&dir, "here.jsonl", &[assistant("m1", "r1", "2026-12-01T10:00:00Z", 100)]);
        let gone = write(&dir, "gone.jsonl", &[assistant("m2", "r2", "2026-12-01T10:00:00Z", 200)]);
        let files = [found(&here, Source::Claude), found(&gone, Source::Claude)];
        let mut ledger = Ledger::default();
        refresh(&mut ledger, &files, &HashSet::new(), &|| false);
        for tally in ledger.files.values_mut() {
            tally.detail = None;
        }
        std::fs::remove_file(&gone).unwrap();
        assert!(refresh(&mut ledger, &files, &HashSet::new(), &|| false));
        assert_eq!(total(&ledger), 116 + 216, "nothing already counted is lost or counted twice");
        assert_eq!(split_total(&ledger), 116);
        assert!(!refresh(&mut ledger, &files, &HashSet::new(), &|| false));
    }

    #[test]
    fn a_file_that_cannot_be_read_again_keeps_its_count() {
        let dir = tempdir();
        let path = write(&dir, "a.jsonl", &[assistant("m1", "r1", "2026-12-01T10:00:00Z", 100)]);
        let mut ledger = Ledger::default();
        refresh(&mut ledger, &[found(&path, Source::Claude)], &HashSet::new(), &|| false);
        let tally = ledger.files.values_mut().next().unwrap();
        let packed = dir.join("a.jsonl.zst");
        std::fs::write(&packed, "not compressed").unwrap();
        let file = found(&packed, Source::Claude);
        assert!(!update(tally, &file, stat(&file.path).unwrap(), true, &mut Seen::default()));
        assert_eq!(tally.requests.len(), 1);
        assert_eq!(total(&ledger), 116);
    }

    #[test]
    fn a_codex_thread_is_split_by_model_and_kind() {
        let dir = tempdir();
        let context = |model: &str| {
            serde_json::json!({ "timestamp": "2026-12-01T10:00:00Z", "ordinal": 1, "type": "turn_context", "payload": { "model": model } }).to_string()
        };
        let count = |input: u64, cached: u64, output: u64| {
            let counts = serde_json::json!({ "input_tokens": input, "cached_input_tokens": cached, "output_tokens": output, "total_tokens": input + output });
            serde_json::json!({
                "timestamp": "2026-12-01T10:00:01Z", "type": "event_msg",
                "payload": { "type": "token_count", "info": { "total_token_usage": counts, "last_token_usage": counts } },
            })
            .to_string()
        };
        let path = write(&dir, "rollout-t.jsonl", &[context("sol"), count(100, 40, 10), context("astra"), count(300, 200, 25), count(400, 180, 20)]);
        let mut ledger = Ledger::default();
        refresh(&mut ledger, &[found(&path, Source::Codex)], &HashSet::new(), &|| false);
        let detail = ledger.files.values().next().unwrap().detail.as_ref().unwrap();
        let spent = |model: &str| *detail[""][model].values().next().unwrap();
        assert_eq!(spent("sol"), [60, 10, 40, 0, 0]);
        assert_eq!(spent("astra"), [40, 15, 160, 0, 95]);
        assert_eq!(split_total(&ledger), total(&ledger));
    }

    #[test]
    fn only_runs_no_session_log_covers_are_outside() {
        const OURS: &str = "11111111-1111-7111-8111-111111111111";
        const THEIRS: &str = "22222222-2222-7222-8222-222222222222";
        let mut ledger = Ledger::default();
        let mut file = |key: String, starter, detailed: bool, tokens| {
            let mut tally = Tally { starter, ..Tally::default() };
            tally.count("/p".into(), "m".into(), 40, [tokens, 0, 0, 0, 0], tokens);
            if !detailed {
                tally.detail = None;
            }
            ledger.files.insert(key, tally);
        };
        file(format!("claude:-p/{OURS}.jsonl"), Starter::Other, true, 1);
        file(format!("claude:-p/{OURS}/subagents/agent-a.jsonl"), Starter::Other, true, 2);
        file(format!("claude:-p/{THEIRS}.jsonl"), Starter::Other, true, 4);
        file(format!("claude:-p\\{THEIRS}\\subagents\\agent-b.jsonl"), Starter::Other, false, 8);
        // Opened by Carbon, though no session names it any more.
        file(format!("codex:rollout-2026-12-01T10-00-00-{THEIRS}"), Starter::Carbon, true, 32);
        file("codex:rollout-2026-12-01T10-00-00-33333333-3333-7333-8333-333333333333".into(), Starter::CarbonSubagent, true, 64);

        let carbon = HashSet::from([OURS.to_owned()]);
        let none = CodexLogs::default();
        let runs = outside(&ledger, &carbon, &none, &ClaudeTurns::default(), 0);
        assert_eq!(runs.iter().map(|r| r.starter).collect::<Vec<_>>(), [Starter::Other, Starter::Carbon, Starter::CarbonSubagent]);
        assert_eq!(runs[0].spent, [(40, String::new(), 0, 0, 0, 0, 8), (40, "m".into(), 4, 0, 0, 0, 0)]);
        assert_eq!((runs[1].spent[0].2, runs[2].spent[0].2), (32, 64));
        assert!(outside(&ledger, &carbon, &none, &ClaudeTurns::default(), 11 * 3_600_000).is_empty());
    }

    #[test]
    fn a_reread_that_fails_leaves_no_request_counted_twice() {
        const OURS: &str = "11111111-1111-7111-8111-111111111111";
        let dir = tempdir();
        let copied = assistant("m1", "r1", "2026-12-01T10:00:00Z", 100);
        let fork = write(&dir, "fork.jsonl", std::slice::from_ref(&copied));
        let parent = write(&dir, "parent.jsonl", &[copied, assistant("m2", "r2", "2026-12-01T10:00:00Z", 200)]);
        let forked = "claude:-a/22222222-2222-4222-8222-222222222222.jsonl";
        let files = |fork: PathBuf| [
            Found { key: forked.into(), path: fork, source: Source::Claude },
            Found { key: format!("claude:-b/{OURS}.jsonl"), path: parent.clone(), source: Source::Claude },
        ];
        let mut ledger = Ledger::default();
        refresh(&mut ledger, &files(fork), &HashSet::new(), &|| false);
        ledger.files.values_mut().for_each(|tally| tally.detail = None);

        // The fork's file is there and will not open as what its name says.
        let broken = dir.join("fork.jsonl.zst");
        std::fs::write(&broken, "not compressed").unwrap();
        let carbon = HashSet::from([OURS.to_owned()]);
        for _ in 0..2 {
            refresh(&mut ledger, &files(broken.clone()), &carbon, &|| false);
            assert_eq!(total(&ledger), 116 + 216);
            assert_eq!(ledger.files[forked].requests.len(), 1);
        }

        // Whether or not it opens, what Carbon's log counts is not outside it.
        assert!(outside(&ledger, &carbon, &CodexLogs::default(), &reported(OURS), 0).is_empty());
        refresh(&mut ledger, &files(dir.join("fork.jsonl")), &carbon, &|| false);
        assert_eq!(total(&ledger), 116 + 216);
        assert!(outside(&ledger, &carbon, &CodexLogs::default(), &reported(OURS), 0).is_empty());
        assert!(!refresh(&mut ledger, &files(dir.join("fork.jsonl")), &carbon, &|| false), "settled, neither is read again");
    }

    #[test]
    fn what_a_fork_counted_first_is_not_outside_once_carbon_has_it_too() {
        const OURS: &str = "11111111-1111-7111-8111-111111111111";
        let dir = tempdir();
        let copied = assistant("m1", "r1", "2026-12-01T10:00:00Z", 100);
        let fork = write(&dir, "fork.jsonl", &[copied.clone(), assistant("m2", "r2", "2026-12-01T10:00:00Z", 200)]);
        let forked = |path: &Path| Found { key: "claude:-a/22222222-2222-4222-8222-222222222222.jsonl".into(), path: path.into(), source: Source::Claude };
        let carbon = HashSet::from([OURS.to_owned()]);
        // Twice, as a request is written once per content block.
        let parent = write(&dir, "parent.jsonl", &[copied.clone(), copied]);
        let ours = || Found { key: format!("claude:-b/{OURS}.jsonl"), path: parent.clone(), source: Source::Claude };
        let spent = |ledger: &Ledger| {
            let runs = outside(ledger, &carbon, &CodexLogs::default(), &reported(OURS), 0);
            (runs.iter().flat_map(|r| &r.spent).map(|s| s.2 + s.3 + s.4 + s.5 + s.6).sum::<u64>(), total(ledger))
        };
        let broken = dir.join("fork.jsonl.zst");
        std::fs::write(&broken, "not compressed").unwrap();

        // The fork still there, gone, or not opening, and counted with models or without.
        for detailed in [true, false] {
            for later in [vec![forked(&fork), ours()], vec![ours()], vec![forked(&broken), ours()]] {
                let mut ledger = Ledger::default();
                refresh(&mut ledger, &[forked(&fork)], &carbon, &|| false);
                assert_eq!(spent(&ledger), (116 + 216, 116 + 216));
                if !detailed {
                    ledger.files.values_mut().for_each(|tally| tally.detail = None);
                }
                refresh(&mut ledger, &later, &carbon, &|| false);
                assert_eq!(spent(&ledger), (216, 116 + 216));
                assert!(!refresh(&mut ledger, &later, &carbon, &|| false), "nothing is left to read again");
                // The parent goes too, and what it noted stays.
                refresh(&mut ledger, &[], &carbon, &|| false);
                let mut ledger: Ledger = serde_json::from_slice(&serde_json::to_vec(&ledger).unwrap()).unwrap();
                refresh(&mut ledger, &[forked(&fork)], &carbon, &|| false);
                assert_eq!(spent(&ledger), (216, 116 + 216));
            }
        }
    }

    #[test]
    fn a_request_whose_turn_never_reported_stays_with_the_fork() {
        const OURS: &str = "11111111-1111-7111-8111-111111111111";
        let dir = tempdir();
        let copied = assistant("m1", "r1", "2026-12-01T10:00:00Z", 100);
        let mine = assistant("m2", "r2", "2026-12-01T10:00:00Z", 200);
        let fork = write(&dir, "fork.jsonl", &[copied.clone(), copied.clone(), mine]);
        let parent = write(&dir, "parent.jsonl", std::slice::from_ref(&copied));
        let second = write(&dir, "second.jsonl", &[copied]);
        let outer = |id: u8, path: &Path| Found { key: format!("claude:-a/{id}2222222-2222-4222-8222-222222222222.jsonl"), path: path.into(), source: Source::Claude };
        let ours = || Found { key: format!("claude:-b/{OURS}.jsonl"), path: parent.clone(), source: Source::Claude };
        let carbon = HashSet::from([OURS.to_owned()]);
        let at = millis_of("2026-12-01T10:00:00Z").unwrap();
        // Two forks hold it, and whichever file is read first it counts once.
        for order in [
            [ours(), outer(2, &fork), outer(3, &second)],
            [outer(2, &fork), ours(), outer(3, &second)],
            [outer(3, &second), outer(2, &fork), ours()],
        ] {
            let mut ledger = Ledger::default();
            refresh(&mut ledger, &order, &carbon, &|| false);
            assert_eq!(total(&ledger), 116 + 216);
            let spent = |turns: &[(i64, bool)]| {
                let runs = outside(&ledger, &carbon, &CodexLogs::default(), &ClaudeTurns::of(OURS, turns), 0);
                runs.iter().flat_map(|r| &r.spent).map(|s| s.2 + s.3 + s.4 + s.5 + s.6).sum::<u64>()
            };
            assert_eq!(spent(&[(at - 1, true), (at + 1, true)]), 216);
            // Its agent died, or is still at it.
            assert_eq!(spent(&[(at - 1, true), (at + 1, false), (at + 2, true)]), 116 + 216);
            assert_eq!(spent(&[(at - 1, true)]), 116 + 216);
        }
    }

    #[test]
    fn a_codex_thread_adds_only_what_its_log_never_got() {
        let mut tally = Tally { total_split: Some([70, 8, 0, 10, 0]), model: Some("astra".into()), ..Tally::default() };
        tally.count("/p".into(), "sol".into(), 41, [60, 6, 0, 0, 0], 66);
        tally.count("/p".into(), "astra".into(), 41, [10, 2, 0, 10, 0], 22);
        // Both in one quarter hour, and the model it ended on spent last.
        let past = tally.past([50, 5, 0, 0]).detail.unwrap();
        assert_eq!((past["/p"]["astra"][&41], past["/p"]["sol"][&41]), ([10, 2, 0, 10, 0], [10, 1, 0, 0, 0]));
        let past = tally.past([75, 8, 0, 5]).detail.unwrap();
        assert_eq!((past["/p"]["astra"][&41], past["/p"]["sol"][&41]), ([0, 0, 0, 5, 0], [0; 5]));

        // Writes the log held as input stay on the day they were spent.
        let mut tally = Tally { total_split: Some([45, 15, 0, 20, 0]), ..Tally::default() };
        tally.count("/p".into(), "sol".into(), 95, [20, 10, 0, 20, 0], 50);
        tally.count("/p".into(), "sol".into(), 96, [25, 5, 0, 0, 0], 30);
        let past = tally.past([40, 10, 0, 0]).detail.unwrap();
        assert_eq!((past["/p"]["sol"][&95], past["/p"]["sol"][&96]), ([0; 5], [25, 5, 0, 0, 0]));
    }

    #[test]
    fn the_request_hash_is_stable() {
        assert_eq!(fnv(&["msg", "req"]), fnv(&["msg", "req"]));
        assert_ne!(fnv(&["ms", "greq"]), fnv(&["msg", "req"]));
        assert_eq!(fnv(&[]), 0xcbf29ce484222325);
    }
}

