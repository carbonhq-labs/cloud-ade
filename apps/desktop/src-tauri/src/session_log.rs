//! What each session's log says, read once and then only where it has grown.
//!
//! Logs are append-only, and the token count at every turn's end, every resume,
//! Usage, Profile and the activity card all want the same few facts out of them.
//! Read whole each time, that was every byte of every session per page opened.

use std::{
    collections::HashMap,
    io::{BufRead, BufReader, ErrorKind, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex},
    thread,
};

use serde::Deserialize;

use crate::{
    events::usage::{CompletedTurn, TurnReader},
    store::FileStamp,
};

/// Enough of a line to hold its event id, which no other line shares.
const MARK: usize = 96;

/// Past this many at once the disk is the limit, and agents want the cores too.
const READERS: usize = 8;

#[derive(Default)]
pub(crate) struct SessionLog {
    /// The file as last read. `None` before the first read, or after a failed one.
    stamp: Option<FileStamp>,
    /// Where the next line starts.
    end: u64,
    /// The last whole line read, by offset and opening bytes: a log rewritten in
    /// place, or a new file given an old one's inode, will not hold it there.
    mark: Option<(u64, Vec<u8>)>,
    state: State,
    /// `state` before a last line that had no newline yet, which is read for now
    /// and read again once the file moves.
    before_tail: Option<(TurnReader, usize, Option<u64>)>,
}

#[derive(Default)]
struct State {
    reader: TurnReader,
    turns: Vec<CompletedTurn>,
    max_seq: Option<u64>,
}

impl State {
    fn read(&mut self, line: &[u8]) {
        self.max_seq = self.max_seq.max(seq_of(line));
        if let Some(turn) = std::str::from_utf8(line).ok().and_then(|line| self.reader.read(line)) {
            self.turns.push(turn);
        }
    }
}

impl SessionLog {
    /// Every completed turn, a fork's copied ones and subagents' included.
    pub(crate) fn turns(&self) -> &[CompletedTurn] {
        &self.state.turns
    }

    /// The highest `seq`, never the last line's: a Claude Code subagent's events
    /// carry their *own* sequence restarting at 0 and are persisted into this same
    /// log, so a log settling on one restarted the whole session at 0 and every
    /// later event sorted above the entire history.
    ///
    /// Every line counts, subagent or not. Codex numbers all of its through the
    /// main counter, so filtering those out would hand a live `seq` out twice —
    /// where over-counting only ever leaves a gap, and nothing reads `seq` but
    /// comparison. The max also heals a log already written the broken way. A line
    /// that will not parse is skipped, since refusing to resume over one is worse
    /// than the gap.
    pub(crate) fn max_seq(&self) -> Option<u64> {
        self.state.max_seq
    }

    fn refresh(&mut self, path: &Path) -> std::io::Result<()> {
        // Stamped before the read, so a line landing between the two costs
        // another look, never a missed line.
        let Some(stamp) = FileStamp::of_blocking(path) else {
            *self = Self::default();
            return Err(std::fs::metadata(path).err().unwrap_or_else(|| ErrorKind::NotFound.into()));
        };
        if self.stamp == Some(stamp) {
            return Ok(());
        }
        let read = std::fs::File::open(path).and_then(|file| self.read_on(file, &stamp));
        match read {
            Ok(()) => self.stamp = Some(stamp),
            // Half a read may be counted already.
            Err(_) => *self = Self::default(),
        }
        read
    }

    fn read_on(&mut self, mut file: std::fs::File, stamp: &FileStamp) -> std::io::Result<()> {
        if !self.continues(&mut file, stamp)? {
            *self = Self::default();
        }
        if let Some((reader, turns, max_seq)) = self.before_tail.take() {
            self.state.reader = reader;
            self.state.turns.truncate(turns);
            self.state.max_seq = max_seq;
        }
        file.seek(SeekFrom::Start(self.end))?;
        let mut file = BufReader::with_capacity(1 << 18, file);
        let mut line = Vec::new();
        while file.read_until(b'\n', &mut line)? > 0 {
            if line.last() == Some(&b'\n') {
                self.mark = Some((self.end, line[..line.len().min(MARK)].to_vec()));
                self.end += line.len() as u64;
            } else {
                self.before_tail = Some((self.state.reader.clone(), self.state.turns.len(), self.state.max_seq));
            }
            self.state.read(&line);
            line.clear();
        }
        Ok(())
    }

