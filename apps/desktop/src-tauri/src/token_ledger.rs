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

use crate::{events::usage::turns_since, harness::Harness, session_log, session_usage, settings, store, Fail};

/// Raised when what a tally means changes, so every file is read again.
const VERSION: u32 = 1;
const LEDGER_FILE: &str = "token-ledger.json";

/// Hours since the Unix epoch, UTC. An hour rather than a day so the reader
/// can file each one under its own local calendar day.
type Hours = BTreeMap<i64, u64>;

/// New input, output, cache reads, cache writes, and tokens the record never split.
type Split = [u64; 5];
/// By working directory, then model. An empty model is one the record never named.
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
    cwd: String,
    /// `[hour since the epoch, model, new input, output, cache reads, cache
    /// writes, tokens of no known kind]`.
    hours: Vec<(i64, String, u64, u64, u64, u64, u64)>,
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
    fn count(&mut self, cwd: String, model: String, hour: i64, split: Split, tokens: u64) {
        *self.by_cwd.entry(cwd.clone()).or_default().entry(hour).or_default() += tokens;
        let models = self.detail.get_or_insert_default().entry(cwd).or_default();
        let kept = models.entry(model).or_default().entry(hour).or_default();
        for (kept, spent) in kept.iter_mut().zip(split) {
            *kept += spent;
        }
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
        let mut by_cwd: HashMap<String, Hours> = HashMap::new();
        let reads_agent_records = records.read(|ledger| {
            for tally in ledger.files.values() {
                merge(&mut by_cwd, &tally.by_cwd);
            }
        })?;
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
    let records = Records::ask().await?;
    let usage = tokio::task::spawn_blocking(move || -> anyhow::Result<OutsideUsage> {
        let carbon = session_usage::carbon_threads(&records.home, &items)?;
        let mut runs = Vec::new();
        let reads_agent_records = records.read(|ledger| runs = outside(ledger, &carbon, since))?;
        Ok(OutsideUsage { reads_agent_records, runs })
    })
    .await
    .context("could not count usage outside Carbon")??;
    Ok(usage)
}

fn outside(ledger: &Ledger, carbon: &HashSet<String>, since: i64) -> Vec<OutsideRuns> {
    let mut runs: BTreeMap<(&str, Starter, &str), BTreeMap<(i64, &str), Split>> = BTreeMap::new();
    for (key, tally) in &ledger.files {
        let Some((agent, thread)) = run_of(key) else { continue };
        if carbon.contains(thread) {
            continue;
        }
        let mut add = |cwd, hour: i64, model, split: Split| {
            if hour * 3_600_000 < since {
                return;
            }
            let spent = runs.entry((agent, tally.starter, cwd)).or_default().entry((hour, model)).or_default();
            for (kept, tokens) in spent.iter_mut().zip(split) {
                *kept += tokens;
            }
        };
        match &tally.detail {
            Some(detail) => {
                for (cwd, models) in detail {
                    for (model, hours) in models {
                        hours.iter().for_each(|(hour, split)| add(cwd.as_str(), *hour, model.as_str(), *split));
                    }
                }
            }
            None => {
                for (cwd, hours) in &tally.by_cwd {
                    hours.iter().for_each(|(hour, tokens)| add(cwd.as_str(), *hour, "", unsplit(*tokens)));
                }
            }
        }
    }
    runs.into_iter()
        .map(|((agent, starter, cwd), hours)| OutsideRuns {
            harness: if agent == "claude" { Harness::ClaudeCode } else { Harness::Codex },
            starter,
            cwd: cwd.to_owned(),
            hours: hours
                .into_iter()
                .map(|((hour, model), [input, output, reads, writes, unsplit])| (hour, model.to_owned(), input, output, reads, writes, unsplit))
                .collect(),
        })
        .collect()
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

    /// Brings the ledger up to date and hands it to `take`, where the reader
    /// has agreed; answers whether it did. Blocks on the disk.
    fn read(&self, take: impl FnOnce(&Ledger)) -> anyhow::Result<bool> {
        let mut guard = LEDGER.lock().unwrap_or_else(|e| e.into_inner());
        let revoked = || REVOKED.load(Ordering::SeqCst) != self.revoked;
        agent_records(&mut guard, self.answer, &self.home.join(LEDGER_FILE), sources, &revoked, take)
    }
}

