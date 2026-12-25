use anyhow::{ensure, Context, Result};
use flate2::{read::GzDecoder, write::GzEncoder, Compression};
use sha2::{Digest, Sha256};
use std::{
    borrow::Cow,
    collections::{HashMap, VecDeque},
    io::{Read, Write},
    ops::Range,
};

use super::CanvasKey;

/// Steps one canvas keeps, however small.
const CANVAS_STEPS: usize = 100;
/// Bytes of changed text one canvas keeps before its oldest steps go.
const CANVAS_BYTES: usize = 16 << 20;
/// Bytes kept across every canvas, not counting the newest step too large for `CANVAS_BYTES`.
const TOTAL_BYTES: usize = 64 << 20;
/// Charged per step on top of its text, covering its hashes and its canvas's key, so tiny steps still count.
const STEP_OVERHEAD: usize = 512;
/// A changed range longer than this is searched for unchanged lines worth leaving out.
const COARSE_SPAN: usize = 4 << 10;
/// How many times a range between matched lines is searched again, which bounds the time any edit can take.
const DIFF_DEPTH: usize = 4;

type Hash = [u8; 32];

fn hash(text: &str) -> Hash {
    Sha256::digest(text.as_bytes()).into()
}

/// Text a step holds, gzipped where the step would otherwise pass its canvas's limit.
enum Text {
    Plain(String),
    Gzip(Vec<u8>),
}

impl Text {
    fn stored(&self) -> usize {
        match self {
            Text::Plain(text) => text.len(),
            Text::Gzip(bytes) => bytes.len(),
        }
    }

    fn open(&self) -> Result<Cow<'_, str>> {
        Ok(match self {
            Text::Plain(text) => text.into(),
            Text::Gzip(bytes) => {
                let mut text = String::new();
                GzDecoder::new(&bytes[..]).read_to_string(&mut text)?;
                text.into()
            }
        })
    }

    fn gzip(&mut self) {
        let Text::Plain(text) = self else { return };
        let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
        let packed = encoder.write_all(text.as_bytes()).and_then(|()| encoder.finish());
        // Embedded images hardly shrink, and one that grew is better left alone.
        if let Some(bytes) = packed.ok().filter(|bytes| bytes.len() < text.len()) {
            *self = Text::Gzip(bytes);
        }
    }
}

/// Text that differs between two files, with where it starts in each.
struct Span {
    before: usize,
    after: usize,
    removed: Text,
    inserted: Text,
}

impl Span {
    fn cost(&self) -> usize {
        self.removed.stored() + self.inserted.stored() + size_of::<Span>()
    }
}

/// How many bytes `a` and `b` share at the start and at the end, never splitting a character.
fn shared_ends(a: &str, b: &str) -> (usize, usize) {
    let (x, y) = (a.as_bytes(), b.as_bytes());
    let mut start = x.iter().zip(y).take_while(|(x, y)| x == y).count();
    while !a.is_char_boundary(start) || !b.is_char_boundary(start) {
        start -= 1;
    }
    let (x, y) = (&x[start..], &y[start..]);
    let mut end = x
        .iter()
        .rev()
        .zip(y.iter().rev())
        .take_while(|(x, y)| x == y)
        .count();
    while !a.is_char_boundary(a.len() - end) || !b.is_char_boundary(b.len() - end) {
        end -= 1;
    }
    (start, end)
}

/// Where a line sits in the two ranges being compared, and how often it appears in each.
#[derive(Clone, Copy, Default)]
struct Seen {
    old: (u32, usize),
    new: (u32, usize),
}

/// Two files as line numbers, compared by the lines each holds exactly once.
/// A layer's id is such a line, so the time stays near linear however many layers changed.
struct Lines {
    old: Vec<usize>,
    new: Vec<usize>,
    seen: Vec<Seen>,
    hunks: Vec<(Range<usize>, Range<usize>)>,
}