    /// Whether `file` is the one read before with nothing but more on the end.
    fn continues(&self, file: &mut std::fs::File, stamp: &FileStamp) -> std::io::Result<bool> {
        let (Some(last), Some((at, mark))) = (&self.stamp, &self.mark) else { return Ok(false) };
        // Written to at the same size is a rewrite, since an append always adds.
        if !last.same_file(stamp) || stamp.len() < self.end || stamp.len() == last.len() {
            return Ok(false);
        }
        let mut found = vec![0; mark.len()];
        file.seek(SeekFrom::Start(*at))?;
        file.read_exact(&mut found)?;
        Ok(found == *mark)
    }
}

/// A line's `seq`, off the envelope's opening fields where they are spelled the
/// way Carbon writes them, since a line can carry megabytes after them.
fn seq_of(line: &[u8]) -> Option<u64> {
    #[derive(Deserialize)]
    struct SeqLine {
        seq: u64,
    }

    fn opening(line: &[u8]) -> Option<u64> {
        let mut rest = line;
        for key in [&b"{\"id\":\""[..], b",\"sessionId\":\"", b",\"harness\":\""] {
            rest = rest.strip_prefix(key)?;
            let close = rest.iter().position(|b| matches!(b, b'"' | b'\\'))?;
            rest = rest[close..].strip_prefix(b"\"")?;
        }
        rest = rest.strip_prefix(b",\"seq\":")?;
        let digits = rest.iter().position(|b| !b.is_ascii_digit())?;
        (rest[digits] == b',').then(|| std::str::from_utf8(&rest[..digits]).ok()?.parse().ok())?
    }

    opening(line).or_else(|| serde_json::from_slice::<SeqLine>(line).ok().map(|line| line.seq))
}

type Logs = HashMap<PathBuf, Arc<Mutex<SessionLog>>>;
static LOGS: LazyLock<Mutex<Logs>> = LazyLock::new(Default::default);

/// Brings the log at `path` up to date and answers `ask` from it. `None` where
/// there is no log, which is a session that never started. Blocks on the disk.
pub(crate) fn with<T>(path: &Path, ask: impl FnOnce(&SessionLog) -> T) -> std::io::Result<Option<T>> {
    let log = LOGS.lock().unwrap_or_else(|e| e.into_inner()).entry(path.to_owned()).or_default().clone();
    // Held across the read, so two askers never count one line twice.
    let mut log = log.lock().unwrap_or_else(|e| e.into_inner());
    match log.refresh(path) {
        Ok(()) => Ok(Some(ask(&log))),
        Err(e) if e.kind() == ErrorKind::NotFound => {
            LOGS.lock().unwrap_or_else(|e| e.into_inner()).remove(path);
            Ok(None)
        }
        Err(e) => Err(e),
    }
}

/// Brings many logs up to date at once, so a page asking about each in turn
/// finds them read. The first open after a restart reads every log there is,
/// and one at a time that kept a single core busy while the rest sat idle.
/// Answers nothing: a log that failed here is read again, and reported, by [`with`].
pub(crate) fn read_ahead(paths: impl IntoIterator<Item = PathBuf>) {
    let paths: Vec<PathBuf> = paths.into_iter().collect();
    let readers = thread::available_parallelism().map_or(1, usize::from).min(READERS).min(paths.len());
    if readers < 2 {
        return;
    }
    let next = Mutex::new(paths.iter());
    let take = || next.lock().unwrap_or_else(|e| e.into_inner()).next();
    thread::scope(|scope| {
        for _ in 0..readers {
            let reader = thread::Builder::new().spawn_scoped(scope, || {
                while let Some(path) = take() {
                    let _ = with(path, |_| ());
                }
            });
            // At the process's thread limit, what is left is read by the asker.
            if reader.is_err() {
                break;
            }
        }
    });
}