/// Hands Claude Code's and Codex's own records to `take`, where the reader has
/// agreed, and answers whether it did. `revoked` answers true once the reader
/// says no, which stops a read at its next file and saves nothing.
fn agent_records(
    slot: &mut Option<Ledger>,
    answer: Option<bool>,
    path: &Path,
    found: impl FnOnce() -> Vec<Found>,
    revoked: &(dyn Fn() -> bool + Sync),
    take: impl FnOnce(&Ledger),
) -> anyhow::Result<bool> {
    match answer {
        Some(true) if !revoked() => {
            let ledger = slot.get_or_insert_with(|| load(path));
            let changed = refresh(ledger, &found(), revoked);
            if revoked() {
                forget(slot, path)?;
                return Ok(false);
            }
            if changed {
                let json = serde_json::to_vec(&*ledger)?;
                let temp = path.with_extension("json.tmp");
                std::fs::write(&temp, json).context("could not save the token ledger")?;
                std::fs::rename(&temp, path).context("could not save the token ledger")?;
            }
            take(ledger);
            Ok(true)
        }
        // Never answered: a ledger from before the question is kept unread,
        // so agreeing later costs no full read.
        None => Ok(false),
        // A no given through another home sharing these settings, as dev
        // worktrees do, still takes this home's ledger with it.
        _ => forget(slot, path).map(|()| false),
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
    for item in items {
        if !with_claude_and_codex && matches!(item.harness, Harness::ClaudeCode | Harness::Codex) {
            continue;
        }
        let hours = by_cwd.entry(item.cwd.clone()).or_default();
        session_log::with(&sessions.join(format!("{}.jsonl", item.session_id)), |log| {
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
/// `stop` answers true. Answers whether anything changed.
fn refresh(ledger: &mut Ledger, found: &[Found], stop: &(dyn Fn() -> bool + Sync)) -> bool {
    let mut seen: HashSet<u64> = ledger.files.values().flat_map(|t| t.requests.iter().copied()).collect();
    let mut changed = false;
    let (claude, codex): (Vec<&Found>, Vec<&Found>) = found.iter().partition(|f| f.source == Source::Claude);

    // Claude Code first and in order, since which file counts a shared request is decided by order.
    for file in claude {
        if stop() {
            return changed;
        }
        let tally = ledger.files.entry(file.key.clone()).or_default();
        changed |= update(tally, file, &mut seen);
    }

    // Codex keeps no state across files, so its rollouts — most of the
    // bytes, and compressed — are read in parallel.
    let stale: Vec<(&Found, Tally)> = codex
        .into_iter()
        .filter_map(|file| {
            let tally = ledger.files.get(&file.key).cloned().unwrap_or_default();
            stat(&file.path).filter(|s| !current(&tally, file, *s)).map(|_| (file, tally))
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
                            .map(|(file, tally)| {
                                let mut tally = tally.clone();
                                update(&mut tally, file, &mut HashSet::new());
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

fn stat(path: &Path) -> Option<(u64, u64)> {
    let meta = std::fs::metadata(path).ok()?;
    let modified = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64;
    Some((meta.len(), modified))
}

fn current(tally: &Tally, file: &Found, (len, modified): (u64, u64)) -> bool {
    tally.detail.is_some() && tally.path == file.path && tally.len == len && tally.modified_ms == modified
}

/// Reads on from where the tally stopped, or from the start where the file is
/// not the one counted: moved, compressed, shorter than what was read, or
/// counted before models were. A file that is gone keeps its tally, and so does
/// one that fails a read from the start. Answers whether the tally moved.
fn update(tally: &mut Tally, file: &Found, seen: &mut HashSet<u64>) -> bool {
    let Some((len, modified)) = stat(&file.path) else { return false };
    if current(tally, file, (len, modified)) {
        return false;
    }
    let append = tally.detail.is_some() && tally.path == file.path && !is_compressed(&file.path) && len >= tally.read;
    let before = (!append).then(|| {
        for request in &tally.requests {
            seen.remove(request);
        }
        let fresh = Tally { path: file.path.clone(), detail: Some(Detail::default()), ..Tally::default() };
        std::mem::replace(tally, fresh)
    });
    if let Err(e) = read_lines(tally, file, seen) {
        eprintln!("[token ledger] {}: {e}", file.path.display());
        if let Some(before) = before {
            for request in &tally.requests {
                seen.remove(request);
            }
            seen.extend(&before.requests);
            *tally = before;
        }
        return false;
    }
    tally.len = len;
    tally.modified_ms = modified;
    true
}

fn read_lines(tally: &mut Tally, file: &Found, seen: &mut HashSet<u64>) -> std::io::Result<()> {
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

fn hour_of(timestamp: &str) -> Option<i64> {
    let at = chrono::DateTime::parse_from_rfc3339(timestamp).ok()?;
    Some(at.timestamp().div_euclid(3600))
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

fn claude_line(tally: &mut Tally, line: &[u8], seen: &mut HashSet<u64>) {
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
    let Some(hour) = parsed.timestamp.as_deref().and_then(hour_of) else { return };
    if let (Some(id), Some(request)) = (&id, &parsed.request_id) {
        let key = fnv(&[id, request]);
        if !seen.insert(key) {
            return;
        }
        tally.requests.push(key);
    }
    let split = [usage.input_tokens, usage.output_tokens, usage.cache_read_input_tokens, usage.cache_creation_input_tokens, None]
        .map(Option::unwrap_or_default);
    let tokens = split.iter().sum();
    if tokens > 0 {
        tally.count(parsed.cwd.unwrap_or_default(), model.unwrap_or_default(), hour, split, tokens);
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
        model: Option<String>,
        originator: Option<serde_json::Value>,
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
        cached_input_tokens: Option<u64>,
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
    let Some(hour) = parsed.timestamp.as_deref().and_then(hour_of) else { return };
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
        tally.count(cwd, model, hour, spent_split, spent);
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
        assert!(refresh(&mut ledger, &[found(&a, Source::Claude), found(&b, Source::Claude)], &|| false));
        assert_eq!(total(&ledger), 1016 + 2016);

        let hours = &ledger.files[&a.display().to_string()].by_cwd["/p"];
        let ten = hour_of("2026-12-01T10:00:00Z").unwrap();
        assert_eq!(hours.iter().map(|(h, t)| (*h, *t)).collect::<Vec<_>>(), [(ten, 1016), (ten + 1, 2016)]);
    }

    #[test]
    fn a_grown_file_is_read_on_from_where_it_stopped() {
        let dir = tempdir();
        let first = assistant("m1", "r1", "2026-12-01T10:00:00Z", 100);
        let path = write(&dir, "a.jsonl", std::slice::from_ref(&first));
        let mut ledger = Ledger::default();
        let files = [found(&path, Source::Claude)];
        refresh(&mut ledger, &files, &|| false);
        assert!(!refresh(&mut ledger, &files, &|| false), "an untouched file is not read again");

        // Half a line, as a file being written looks.
        let second = assistant("m2", "r2", "2026-12-01T10:05:00Z", 200);
        let (head, tail) = second.split_at(20);
        std::fs::write(&path, format!("{first}\n{head}")).unwrap();
        refresh(&mut ledger, &files, &|| false);
        assert_eq!(total(&ledger), 116);
        std::fs::write(&path, format!("{first}\n{head}{tail}\n")).unwrap();
        refresh(&mut ledger, &files, &|| false);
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
        refresh(&mut ledger, &[found(&path, Source::Codex)], &|| false);
        let hours = &ledger.files[&path.display().to_string()].by_cwd["/repo"];
        let ten = hour_of("2026-12-01T10:00:00Z").unwrap();
        assert_eq!(hours.iter().map(|(h, t)| (*h, *t)).collect::<Vec<_>>(), [(ten, 300), (ten + 2, 700)]);
    }

    #[test]
    fn a_compressed_rollout_replaces_its_plain_count() {
        let dir = tempdir();
        let lines = [token_count("2026-12-01T10:00:01Z", 500, 500)];
        let plain = write(&dir, "rollout-t.jsonl", &lines);
        let mut ledger = Ledger::default();
        let key = "codex:rollout-t".to_owned();
        refresh(&mut ledger, &[Found { key: key.clone(), path: plain.clone(), source: Source::Codex }], &|| false);

        let packed = dir.join("rollout-t.jsonl.zst");
        let bytes = zstd::encode_all(std::fs::read(&plain).unwrap().as_slice(), 3).unwrap();
        std::fs::write(&packed, bytes).unwrap();
        std::fs::remove_file(&plain).unwrap();
        refresh(&mut ledger, &[Found { key, path: packed, source: Source::Codex }], &|| false);
        assert_eq!(total(&ledger), 500);
    }

    fn agent_folder(dir: &Path) -> Vec<Found> {
        let path = write(dir, "agent.jsonl", &[assistant("m1", "r1", "2026-12-01T10:00:00Z", 100)]);
        vec![found(&path, Source::Claude)]
    }

    fn gate(slot: &mut Option<Ledger>, answer: Option<bool>, path: &Path, files: Vec<Found>, revoked: &(dyn Fn() -> bool + Sync)) -> (bool, bool, u64) {
        let opened = std::sync::atomic::AtomicBool::new(false);
        let mut tokens = 0;
        let files = || { opened.store(true, Ordering::SeqCst); files };
        let reads = agent_records(slot, answer, path, files, revoked, |ledger| tokens = total(ledger)).unwrap();
        (reads, opened.load(Ordering::SeqCst), tokens)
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
        refresh(&mut ledger, &files, &|| false);
        for tally in ledger.files.values_mut() {
            tally.detail = None;
        }
        std::fs::remove_file(&gone).unwrap();
        assert!(refresh(&mut ledger, &files, &|| false));
        assert_eq!(total(&ledger), 116 + 216, "nothing already counted is lost or counted twice");
        assert_eq!(split_total(&ledger), 116);
        assert!(!refresh(&mut ledger, &files, &|| false));
    }

    #[test]
    fn a_file_that_cannot_be_read_again_keeps_its_count() {
        let dir = tempdir();
        let path = write(&dir, "a.jsonl", &[assistant("m1", "r1", "2026-12-01T10:00:00Z", 100)]);
        let mut ledger = Ledger::default();
        refresh(&mut ledger, &[found(&path, Source::Claude)], &|| false);
        let tally = ledger.files.values_mut().next().unwrap();
        let packed = dir.join("a.jsonl.zst");
        std::fs::write(&packed, "not compressed").unwrap();
        let mut seen: HashSet<u64> = tally.requests.iter().copied().collect();
        assert!(!update(tally, &found(&packed, Source::Claude), &mut seen));
        assert_eq!((tally.requests.len(), seen.len()), (1, 1));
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
        refresh(&mut ledger, &[found(&path, Source::Codex)], &|| false);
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
            tally.count("/p".into(), "m".into(), 10, [tokens, 0, 0, 0, 0], tokens);
            if !detailed {
                tally.detail = None;
            }
            ledger.files.insert(key, tally);
        };
        file(format!("claude:-p/{OURS}.jsonl"), Starter::Other, true, 1);
        file(format!("claude:-p/{OURS}/subagents/agent-a.jsonl"), Starter::Other, true, 2);
        file(format!("claude:-p/{THEIRS}.jsonl"), Starter::Other, true, 4);
        file(format!("claude:-p\\{THEIRS}\\subagents\\agent-b.jsonl"), Starter::Other, false, 8);
        file(format!("codex:rollout-2026-12-01T10-00-00-{OURS}"), Starter::Other, false, 16);
        // Opened by Carbon, though no session names it any more.
        file(format!("codex:rollout-2026-12-01T10-00-00-{THEIRS}"), Starter::Carbon, true, 32);
        file("codex:rollout-2026-12-01T10-00-00-33333333-3333-7333-8333-333333333333".into(), Starter::CarbonSubagent, true, 64);

        let carbon = HashSet::from([OURS.to_owned()]);
        let runs = outside(&ledger, &carbon, 0);
        assert_eq!(runs.iter().map(|r| r.starter).collect::<Vec<_>>(), [Starter::Other, Starter::Carbon, Starter::CarbonSubagent]);
        assert_eq!(runs[0].hours, [(10, String::new(), 0, 0, 0, 0, 8), (10, "m".into(), 4, 0, 0, 0, 0)]);
        assert_eq!((runs[1].hours[0].2, runs[2].hours[0].2), (32, 64));
        assert!(outside(&ledger, &carbon, 11 * 3_600_000).is_empty());
    }

    #[test]
    fn the_request_hash_is_stable() {
        assert_eq!(fnv(&["msg", "req"]), fnv(&["msg", "req"]));
        assert_ne!(fnv(&["ms", "greq"]), fnv(&["msg", "req"]));
        assert_eq!(fnv(&[]), 0xcbf29ce484222325);
    }
}