impl Lines {
    /// Collect the ranges of lines that differ, in order.
    fn diff(&mut self, mut old: Range<usize>, mut new: Range<usize>, depth: usize) {
        while !old.is_empty() && !new.is_empty() && self.old[old.start] == self.new[new.start] {
            old.start += 1;
            new.start += 1;
        }
        while !old.is_empty() && !new.is_empty() && self.old[old.end - 1] == self.new[new.end - 1] {
            old.end -= 1;
            new.end -= 1;
        }
        if old.is_empty() && new.is_empty() {
            return;
        }
        let anchors = if old.is_empty() || new.is_empty() || depth == 0 {
            Vec::new()
        } else {
            self.anchors(old.clone(), new.clone())
        };
        if anchors.is_empty() {
            self.hunks.push((old, new));
            return;
        }
        for (o, n) in anchors {
            self.diff(old.start..o, new.start..n, depth - 1);
            (old.start, new.start) = (o + 1, n + 1);
        }
        self.diff(old, new, depth - 1);
    }

    /// The longest run of lines unique to both ranges that keeps the same order in each.
    fn anchors(&mut self, old: Range<usize>, new: Range<usize>) -> Vec<(usize, usize)> {
        for at in old.clone() {
            let seen = &mut self.seen[self.old[at]].old;
            *seen = (seen.0 + 1, at);
        }
        for at in new.clone() {
            let seen = &mut self.seen[self.new[at]].new;
            *seen = (seen.0 + 1, at);
        }
        let unique: Vec<_> = old
            .clone()
            .filter_map(|at| match self.seen[self.old[at]] {
                Seen {
                    old: (1, o),
                    new: (1, n),
                } => Some((o, n)),
                _ => None,
            })
            .collect();
        for &line in self.old[old].iter().chain(&self.new[new]) {
            self.seen[line] = Seen::default();
        }
        // `ends[k]` closes the run of k + 1 lines that finishes earliest in the new file.
        let mut ends: Vec<usize> = Vec::new();
        let mut previous = vec![None; unique.len()];
        for (i, &(_, n)) in unique.iter().enumerate() {
            let k = ends.partition_point(|&end| unique[end].1 < n);
            previous[i] = k.checked_sub(1).map(|k| ends[k]);
            if k == ends.len() {
                ends.push(i);
            } else {
                ends[k] = i;
            }
        }
        let mut run: Vec<_> = std::iter::successors(ends.last().copied(), |&i| previous[i])
            .map(|i| unique[i])
            .collect();
        run.reverse();
        run
    }
}

/// Byte ranges of the lines that differ between two texts. A comma ends a line here too: a saved layer is
/// one line of the file, and an image inside it must stay out of a step that changes only what surrounds it.
fn changed_lines(old: &str, new: &str) -> Vec<(Range<usize>, Range<usize>)> {
    let mut ids = HashMap::new();
    let mut number = |text| {
        let (mut lines, mut offsets) = (Vec::new(), vec![0]);
        for line in str::split_inclusive(text, ['\n', ',']) {
            let next = ids.len();
            lines.push(*ids.entry(line).or_insert(next));
            offsets.push(offsets[offsets.len() - 1] + line.len());
        }
        (lines, offsets)
    };
    let (old, old_at) = number(old);
    let (new, new_at) = number(new);
    let (olds, news) = (0..old.len(), 0..new.len());
    let mut lines = Lines {
        old,
        new,
        seen: vec![Seen::default(); ids.len()],
        hunks: Vec::new(),
    };
    lines.diff(olds, news, DIFF_DEPTH);
    lines
        .hunks
        .into_iter()
        .map(|(o, n)| {
            (
                old_at[o.start]..old_at[o.end],
                new_at[n.start]..new_at[n.end],
            )
        })
        .collect()
}