/// [`with`], off the async threads.
pub(crate) async fn ask<T: Send + 'static>(
    path: PathBuf,
    ask: impl FnOnce(&SessionLog) -> T + Send + 'static,
) -> std::io::Result<Option<T>> {
    tokio::task::spawn_blocking(move || with(&path, ask)).await.map_err(std::io::Error::other)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn event(id: u32, seq: u64, kind: &str, output: u64) -> String {
        serde_json::json!({
            "id": format!("event-{id}"), "sessionId": "s", "harness": "claude_code", "seq": seq,
            "ts": "2026-11-01T01:00:00Z", "turnId": null, "subagent": null,
            "payload": { "type": kind, "usage": { "perModel": [{ "model": "opus", "outputTokens": output }] } },
        })
        .to_string()
    }

    fn append(path: &Path, text: &str) {
        std::fs::OpenOptions::new().create(true).append(true).open(path).unwrap().write_all(text.as_bytes()).unwrap();
    }

    /// What the log says now, beside what a first read of the same file says.
    fn read(path: &Path) -> (Vec<u64>, Option<u64>) {
        let facts = |log: &SessionLog| (log.turns().iter().map(|t| t.fresh).collect(), log.max_seq());
        let kept = with(path, facts).unwrap().unwrap();
        let mut fresh = SessionLog::default();
        fresh.refresh(path).unwrap();
        assert_eq!(kept, facts(&fresh));
        let whole = |log: &SessionLog| {
            let turns = log.turns().iter();
            turns.map(|t| format!("{:?}", (t.at, t.harness, t.main, &t.usage, t.fresh, t.cache_read, t.duration_ms))).collect::<Vec<_>>()
        };
        assert_eq!(with(path, whole).unwrap().unwrap(), whole(&fresh));
        kept
    }

    fn scratch() -> PathBuf {
        std::env::temp_dir().join(format!("carbon-log-{}.jsonl", uuid::Uuid::now_v7()))
    }

    #[test]
    fn a_grown_log_answers_as_a_whole_read_would() {
        let path = scratch();
        append(&path, &format!("{}\n{}\n", event(1, 0, "user_message", 0), event(2, 7, "turn_completed", 100)));
        assert_eq!(read(&path), (vec![100], Some(7)));
        // The reading is cumulative, so the second turn only adds up if the first is remembered.
        append(&path, &format!("{}\n", event(3, 3, "turn_completed", 150)));
        assert_eq!(read(&path), (vec![100, 50], Some(7)));
        std::fs::remove_file(&path).unwrap();
        assert!(with(&path, |_| ()).unwrap().is_none());
    }

    #[test]
    fn a_line_still_being_written_is_counted_once() {
        let path = scratch();
        append(&path, &format!("{}\n", event(1, 0, "turn_completed", 100)));
        read(&path);
        let line = event(2, 1, "turn_completed", 160);
        append(&path, &line[..60]);
        assert_eq!(read(&path).0, [100]);
        append(&path, &line[60..]);
        assert_eq!(read(&path), (vec![100, 60], Some(1)));
        append(&path, &format!("\n{}\n", event(3, 2, "turn_completed", 170)));
        assert_eq!(read(&path), (vec![100, 60, 10], Some(2)));
        std::fs::remove_file(&path).unwrap();
    }

    #[test]
    fn a_rewritten_log_is_read_again_from_the_start() {
        let path = scratch();
        append(&path, &format!("{}\n{}\n", event(1, 0, "turn_completed", 100), event(2, 9, "turn_completed", 200)));
        read(&path);
        // In place and longer: the inode and length both say it only grew.
        let longer: String = (10..14).map(|i| format!("{}\n", event(i, i.into(), "turn_completed", 5))).collect();
        std::fs::write(&path, longer).unwrap();
        assert_eq!(read(&path), (vec![5, 0, 0, 0], Some(13)));
        std::fs::write(&path, format!("{}\n", event(20, 1, "turn_completed", 3))).unwrap();
        assert_eq!(read(&path), (vec![3], Some(1)));
        std::fs::remove_file(&path).unwrap();
    }

    /// Every way a log can change under a kept reading, each on logs of its own
    /// and all read at once, beside a first read of the same file.
    #[test]
    fn logs_read_ahead_answer_as_a_whole_read_of_each_would() {
        fn whole(log: u64) -> Vec<String> {
            (0..20 + log).map(|i| event(i as u32, i, if i % 3 == 0 { "turn_completed" } else { "user_message" }, 100 + i)).collect()
        }
        fn write(path: &Path, lines: &[String]) {
            std::fs::write(path, lines.join("\n") + "\n").unwrap();
        }
        type Change = fn(&Path, Vec<String>);
        let changes: [Change; 10] = [
            |_, _| {},
            |path, _| append(path, &format!("{}\n", event(90, 90, "turn_completed", 900))),
            |path, lines| write(path, &lines[..7]),
            // The same size, first in an earlier turn alone and then down to the last line.
            |path, lines| write(path, &lines.iter().map(|line| line.replace(":103}", ":999}")).collect::<Vec<_>>()),
            |path, lines| write(path, &lines.iter().map(|line| line.replace("Tokens\":1", "Tokens\":2")).collect::<Vec<_>>()),
            |path, _| std::fs::remove_file(path).unwrap(),
            |path, _| append(path, &event(90, 90, "turn_completed", 900)[..80]),
            |path, _| append(path, &event(90, 90, "turn_completed", 900)),
            // An edited message, longer and then the same length.
            |path, mut lines| {
                lines[1] = lines[1].replace("event-1", "event-1-edited");
                write(path, &lines);
            },
            |path, mut lines| {
                lines[1] = lines[1].replace("user_message", "USER_MESSAGE");
                write(path, &lines);
            },
        ];
        let dir = std::env::temp_dir().join(format!("carbon-logs-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir(&dir).unwrap();
        let logs: Vec<(PathBuf, Vec<String>, &Change)> = (0..40)
            .map(|i| (dir.join(format!("{i}.jsonl")), whole(i as u64), &changes[i % changes.len()]))
            .collect();
        let ahead = || {
            // Two pages ask at once, and one names a log twice.
            thread::scope(|scope| {
                scope.spawn(|| read_ahead(logs.iter().map(|(path, ..)| path.clone())));
                read_ahead(logs.iter().chain(&logs[..3]).map(|(path, ..)| path.clone()));
            });
            for (path, ..) in &logs {
                let kept = LOGS.lock().unwrap().get(path).cloned();
                assert_eq!(kept.is_some_and(|log| log.lock().unwrap().stamp.is_some()), path.exists());
                match path.exists() {
                    true => drop(read(path)),
                    false => assert!(with(path, |_| ()).unwrap().is_none()),
                }
            }
        };
        ahead();
        logs.iter().for_each(|(path, lines, _)| write(path, lines));
        ahead();
        ahead();
        logs.iter().for_each(|(path, lines, change)| change(path, lines.clone()));
        ahead();
        for (path, ..) in logs.iter().filter(|(path, ..)| path.exists()) {
            append(path, &format!("\n{}\n", event(95, 95, "turn_completed", 950)));
        }
        ahead();
        std::fs::remove_dir_all(&dir).unwrap();
        ahead();
    }

    fn max_seq(log: &str) -> Option<u64> {
        let mut state = State::default();
        log.lines().for_each(|line| state.read(line.as_bytes()));
        state.max_seq
    }

    /// The two harnesses number subagents differently and one rule has to serve
    /// both. Claude Code restarts a subagent at 0 in this same log, so reading
    /// the last line reset a resumed session to 0 and every event after sorted
    /// above the whole history — the transcript looked like the reply had never
    /// arrived. Codex numbers its subagent lines through the main counter, so
    /// skipping them would hand the same `seq` out twice.
    #[test]
    fn resumes_past_a_subagent_that_settled_last() {
        let claude = concat!(
            r#"{"seq":41,"subagent":null,"payload":{"type":"turn_completed"}}"#,
            "\n",
            r#"{"seq":0,"subagent":{"id":"toolu_1","label":null},"payload":{"type":"subagent_completed"}}"#,
            "\n",
        );

        assert_eq!(max_seq(claude), Some(41));

        let codex = concat!(
            r#"{"seq":41,"subagent":null,"payload":{"type":"turn_completed"}}"#,
            "\n",
            r#"{"seq":42,"subagent":{"id":"t_1","label":null},"payload":{"type":"subagent_completed"}}"#,
            "\n",
        );

        assert_eq!(
            max_seq(codex),
            Some(42),
            "Codex numbers a subagent line through the main counter"
        );

        assert_eq!(max_seq(""), None);
    }

    #[test]
    fn seq_is_read_off_the_envelope_and_never_out_of_a_payload() {
        assert_eq!(seq_of(event(1, 42, "user_message", 0).as_bytes()), Some(42));
        assert_eq!(seq_of(br#"{"payload":{"seq":9},"seq":4}"#), Some(4));
        assert_eq!(seq_of(br#"{"id":"a\",\"seq\":8,","sessionId":"s","harness":"x","seq":5,"ts":""}"#), Some(5));
        assert_eq!(seq_of(br#"{"payload":{"seq":9}}"#), None);
        assert_eq!(seq_of(b"torn"), None);
    }
}
