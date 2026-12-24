use anyhow::{ensure, Context, Result};
use imara_diff::{Algorithm, Diff, InternedInput};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};

use super::CanvasKey;

/// Steps one canvas keeps, however small.
const CANVAS_STEPS: usize = 100;
/// Bytes of changed text one canvas keeps before its oldest steps go.
const CANVAS_BYTES: usize = 16 << 20;
/// Bytes kept across every canvas; past it, the least recently edited canvas gives up steps first.
const TOTAL_BYTES: usize = 64 << 20;
/// Charged per step on top of its text, covering its hashes and its canvas's key, so tiny steps still count.
const STEP_OVERHEAD: usize = 512;
/// A changed range longer than this is searched for unchanged lines worth leaving out.
const COARSE_SPAN: usize = 4 << 10;

type Hash = [u8; 32];

fn hash(text: &str) -> Hash {
    Sha256::digest(text.as_bytes()).into()
}

/// Text that differs between two files, with where it starts in each.
struct Span {
    before: usize,
    after: usize,
    removed: String,
    inserted: String,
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

/// Byte offset of every line, and the end of the last one.
fn line_offsets<'a>(lines: impl Iterator<Item = &'a str>) -> Vec<usize> {
    std::iter::once(0)
        .chain(lines.scan(0, |at, line| {
            *at += line.len();
            Some(*at)
        }))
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
        let (start, end) = shared_ends(before, after);
        let old = &before[start..before.len() - end];
        let new = &after[start..after.len() - end];
        let mut spans = Vec::new();
        let mut push = |old_at: usize, new_at: usize, old: &str, new: &str| {
            let (skip, end) = shared_ends(old, new);
            spans.push(Span {
                before: start + old_at + skip,
                after: start + new_at + skip,
                removed: old[skip..old.len() - end].to_owned(),
                inserted: new[skip..new.len() - end].to_owned(),
            });
        };
        if old.len() + new.len() <= COARSE_SPAN {
            push(0, 0, old, new);
        } else {
            // One command can touch layers at both ends of the file, so keep only the lines that moved.
            let input = InternedInput::new(old, new);
            let diff = Diff::compute(Algorithm::Histogram, &input);
            let old_lines = line_offsets(input.before.iter().map(|t| input.interner[*t]));
            let new_lines = line_offsets(input.after.iter().map(|t| input.interner[*t]));
            for hunk in diff.hunks() {
                let o = old_lines[hunk.before.start as usize]..old_lines[hunk.before.end as usize];
                let n = new_lines[hunk.after.start as usize]..new_lines[hunk.after.end as usize];
                push(o.start, n.start, &old[o], &new[n]);
            }
        }
        Step {
            spans,
            before: hash(before),
            after: hash(after),
        }
    }

    fn cost(&self) -> usize {
        let text = |s: &Span| s.removed.len() + s.inserted.len() + size_of::<Span>();
        self.spans.iter().map(text).sum::<usize>() + STEP_OVERHEAD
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
            out.push_str(new);
            copied = at + old.len();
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

    fn trim(&mut self, keep: &CanvasKey) {
        while self.bytes > TOTAL_BYTES {
            let Some(key) = self
                .canvases
                .iter()
                .filter(|(key, _)| *key != keep)
                .min_by_key(|(_, canvas)| canvas.edited)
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

    /// Carry a canvas's history to its new location; with no destination it is dropped.
    pub(super) fn relocate(&mut self, from: &CanvasKey, to: Option<CanvasKey>) {
        let Some(canvas) = self.canvases.remove(from) else {
            return;
        };
        match to {
            Some(to) => {
                if let Some(old) = self.canvases.insert(to, canvas) {
                    self.bytes -= old.bytes;
                }
            }
            None => self.bytes -= canvas.bytes,
        }
    }

    /// Move many canvases at once, so two canvases trading places keep their own histories.
    pub(super) fn relocate_all(&mut self, moves: Vec<(CanvasKey, CanvasKey)>) {
        let taken: Vec<_> = moves
            .into_iter()
            .filter_map(|(from, to)| Some((to, self.canvases.remove(&from)?)))
            .collect();
        for (to, canvas) in taken {
            if let Some(old) = self.canvases.insert(to, canvas) {
                self.bytes -= old.bytes;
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

    #[test]
    fn an_oversize_edit_can_still_be_undone() {
        let mut history = Histories::default();
        record(&mut history, "a", "", "previous");
        let huge = "z".repeat(TOTAL_BYTES + 1);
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
    fn spans_stop_on_character_boundaries() {
        let step = Step::new("café ☕ au lait", "café 🍵 au lait");
        let span = &step.spans[0];
        assert_eq!(
            (span.removed.as_str(), span.inserted.as_str()),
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
}