/// Byte ranges that differ between two files, in order and trimmed to the characters that do.
fn changed_ranges(before: &str, after: &str) -> Vec<(Range<usize>, Range<usize>)> {
    let (start, end) = shared_ends(before, after);
    let old = &before[start..before.len() - end];
    let new = &after[start..after.len() - end];
    let trimmed = |o: Range<usize>, n: Range<usize>| {
        let (skip, end) = shared_ends(&old[o.clone()], &new[n.clone()]);
        (
            start + o.start + skip..start + o.end - end,
            start + n.start + skip..start + n.end - end,
        )
    };
    // One command can touch layers at both ends of the file, so keep only the lines that differ.
    let mut ranges: Vec<_> = if old.len() + new.len() > COARSE_SPAN {
        changed_lines(old, new)
            .into_iter()
            .map(|(o, n)| trimmed(o, n))
            .collect()
    } else {
        Vec::new()
    };
    // Where most lines differ, the whole range costs less than its pieces.
    let whole = old.len() + new.len() + size_of::<Span>();
    if ranges.is_empty() || ranges.iter().map(|(o, n)| o.len() + n.len() + size_of::<Span>()).sum::<usize>() > whole {
        ranges = vec![trimmed(0..old.len(), 0..new.len())];
    }
    ranges
}

/// A change to a text: where in it, how many bytes go, and what takes their place.
pub(super) type TextChange = (usize, usize, String);

/// What turns `before` into `after`, in order, each placed by its bytes in `before`.
pub(super) fn text_changes(before: &str, after: &str) -> Vec<TextChange> {
    changed_ranges(before, after)
        .into_iter()
        .filter(|(o, n)| !o.is_empty() || !n.is_empty())
        .map(|(o, n)| (o.start, o.len(), after[n].to_owned()))
        .collect()
}

/// One edit as what differs between the file before and after it.
pub(super) struct Step {
    spans: Vec<Span>,
    before: Hash,
    after: Hash,
}

impl Step {
    pub(super) fn new(before: &str, after: &str) -> Self {
        let spans = changed_ranges(before, after)
            .into_iter()
            .map(|(o, n)| Span {
                before: o.start,
                after: n.start,
                removed: Text::Plain(before[o].to_owned()),
                inserted: Text::Plain(after[n].to_owned()),
            })
            .collect();
        let mut step = Step {
            spans,
            before: hash(before),
            after: hash(after),
        };
        // An older file's first edit rewrites every line, and would be dropped by the edit after it.
        if step.cost() > CANVAS_BYTES {
            for span in &mut step.spans {
                span.removed.gzip();
                span.inserted.gzip();
            }
        }
        step
    }

    fn cost(&self) -> usize {
        self.spans.iter().map(Span::cost).sum::<usize>() + STEP_OVERHEAD
    }

    /// The file on the other side of this step, or an error when `raw` is not this side's file.
    fn apply(&self, raw: &str, redo: bool) -> Result<String> {
        let expected = if redo { &self.before } else { &self.after };
        ensure!(&hash(raw) == expected, "Canvas has changed since this edit");
        let mut out = String::with_capacity(raw.len());
        let mut copied = 0;
        for span in &self.spans {
            let (at, old, new) = if redo {
                (span.before, &span.removed, &span.inserted)
            } else {
                (span.after, &span.inserted, &span.removed)
            };
            out.push_str(&raw[copied..at]);
            out.push_str(&new.open()?);
            copied = at + old.open()?.len();
        }
        out.push_str(&raw[copied..]);
        Ok(out)
    }
}

#[derive(Default)]
struct Canvas {
    steps: VecDeque<Step>,
    /// Steps before this index are applied; the rest were undone and wait for redo.
    done: usize,
    bytes: usize,
    edited: u64,
}

impl Canvas {
    /// Drop the step furthest from the file as it stands, since the rest are unreachable without the nearer ones.
    fn pop_furthest(&mut self) -> usize {
        let step = if self.done > 0 {
            self.done -= 1;
            self.steps.pop_front()
        } else {
            self.steps.pop_back()
        };
        let cost = step.map_or(0, |s| s.cost());
        self.bytes -= cost;
        cost
    }
}

/// Command undo history, one list per canvas so one canvas's edits never push out another's.
#[derive(Default)]
pub(super) struct Histories {
    canvases: HashMap<CanvasKey, Canvas>,
    bytes: usize,
    clock: u64,
}

