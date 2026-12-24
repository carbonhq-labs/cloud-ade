use anyhow::{ensure, Context, Result};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};

use super::CanvasKey;

/// Steps one canvas keeps, however small.
const CANVAS_STEPS: usize = 100;
/// Bytes of changed text one canvas keeps before its oldest steps go.
const CANVAS_BYTES: usize = 16 << 20;
/// Bytes kept across every canvas; past it, the least recently edited canvas gives up steps first.
const TOTAL_BYTES: usize = 64 << 20;
/// Charged per step on top of its text, so thousands of tiny steps still count.
const STEP_OVERHEAD: usize = 128;

type Hash = [u8; 32];

fn hash(text: &str) -> Hash {
    Sha256::digest(text.as_bytes()).into()
}

/// One edit as the single span that differs between the file before and after it.
struct Step {
    at: usize,
    removed: String,
    inserted: String,
    before: Hash,
    after: Hash,
}

impl Step {
    fn new(before: &str, after: &str) -> Self {
        let (b, a) = (before.as_bytes(), after.as_bytes());
        let mut start = b.iter().zip(a).take_while(|(x, y)| x == y).count();
        while !before.is_char_boundary(start) {
            start -= 1;
        }
        let room = b.len().min(a.len()) - start;
        let mut tail = b
            .iter()
            .rev()
            .zip(a.iter().rev())
            .take(room)
            .take_while(|(x, y)| x == y)
            .count();
        while !before.is_char_boundary(b.len() - tail) {
            tail -= 1;
        }
        Step {
            at: start,
            removed: before[start..b.len() - tail].to_owned(),
            inserted: after[start..a.len() - tail].to_owned(),
            before: hash(before),
            after: hash(after),
        }
    }

    fn cost(&self) -> usize {
        self.removed.len() + self.inserted.len() + STEP_OVERHEAD
    }

    /// The file on the other side of this step, or an error when `raw` is not this side's file.
    fn apply(&self, raw: &str, redo: bool) -> Result<String> {
        let (expected, old, new) = if redo {
            (&self.before, &self.removed, &self.inserted)
        } else {
            (&self.after, &self.inserted, &self.removed)
        };
        ensure!(&hash(raw) == expected, "Canvas has changed since this edit");
        let end = self.at + old.len();
        ensure!(
            raw.get(self.at..end) == Some(old.as_str()),
            "Canvas has changed since this edit"
        );
        Ok([&raw[..self.at], new, &raw[end..]].concat())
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
    fn pop_oldest(&mut self) -> usize {
        let cost = self.steps.pop_front().map_or(0, |s| s.cost());
        self.done = self.done.saturating_sub(1);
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
    pub(super) fn record(&mut self, key: &CanvasKey, before: &str, after: &str) {
        self.clock += 1;
        let canvas = self.canvases.entry(key.clone()).or_default();
        canvas.edited = self.clock;
        for step in canvas.steps.drain(canvas.done..) {
            canvas.bytes -= step.cost();
            self.bytes -= step.cost();
        }
        let step = Step::new(before, after);
        canvas.bytes += step.cost();
        self.bytes += step.cost();
        canvas.steps.push_back(step);
        canvas.done = canvas.steps.len();
        // The newest step always stays, so an edit larger than any budget can still be undone.
        while canvas.steps.len() > 1
            && (canvas.steps.len() > CANVAS_STEPS || canvas.bytes > CANVAS_BYTES)
        {
            self.bytes -= canvas.pop_oldest();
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
            self.bytes -= canvas.pop_oldest();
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
            history.record(&key("big"), &doc, &next);
            doc = next;
        }
        let recorded = started.elapsed();
        assert!(history.bytes < 50 * 1024, "{} bytes kept", history.bytes);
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
        history.record(&key("quiet"), "a", "b");
        let big = "x".repeat(512 << 10);
        for n in 0..CANVAS_STEPS + 20 {
            history.record(&key("busy"), &n.to_string(), &big);
        }
        assert_eq!(history.preview(&key("quiet"), "b", false).unwrap(), "a");
        assert!(history.canvases[&key("busy")].bytes <= CANVAS_BYTES);
    }

    #[test]
    fn many_canvases_stay_within_the_total_and_lose_the_least_recent_first() {
        let mut history = Histories::default();
        let big = "y".repeat(10 << 20);
        for n in 0..10 {
            history.record(&key(&n.to_string()), "", &big);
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
        history.record(&key("a"), "one two", "one three");
        let err = history.preview(&key("a"), "one three!", false).unwrap_err();
        assert_eq!(err.to_string(), "Canvas has changed since this edit");
        assert_eq!(history.preview(&key("a"), "one three", false).unwrap(), "one two");
    }

    #[test]
    fn a_new_edit_drops_what_could_be_redone() {
        let mut history = Histories::default();
        history.record(&key("a"), "1", "2");
        history.record(&key("a"), "2", "3");
        history.advance(&key("a"), false);
        history.record(&key("a"), "2", "4");
        assert!(history.preview(&key("a"), "4", true).is_err());
        assert_eq!(history.preview(&key("a"), "4", false).unwrap(), "2");
        history.advance(&key("a"), false);
        assert_eq!(history.preview(&key("a"), "2", false).unwrap(), "1");
    }

    #[test]
    fn an_oversize_edit_can_still_be_undone() {
        let mut history = Histories::default();
        history.record(&key("a"), "", "previous");
        let huge = "z".repeat(TOTAL_BYTES + 1);
        history.record(&key("a"), "previous", &huge);
        assert_eq!(history.canvases[&key("a")].steps.len(), 1);
        assert_eq!(history.preview(&key("a"), &huge, false).unwrap(), "previous");
    }

    #[test]
    fn spans_stop_on_character_boundaries() {
        let step = Step::new("café ☕ au lait", "café 🍵 au lait");
        assert_eq!((step.removed.as_str(), step.inserted.as_str()), ("☕", "🍵"));
        let step = Step::new("aé", "aè");
        assert_eq!(step.apply("aè", false).unwrap(), "aé");
        let step = Step::new("abab", "ab");
        assert_eq!(step.apply("ab", false).unwrap(), "abab");
        assert_eq!(step.apply("abab", true).unwrap(), "ab");
    }

    #[test]
    fn history_follows_a_renamed_canvas_and_an_archived_one_drops_it() {
        let mut history = Histories::default();
        history.record(&key("old"), "a", "b");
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
        history.record(&key("a"), "a0", "a1");
        history.record(&key("b"), "b0", "b1");
        history.relocate_all(vec![(key("a"), key("b")), (key("b"), key("a"))]);
        assert_eq!(history.preview(&key("b"), "a1", false).unwrap(), "a0");
        assert_eq!(history.preview(&key("a"), "b1", false).unwrap(), "b0");
    }
}
