//! What changed between the versions of a draft. An editor that says which one it holds is sent the
//! rest alone, against that version's hash, and anything else gets the whole draft (#179).

use std::{collections::VecDeque, sync::Arc};

use super::history::{text_changes, TextChange};
use crate::canvas_library::revision;

/// Text kept across one draft's steps. A larger step is worked out from the saved canvas when asked for.
const KEPT_BYTES: usize = 4 << 20;
/// Bounds how far behind an editor can be before it is sent the draft another way.
const KEPT_STEPS: usize = 100;

struct Step {
    from: String,
    changes: Vec<TextChange>,
}

impl Step {
    fn cost(&self) -> usize {
        self.from.len() + self.changes.iter().map(|change| change.2.len() + size_of::<TextChange>()).sum::<usize>()
    }
}

/// A draft's newest version by hash, and the way there from the ones before it.
#[derive(Clone)]
pub(super) struct Steps {
    revision: String,
    steps: VecDeque<Arc<Step>>,
}

impl Steps {
    /// A version nothing is known to lead to: the canvas a draft starts from, or a draft found on disk.
    pub(super) fn at(revision: String) -> Self {
        Steps { revision, steps: VecDeque::new() }
    }

    /// Go on to `content`, at `revision`, from `before`, the text of the version these end on.
    /// Reads both texts whole, so call it off the async threads.
    pub(super) fn then(&self, before: &str, content: &str, revision: String) -> Self {
        let mut steps = self.steps.clone();
        steps.push_back(Arc::new(Step { from: self.revision.clone(), changes: text_changes(before, content) }));
        let mut kept: usize = steps.iter().map(|step| step.cost()).sum();
        while kept > KEPT_BYTES || steps.len() > KEPT_STEPS {
            kept -= steps.pop_front().map_or(0, |step| step.cost());
        }
        Steps { revision, steps }
    }

    /// The way from the version at `held`, empty where that is the newest. The last match, since an undo brings a version back.
    fn since(&self, held: &str) -> Option<Vec<&[TextChange]>> {
        if held == self.revision {
            return Some(Vec::new());
        }
        let at = self.steps.iter().rposition(|step| step.from == held)?;
        Some(self.steps.range(at..).map(|step| step.changes.as_slice()).collect())
    }