impl Histories {
    /// Record an edit already saved, dropping anything this canvas could have redone.
    pub(super) fn record(&mut self, key: &CanvasKey, step: Step) {
        self.clock += 1;
        let canvas = self.canvases.entry(key.clone()).or_default();
        canvas.edited = self.clock;
        for step in canvas.steps.drain(canvas.done..) {
            canvas.bytes -= step.cost();
            self.bytes -= step.cost();
        }
        canvas.bytes += step.cost();
        self.bytes += step.cost();
        canvas.steps.push_back(step);
        canvas.done = canvas.steps.len();
        // The newest step always stays, so an edit larger than any budget can still be undone.
        while canvas.steps.len() > 1
            && (canvas.steps.len() > CANVAS_STEPS || canvas.bytes > CANVAS_BYTES)
        {
            self.bytes -= canvas.pop_furthest();
        }
        self.trim(key);
    }

    /// Bring every canvas back under `TOTAL_BYTES`. The newest oversized step sits on top of that limit,
    /// so it can only push out another oversized step, never a canvas's ordinary ones.
    fn trim(&mut self, keep: &CanvasKey) {
        let oversized = |canvas: &Canvas| canvas.bytes > CANVAS_BYTES;
        let spared = self
            .canvases
            .iter()
            .filter(|(_, canvas)| oversized(canvas))
            .max_by_key(|(_, canvas)| canvas.edited)
            .map(|(key, canvas)| (key.clone(), canvas.bytes));
        let (spared, extra) = spared.unzip();
        while self.bytes - extra.unwrap_or(0) > TOTAL_BYTES {
            let Some(key) = self
                .canvases
                .iter()
                .filter(|(key, _)| *key != keep && Some(*key) != spared.as_ref())
                .min_by_key(|(_, canvas)| (!oversized(canvas), canvas.edited))
                .map(|(key, _)| key.clone())
            else {
                return;
            };
            let canvas = self.canvases.get_mut(&key).expect("picked above");
            self.bytes -= canvas.pop_furthest();
            if canvas.steps.is_empty() {
                self.canvases.remove(&key);
            }
        }
    }

    /// The file one undo or redo would write, checked against the file on disk now.
    pub(super) fn preview(&self, key: &CanvasKey, raw: &str, redo: bool) -> Result<String> {
        let canvas = self.canvases.get(key);
        let step = canvas
            .and_then(|c| {
                if redo {
                    c.steps.get(c.done)
                } else {
                    c.done.checked_sub(1).and_then(|i| c.steps.get(i))
                }
            })
            .context("No matching CLI edit in this server's undo history")?;
        step.apply(raw, redo)
    }

    /// Move past the step `preview` checked, once its file is saved.
    pub(super) fn advance(&mut self, key: &CanvasKey, redo: bool) {
        if let Some(canvas) = self.canvases.get_mut(key) {
            canvas.done = if redo {
                (canvas.done + 1).min(canvas.steps.len())
            } else {
                canvas.done.saturating_sub(1)
            };
        }
    }

    /// Forget what a name held, for a canvas that is new to it.
    pub(super) fn clear(&mut self, key: &CanvasKey) {
        if let Some(canvas) = self.canvases.remove(key) {
            self.bytes -= canvas.bytes;
        }
    }

    /// Carry a canvas's history to its new location; with no destination it is dropped.
    pub(super) fn relocate(&mut self, from: &CanvasKey, to: Option<CanvasKey>) {
        match to {
            Some(to) => self.relocate_all(vec![(from.clone(), to)]),
            None => self.clear(from),
        }
    }