    /// The reply for an editor holding the draft at `held`, or nothing where it needs the whole one.
    /// `saved` is the canvas under the draft, where the editor holds that too: the changes start there
    /// for a version these steps do not know, as after a restart.
    #[cfg(any(feature = "desktop", feature = "serve"))]
    pub(super) async fn reply(
        &self,
        held: String,
        saved: Option<&str>,
        content: &str,
        gzip: bool,
    ) -> Result<Option<serde_json::Value>, crate::Fail> {
        use serde_json::json;
        let (from, patches) = match (self.since(&held), saved) {
            (Some(steps), _) => (held, json!(steps).to_string()),
            (None, Some(saved)) => {
                let (before, after) = (saved.to_owned(), content.to_owned());
                tokio::task::spawn_blocking(move || (revision(&before), json!([text_changes(&before, &after)]).to_string()))
                    .await
                    .map_err(anyhow::Error::from)?
            }
            (None, None) => return Ok(None),
        };
        if patches.len() >= content.len() {
            return Ok(None);
        }
        Ok(Some(json!({ "from": from, "to": self.revision, "patches": crate::canvas_library::encode_wire(patches, gzip).await? })))
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    /// The draft an editor makes of `held` with the steps of a reply, as `canvasDraft.ts` does.
    #[cfg(any(feature = "desktop", feature = "serve"))]
    pub(in super::super) fn caught_up_by(reply: &serde_json::Value, held: &[&str]) -> String {
        let steps = &reply["steps"];
        let from = held.iter().find(|text| steps["from"] == revision(text).as_str()).expect("a version the editor holds");
        let patches: Vec<Vec<TextChange>> = serde_json::from_str(steps["patches"].as_str().unwrap()).unwrap();
        let text = patches.iter().fold(from.to_string(), |text, changes| apply(&text, changes));
        assert_eq!(steps["to"], revision(&text).as_str());
        text
    }

    fn apply(text: &str, changes: &[TextChange]) -> String {
        let (mut out, mut read) = (String::new(), 0);
        for (at, removed, inserted) in changes {
            out.push_str(&text[read..*at]);
            out.push_str(inserted);
            read = at + removed;
        }
        out + &text[read..]
    }

    /// Follow the steps from the version an editor holds.
    fn caught_up(steps: &Steps, held: &str) -> Option<String> {
        Some(steps.since(&revision(held))?.into_iter().fold(held.to_owned(), |text, changes| apply(&text, changes)))
    }

    /// A canvas as `canvasContent` writes it, each layer named by its id and `say`.
    pub(in super::super) fn canvas(layers: &[(usize, &str)]) -> String {
        let layers: Vec<_> = layers
            .iter()
            .map(|(id, say)| format!("{{\"id\":\"l{id}\",\n\"page\":\"p1\",\"parent\":null,\"name\":\"{say}\",\"kind\":\"Rectangle\",\"text\":\"\",\"x\":{id},\"y\":0,\"style\":{{}},\"effects\":[]\n}}"))
            .collect();
        format!(
            "{{\n  \"version\": 1,\n  \"pages\": [\n{{\"id\":\"p1\",\n\"name\":\"One\",\"background\":\"#fff\"\n}}\n  ],\n  \"elements\": [\n{}\n  ],\n  \"tokens\": []\n}}\n",
            layers.join("\n,")
        )
    }

    #[test]
    fn steps_lead_from_any_version_an_editor_can_hold() {
        // Few names and many edits, so versions come back as an undo brings them.
        let names = ["a", "é", "☕", "🍵🍵"];
        let mut seed = 179_usize;
        let mut random = |n: usize| {
            seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            (seed >> 33) % n
        };
        let mut layers: Vec<_> = (0..60).map(|id| (id, "a")).collect();
        let saved = canvas(&layers);
        let (mut versions, mut steps) = (vec![saved.clone()], Steps::at(revision(&saved)));
        for made in 60..140 {
            for _ in 0..=random(3) {
                match random(5) {
                    0 => layers.insert(random(layers.len() + 1), (made * 10 + random(9), names[random(4)])),
                    1 if layers.len() > 1 => drop(layers.remove(random(layers.len()))),
                    2 => {
                        let moved = layers.remove(random(layers.len()));
                        layers.insert(random(layers.len() + 1), moved);
                    }
                    _ => {
                        let at = random(layers.len());
                        layers[at].1 = names[random(4)];
                    }
                }
            }
            let next = canvas(&layers);
            steps = steps.then(versions.last().unwrap(), &next, revision(&next));
            versions.push(next);
        }
        for held in &versions {
            assert_eq!(caught_up(&steps, held).as_ref(), versions.last());
        }
        assert_eq!(caught_up(&steps, "never sent"), None);
    }

    #[test]
    fn a_long_or_heavy_draft_keeps_only_its_newest_steps() {
        let versions: Vec<_> = (0..KEPT_STEPS + 5).map(|n| canvas(&[(n, "a")])).collect();
        let mut steps = Steps::at(revision(&versions[0]));
        for pair in versions.windows(2) {
            steps = steps.then(&pair[0], &pair[1], revision(&pair[1]));
        }
        assert_eq!(caught_up(&steps, &versions[0]), None);
        assert_eq!(caught_up(&steps, &versions[5]).as_ref(), versions.last());
        let last = versions.last().unwrap();
        let heavy = canvas(&[(0, &"x".repeat(KEPT_BYTES + 1))]);
        let after = steps.then(last, &heavy, revision(&heavy));
        assert!(after.steps.is_empty());
        assert_eq!(after.since(&revision(&heavy)), Some(Vec::new()));
        assert_eq!(after.since(&revision(last)), None);
    }

    #[cfg(any(feature = "desktop", feature = "serve"))]
    #[tokio::test]
    async fn an_editor_is_sent_steps_only_from_a_version_it_holds() -> Result<(), crate::Fail> {
        let saved = canvas(&[(0, "a"), (1, "b"), (2, "c")]);
        let first = canvas(&[(0, "a"), (1, "drafted"), (2, "c")]);
        let second = canvas(&[(0, "é"), (1, "drafted"), (2, "c"), (3, "new")]);
        let steps = Steps::at(revision(&saved)).then(&saved, &first, revision(&first)).then(&first, &second, revision(&second));
        let sent = |held: String, saved| {
            let (steps, second) = (steps.clone(), second.clone());
            async move {
                let reply = steps.reply(held.clone(), saved, &second, false).await?;
                Ok::<_, crate::Fail>(reply.map(|reply| {
                    assert_eq!(reply["from"], saved.map_or(held, revision).as_str());
                    assert_eq!(reply["to"], revision(&second).as_str());
                    serde_json::from_str::<Vec<Vec<TextChange>>>(reply["patches"].as_str().unwrap()).unwrap()
                }))
            }
        };
        let run = |held: &str, patches: Vec<Vec<TextChange>>| patches.iter().fold(held.to_owned(), |text, changes| apply(&text, changes));
        for (held, count) in [(&second, 0), (&first, 1), (&saved, 2)] {
            let patches = sent(revision(held), None).await?.unwrap();
            assert_eq!(patches.len(), count);
            assert_eq!(run(held, patches), second);
        }
        // A canvas that moved to where no step began is still one the editor holds.
        let moved = canvas(&[(0, "a"), (1, "b"), (2, "moved")]);
        for held in [moved.as_str(), "a version from before a restart"] {
            assert_eq!(run(&moved, sent(revision(held), Some(&moved)).await?.unwrap()), second);
        }
        assert_eq!(sent(revision("another draft"), None).await?, None);
        Ok(())
    }

    /// The editor's own test reads this file, so a change to the wire here fails there.
    #[cfg(any(feature = "desktop", feature = "serve"))]
    #[tokio::test]
    async fn the_editor_reads_what_is_sent() -> anyhow::Result<()> {
        const FIXTURE: &str = include_str!("../../src/components/canvases/fixtures/draft-steps.json");
        let saved = canvas(&[(0, "a"), (1, "b"), (2, "c"), (3, "d"), (4, "e")]);
        let drafts = [
            canvas(&[(0, "a"), (1, "café ☕"), (2, "c"), (3, "d"), (4, "e")]),
            canvas(&[(5, "new"), (0, "a"), (1, "cafè 🍵"), (2, "c"), (3, "d"), (4, "🍵")]),
            canvas(&[(5, "new"), (4, "🍵"), (1, "cafè 🍵"), (2, "c"), (3, "d")]),
        ];
        let (mut held, mut steps, mut replies) = (saved.clone(), Steps::at(revision(&saved)), Vec::new());
        for draft in &drafts {
            steps = steps.then(&held, draft, revision(draft));
            let reply = steps.reply(revision(&held), None, draft, false).await.map_err(|_| anyhow::anyhow!("no reply"))?;
            replies.push(reply.unwrap());
            held = draft.clone();
        }
        let written = format!("{:#}\n", serde_json::json!({ "saved": saved, "drafts": drafts, "replies": replies }));
        if FIXTURE != written {
            std::fs::write("../src/components/canvases/fixtures/draft-steps.json", &written)?;
        }
        assert_eq!(FIXTURE, written, "The steps changed. The file is rewritten; run the editor's tests over it.");
        Ok(())
    }
}