    /// Move many canvases at once, so two canvases trading places keep their own histories.
    /// A destination loses what it held even when the canvas moving in has none of its own.
    pub(super) fn relocate_all(&mut self, moves: Vec<(CanvasKey, CanvasKey)>) {
        let taken: Vec<_> = moves
            .into_iter()
            .map(|(from, to)| (to, self.canvases.remove(&from)))
            .collect();
        for (to, canvas) in taken {
            self.clear(&to);
            if let Some(canvas) = canvas {
                self.canvases.insert(to, canvas);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    fn key(name: &str) -> CanvasKey {
        (String::new(), String::new(), name.to_owned())
    }

    fn record(history: &mut Histories, name: &str, before: &str, after: &str) {
        history.record(&key(name), Step::new(before, after));
    }

    /// Pretty JSON of about `bytes` bytes with one layer per line, as the editor writes it.
    fn document(bytes: usize) -> String {
        let mut doc = String::from("{\n  \"version\": 1,\n  \"elements\": [\n");
        let mut i = 0;
        while doc.len() < bytes {
            doc.push_str(&format!(
                "    {{ \"id\": \"layer-{i}\", \"x\": {i}, \"y\": 0, \"fill\": \"#336699\" }},\n"
            ));
            i += 1;
        }
        doc.push_str("    { \"id\": \"last\" }\n  ]\n}\n");
        doc
    }

    fn edit(doc: &str, n: usize) -> String {
        doc.replacen(
            &format!("\"id\": \"layer-{}\", \"x\": {}", n * 300, n * 300),
            &format!("\"id\": \"layer-{}\", \"x\": {}", n * 300, n * 300 + 5),
            1,
        )
    }

    /// Debug builds hash and scan slowly, so the default run uses 1 MB; `CANVAS_TEST_MB=10` measures the real case.
    #[test]
    fn a_large_canvas_keeps_fifty_small_edits() {
        let mut history = Histories::default();
        let mb = std::env::var("CANVAS_TEST_MB").map_or(1, |v| v.parse().unwrap());
        let original = document(mb << 20);
        let mut doc = original.clone();
        let started = Instant::now();
        for n in 1..=50 {
            let next = edit(&doc, n);
            assert_ne!(next, doc);
            record(&mut history, "big", &doc, &next);
            doc = next;
        }
        let recorded = started.elapsed();
        assert!(history.bytes < 64 << 10, "{} bytes kept", history.bytes);
        let started = Instant::now();
        for _ in 0..50 {
            doc = history.preview(&key("big"), &doc, false).unwrap();
            history.advance(&key("big"), false);
        }
        eprintln!(
            "50 edits on a {} byte canvas: {} bytes of history, record {recorded:?}, undo all {:?}",
            original.len(),
            history.bytes,
            started.elapsed()
        );
        assert!(doc == original);
        assert!(history.preview(&key("big"), &doc, false).is_err());
        doc = history.preview(&key("big"), &doc, true).unwrap();
        assert!(doc == edit(&original, 1));
    }

    #[test]
    fn editing_one_canvas_never_removes_anothers_steps() {
        let mut history = Histories::default();
        record(&mut history, "quiet", "a", "b");
        let big = "x".repeat(512 << 10);
        for n in 0..CANVAS_STEPS + 20 {
            record(&mut history, "busy", &n.to_string(), &big);
        }
        assert_eq!(history.preview(&key("quiet"), "b", false).unwrap(), "a");
        assert!(history.canvases[&key("busy")].bytes <= CANVAS_BYTES);
    }

    #[test]
    fn many_canvases_stay_within_the_total_and_lose_the_least_recent_first() {
        let mut history = Histories::default();
        let big = "y".repeat(10 << 20);
        for n in 0..10 {
            record(&mut history, &n.to_string(), "", &big);
        }
        assert!(history.bytes <= TOTAL_BYTES);
        assert!(!history.canvases.contains_key(&key("0")));
        assert!(history.canvases.contains_key(&key("9")));
        assert_eq!(
            history.bytes,
            history.canvases.values().map(|c| c.bytes).sum::<usize>()
        );
    }

    #[test]
    fn undo_refuses_when_the_file_changed_since() {
        let mut history = Histories::default();
        record(&mut history, "a", "one two", "one three");
        let err = history.preview(&key("a"), "one three!", false).unwrap_err();
        assert_eq!(err.to_string(), "Canvas has changed since this edit");
        assert_eq!(
            history.preview(&key("a"), "one three", false).unwrap(),
            "one two"
        );
    }

    #[test]
    fn a_new_edit_drops_what_could_be_redone() {
        let mut history = Histories::default();
        record(&mut history, "a", "1", "2");
        record(&mut history, "a", "2", "3");
        history.advance(&key("a"), false);
        record(&mut history, "a", "2", "4");
        assert!(history.preview(&key("a"), "4", true).is_err());
        assert_eq!(history.preview(&key("a"), "4", false).unwrap(), "2");
        history.advance(&key("a"), false);
        assert_eq!(history.preview(&key("a"), "2", false).unwrap(), "1");
    }

    /// Text gzip cannot bring under a limit. It only looks 32 KB back, so one random megabyte can repeat.
    fn noise(megabytes: usize) -> String {
        let mut random = Random(7);
        let text: String = (0..1 << 20)
            .map(|_| (b'!' + random.below(94) as u8) as char)
            .collect();
        text.repeat(megabytes)
    }

    #[test]
    fn converting_an_older_file_stays_undoable_after_the_next_edit() {
        let older = layers(0..60_000, "#336699");
        let converted = older.replace("\n      ", "").replace("\n        ", "");
        let edited = converted.replacen("#336699", "#ffffff", 1);
        assert!(older.len() + converted.len() > CANVAS_BYTES);
        let mut history = Histories::default();
        record(&mut history, "a", &older, &converted);
        record(&mut history, "a", &converted, &edited);
        assert!(history.preview(&key("a"), &edited, false).unwrap() == converted);
        history.advance(&key("a"), false);
        assert!(history.preview(&key("a"), &converted, false).unwrap() == older);
        history.advance(&key("a"), false);
        assert!(history.preview(&key("a"), &older, true).unwrap() == converted);
    }

    #[test]
    fn an_oversize_edit_can_still_be_undone() {
        let mut history = Histories::default();
        record(&mut history, "a", "", "previous");
        let huge = noise(80);
        record(&mut history, "a", "previous", &huge);
        assert_eq!(history.canvases[&key("a")].steps.len(), 1);
        assert_eq!(
            history.preview(&key("a"), &huge, false).unwrap(),
            "previous"
        );
    }

    #[test]
    fn trimming_an_undone_canvas_keeps_the_next_redo() {
        let mut history = Histories::default();
        record(&mut history, "a", "1", "2");
        record(&mut history, "a", "2", "3");
        history.advance(&key("a"), false);
        history.advance(&key("a"), false);
        history.canvases.get_mut(&key("a")).unwrap().pop_furthest();
        assert_eq!(history.preview(&key("a"), "1", true).unwrap(), "2");
    }

    #[test]
    fn an_edit_at_both_ends_keeps_only_what_changed() {
        let before = document(1 << 20);
        let after = before
            .replacen("#336699", "#ffffff", 1)
            .replacen("\"version\": 1,\n", "", 1)
            .replace(
                "{ \"id\": \"last\" }",
                "{ \"id\": \"last\", \"é\": 1 },\n    {}",
            );
        let step = Step::new(&before, &after);
        assert!(step.cost() < 2 << 10, "{} bytes kept", step.cost());
        assert!(step.apply(&after, false).unwrap() == before);
        assert!(step.apply(&before, true).unwrap() == after);
    }

    #[test]
    fn a_photo_between_two_changes_is_not_kept() {
        let photo = "iVBORw0K".repeat(64 << 10);
        let file = |x: usize, opacity: usize| {
            let layer = |id: &str| {
                format!("{{\"id\":\"{id}\",\n\"x\":{x},\"image\":\"{photo}{id}\",\"opacity\":\"{opacity}%\"\n}}")
            };
            format!("{{\n  \"elements\": [\n{}\n,{}\n  ]\n}}\n", layer("a"), layer("b"))
        };
        let (before, after) = (file(1, 100), file(25, 5));
        let step = Step::new(&before, &after);
        assert!(step.cost() < 2 << 10, "{} bytes kept", step.cost());
        assert!(step.apply(&after, false).unwrap() == before);
        assert!(step.apply(&before, true).unwrap() == after);
    }

    #[test]
    fn spans_stop_on_character_boundaries() {
        let step = Step::new("café ☕ au lait", "café 🍵 au lait");
        let span = &step.spans[0];
        assert_eq!(
            (&*span.removed.open().unwrap(), &*span.inserted.open().unwrap()),
            ("☕", "🍵")
        );
        let step = Step::new("aé", "aè");
        assert_eq!(step.apply("aè", false).unwrap(), "aé");
        let step = Step::new("abab", "ab");
        assert_eq!(step.apply("ab", false).unwrap(), "abab");
        assert_eq!(step.apply("abab", true).unwrap(), "ab");
    }

    #[test]
    fn history_follows_a_renamed_canvas_and_an_archived_one_drops_it() {
        let mut history = Histories::default();
        record(&mut history, "old", "a", "b");
        history.relocate(&key("old"), Some(key("new")));
        assert!(history.preview(&key("old"), "b", false).is_err());
        assert_eq!(history.preview(&key("new"), "b", false).unwrap(), "a");
        history.relocate(&key("new"), None);
        assert!(history.preview(&key("new"), "b", false).is_err());
        assert_eq!(history.bytes, 0);
    }

    #[test]
    fn swapped_canvases_keep_their_own_histories() {
        let mut history = Histories::default();
        record(&mut history, "a", "a0", "a1");
        record(&mut history, "b", "b0", "b1");
        history.relocate_all(vec![(key("a"), key("b")), (key("b"), key("a"))]);
        assert_eq!(history.preview(&key("b"), "a1", false).unwrap(), "a0");
        assert_eq!(history.preview(&key("a"), "b1", false).unwrap(), "b0");
    }

    /// Layers over several lines each, most of them repeated, as saved canvases are.
    fn layers(ids: impl Iterator<Item = usize>, fill: &str) -> String {
        let layer = |id| {
            format!(
                "    {{\n      \"id\": \"layer-{id}\",\n      \"kind\": \"Frame\",\n      \"effects\": [\n        {{\n          \"kind\": \"Fill\",\n          \"color\": \"{fill}\"\n        }}\n      ],\n      \"text\": \"é\"\n    }}"
            )
        };
        let layers: Vec<_> = ids.map(layer).collect();
        format!(
            "{{\n  \"version\": 1,\n  \"elements\": [\n{}\n  ]\n}}\n",
            layers.join(",\n")
        )
    }

    fn assert_exact(step: &Step, before: &str, after: &str) {
        assert!(step.apply(after, false).unwrap() == before);
        assert!(step.apply(before, true).unwrap() == after);
    }

    /// The limit is far above what a busy machine needs: a debug build takes about a second.
    #[test]
    fn an_edit_to_thousands_of_layers_stays_fast_and_small() {
        const LAYERS: usize = 30_000;
        let before = layers(0..LAYERS, "#336699");
        let after = layers(0..LAYERS, "#ffffff");
        let started = Instant::now();
        let step = Step::new(&before, &after);
        let recolored = started.elapsed();
        assert_eq!(step.spans.len(), LAYERS);
        assert!(step.cost() < before.len(), "{} bytes kept", step.cost());
        assert_exact(&step, &before, &after);

        let after = layers((0..LAYERS).rev(), "#336699");
        let started = Instant::now();
        let step = Step::new(&before, &after);
        let reversed = started.elapsed();
        assert!(step.spans.len() < 10, "{} spans", step.spans.len());
        assert_exact(&step, &before, &after);
        eprintln!(
            "{} bytes: recolored in {recolored:?}, reversed in {reversed:?}",
            before.len()
        );
        assert!(
            (recolored + reversed).as_secs() < 60,
            "{recolored:?}, {reversed:?}"
        );
    }

    #[test]
    fn an_edit_that_changes_most_lines_is_kept_whole() {
        let lines = |word: &str| {
            (0..2_000)
                .map(|n| format!("{word}{n}\n,\n"))
                .collect::<String>()
        };
        let (before, after) = (lines("a"), lines("b"));
        let step = Step::new(&before, &after);
        assert_eq!(step.spans.len(), 1);
        assert_exact(&step, &before, &after);
    }

    /// Small repeatable random numbers, so a failure can be run again.
    struct Random(u64);

    impl Random {
        fn below(&mut self, limit: usize) -> usize {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            (self.0 % limit as u64) as usize
        }

        /// Few distinct lines, so repeats and lines trading places are common.
        fn line(&mut self) -> String {
            const ENDS: [&str; 4] = ["\n", "\r\n", "é\n", ""];
            format!(
                "{}{}",
                "☕x".repeat(self.below(3)) + &self.below(400).to_string(),
                ENDS[self.below(4)]
            )
        }
    }

    #[test]
    fn random_edits_undo_and_redo_to_the_exact_files() {
        let mut random = Random(0x9e37_79b9_7f4a_7c15);
        for _ in 0..20 {
            let mut history = Histories::default();
            let mut lines: Vec<String> = (0..600).map(|_| random.line()).collect();
            let mut files = vec![lines.concat()];
            let mut at = 0;
            for _ in 0..150 {
                match random.below(4) {
                    0 if at > 0 => {
                        let undone = history.preview(&key("a"), &files[at], false).unwrap();
                        history.advance(&key("a"), false);
                        at -= 1;
                        assert!(undone == files[at]);
                    }
                    1 if at + 1 < files.len() => {
                        let redone = history.preview(&key("a"), &files[at], true).unwrap();
                        history.advance(&key("a"), true);
                        at += 1;
                        assert!(redone == files[at]);
                    }
                    _ => {
                        for _ in 0..=random.below(40) {
                            let (i, j) = (random.below(lines.len()), random.below(lines.len()));
                            match random.below(5) {
                                0 => lines.swap(i, j),
                                1 => lines[i.min(j)..i.max(j)].reverse(),
                                2 if lines.len() > 100 => drop(lines.remove(i)),
                                3 => lines.insert(i, random.line()),
                                _ => lines[i] = random.line(),
                            }
                        }
                        files.truncate(at + 1);
                        let next = lines.concat();
                        record(&mut history, "a", &files[at], &next);
                        files.push(next);
                        // Only what the step limit still holds can be undone.
                        let held = history.canvases[&key("a")].steps.len();
                        files.drain(..files.len() - 1 - held);
                        at = files.len() - 1;
                    }
                }
            }
            let bytes = history.canvases[&key("a")]
                .steps
                .iter()
                .map(Step::cost)
                .sum::<usize>();
            assert_eq!(history.bytes, bytes);
        }
    }

    #[test]
    fn an_oversize_edit_leaves_other_canvases_steps_alone() {
        let mut history = Histories::default();
        let names: Vec<_> = (0..20).map(|n| format!("small {n}")).collect();
        for name in &names {
            record(&mut history, name, "a", "b");
        }
        let huge = noise(80);
        record(&mut history, "huge", "", &huge);
        record(&mut history, "small 0", "b", "c");
        assert_eq!(history.preview(&key("small 0"), "c", false).unwrap(), "b");
        for name in &names[1..] {
            assert_eq!(history.preview(&key(name), "b", false).unwrap(), "a");
        }
        assert!(history
            .preview(&key("huge"), &huge, false)
            .unwrap()
            .is_empty());

        // Only one step may sit above the total, so a second takes the first one's place.
        record(&mut history, "huge too", "", &huge);
        assert!(!history.canvases.contains_key(&key("huge")));
        assert_eq!(history.canvases.len(), names.len() + 1);
        assert!(history.bytes <= TOTAL_BYTES + history.canvases[&key("huge too")].bytes);
        assert_eq!(
            history.bytes,
            history.canvases.values().map(|c| c.bytes).sum::<usize>()
        );
    }

    #[test]
    fn a_reused_name_never_gets_the_old_canvas_history() {
        let stale = || {
            let mut history = Histories::default();
            record(&mut history, "old", "blank", "layer");
            history.advance(&key("old"), false);
            history
        };
        let mut history = stale();
        history.relocate(&key("new"), Some(key("old")));
        assert!(history.preview(&key("old"), "blank", true).is_err());
        assert_eq!(history.bytes, 0);
        let mut history = stale();
        history.relocate_all(vec![(key("new"), key("old"))]);
        assert!(history.preview(&key("old"), "blank", true).is_err());
        assert_eq!(history.bytes, 0);
        let mut history = stale();
        history.clear(&key("old"));
        assert!(history.preview(&key("old"), "blank", true).is_err());
        assert_eq!(history.bytes, 0);
    }
}
