//! A join reads only the layers its three canvases do not all spell alike, with what their place
//! depends on, and copies the rest as text (#242). The rules stay in `draftMerge.ts`: it is given
//! three small canvases instead of three whole ones. Where a side moved or restacked a layer, or
//! changed a page or token, there is no small version, and the whole canvases are joined.

use std::{
    borrow::Cow,
    collections::{HashMap, HashSet, VecDeque},
    sync::Mutex,
};

use serde::Deserialize;

/// Canvases an engine wrote since this server started, by hash. Their layers were checked, and are
/// spelled as the engine would spell them again, so one may be copied without being read. Files on
/// disk are never taken for one: another Carbon can have written them, by other rules.
static WRITTEN: Mutex<VecDeque<String>> = Mutex::new(VecDeque::new());
const KEPT: usize = 64;

pub(super) fn wrote(hash: String) {
    let mut written = WRITTEN.lock().unwrap();
    written.retain(|kept| *kept != hash);
    written.push_back(hash);
    if written.len() > KEPT {
        written.pop_front();
    }
}

pub(super) fn was_written(hash: &str) -> bool {
    WRITTEN.lock().unwrap().iter().any(|kept| kept == hash)
}

/// Around the layers in a file as `canvasContent` writes it.
const LAYERS: &str = "\n  \"elements\": [\n";
const END: &str = "\n  ]";

/// What comes before the layers, each layer, and what comes after.
fn split(text: &str) -> Option<(&str, Vec<&str>, &str)> {
    let from = text.find(LAYERS)? + LAYERS.len();
    let to = from + text[from..].find(END)?;
    Some((&text[..from], text[from..to].split("\n,").collect(), &text[to..]))
}

/// Where a layer is. Reading it also shows that its text is one whole value.
#[derive(Deserialize, PartialEq)]
struct Place<'a> {
    #[serde(borrow)]
    id: Cow<'a, str>,
    #[serde(borrow)]
    page: Cow<'a, str>,
    #[serde(borrow)]
    parent: Option<Cow<'a, str>>,
    #[serde(borrow)]
    kind: Cow<'a, str>,
}

type Row<'a, 'p> = (&'a str, &'p Place<'a>);

/// Three canvases cut down to what a join has to look at.
pub(super) struct Cut<'a> {
    pub(super) parts: [String; 3],
    before: &'a str,
    after: &'a str,
    /// The layers all three spell alike, in order, and whether `parts` has them.
    alike: Vec<(String, &'a str, bool)>,
}

/// `draft` has to be one an engine `wrote`, since the layers left out are never read.
pub(super) fn cut<'a>([base, draft, saved]: [&'a str; 3]) -> Option<Cut<'a>> {
    let (before, drafted, after) = split(draft)?;
    let mut texts = [Vec::new(), drafted, Vec::new()];
    for (at, text) in [(0, base), (2, saved)] {
        let (head, rows, tail) = split(text)?;
        if (head, tail) != (before, after) {
            return None;
        }
        texts[at] = rows;
    }
    let mut places: HashMap<&str, Place> = HashMap::new();
    for text in texts.iter().flatten() {
        if !places.contains_key(text) {
            places.insert(text, serde_json::from_str(text).ok()?);
        }
    }
    let rows = texts.map(|texts| texts.into_iter().map(|text| (text, &places[text])).collect::<Vec<Row>>());
    let by_id = rows.each_ref().map(|rows| rows.iter().map(|row| (&*row.1.id, *row)).collect::<HashMap<_, _>>());
    if rows.iter().zip(&by_id).any(|(rows, by_id)| rows.len() != by_id.len()) {
        return None;
    }
    // The one rule of a whole file that nothing else here covers. What is around the layers is the
    // draft's, and so is the place of each layer that is left out and of every parent it has here.
    let has_parent = |rows: &HashMap<_, _>, row: &Row| row.1.parent.as_ref().is_none_or(|parent| rows.contains_key(&**parent));
    if rows.iter().zip(&by_id).any(|(rows, by_id)| !rows.iter().all(|row| has_parent(by_id, row))) {
        return None;
    }
    // A layer moved, restacked, or added on both sides needs more around it than is looked for here.
    let shared = |of: usize, with: usize| rows[of].iter().map(|row| row.1).filter(|place| by_id[with].contains_key(&*place.id)).collect::<Vec<_>>();
    if shared(0, 1) != shared(1, 0) || shared(0, 2) != shared(2, 0) || shared(1, 2).iter().any(|place| !by_id[0].contains_key(&*place.id)) {
        return None;
    }
    let alike = |(text, place): &Row| by_id.iter().all(|rows| rows.get(&*place.id).is_some_and(|row| row.0 == *text));

    let mut needed: HashSet<&str> = HashSet::new();
    for (rows, by_id) in rows.iter().zip(&by_id) {
        let mut within = HashSet::new();
        let mut need = |place: &Place<'a>| -> Option<()> {
            let mut next = by_id.get(&*place.id);
            while let Some((_, place)) = next {
                needed.insert(&*place.id);
                if !within.insert(&*place.id) {
                    break;
                }
                let Some(parent) = &place.parent else { break };
                next = Some(by_id.get(&**parent)?);
            }
            Some(())
        };
        // A row goes after the one it followed, on the board and among its parent's children. So each
        // that differs brings the nearest before it, in both, that is sure to be in the outcome.
        let mut last: Option<&Place> = None;
        let mut last_in: HashMap<(Option<&str>, &str), &Place> = HashMap::new();
        for row in rows {
            let place = row.1;
            let among = (place.parent.as_deref(), if place.parent.is_none() { &*place.page } else { "" });
            if alike(row) {
                last = Some(place);
                last_in.insert(among, place);
                continue;
            }
            need(place)?;
            for before in [last, last_in.get(&among).copied()].into_iter().flatten() {
                need(before)?;
            }
        }
    }
    if needed.is_empty() {
        return None;
    }
    let parts = rows.each_ref().map(|rows| {
        let kept: Vec<_> = rows.iter().filter(|row| needed.contains(&*row.1.id)).map(|row| row.0).collect();
        [before, &kept.join("\n,"), after].concat()
    });
    let alike = rows[1].iter().filter(|row| alike(row)).map(|(text, place)| (place.id.to_string(), *text, needed.contains(&*place.id))).collect();
    Some(Cut { parts, before, after, alike })
}

impl Cut<'_> {
    /// The whole canvas from the join of `parts`: each layer that was left out goes back before the
    /// next one it stood before. Nothing where the join did more than was foreseen.
    pub(super) fn whole(&self, joined: &str) -> Option<String> {
        let (before, rows, after) = split(joined)?;
        if (before, after) != (self.before, self.after) {
            return None;
        }
        let known: HashSet<&str> = self.alike.iter().map(|(id, ..)| &**id).collect();
        let mut alike = self.alike.iter();
        let mut out = Vec::with_capacity(self.alike.len() + rows.len());
        for text in rows {
            let place: Place = serde_json::from_str(text).ok()?;
            if known.contains(&*place.id) {
                loop {
                    let (id, own, joined) = alike.next()?;
                    if *joined && (*id != place.id || *own != text) {
                        return None;
                    }
                    out.push(*own);
                    if *joined {
                        break;
                    }
                }
            } else {
                out.push(text);
            }
        }
        for (_, own, joined) in alike {
            if *joined {
                return None;
            }
            out.push(own);
        }
        Some([before, &out.join("\n,"), after].concat())
    }
}

/// What a server that is started again has forgotten.
#[cfg(test)]
pub(super) fn forget() {
    WRITTEN.lock().unwrap().clear();
}

#[cfg(test)]
mod tests {
    use super::super::{join, join_changes, run_join};
    use super::*;

    #[derive(Clone)]
    struct Layer {
        id: usize,
        parent: Option<usize>,
        name: usize,
    }

    /// As `canvasContent` writes it. The first of ten layers is a frame.
    fn canvas(layers: &[Layer]) -> String {
        let rows: Vec<_> = layers
            .iter()
            .map(|Layer { id, parent, name }| {
                let parent = parent.map_or("null".into(), |parent| format!("\"l{parent}\""));
                let kind = if id % 10 == 0 { "Frame" } else { "Text" };
                format!("{{\"id\":\"l{id}\",\n\"page\":\"p1\",\"parent\":{parent},\"kind\":\"{kind}\",\"name\":\"é{name}\",\"text\":\"\",\"x\":0,\"y\":0,\"style\":{{}},\"effects\":[]\n}}")
            })
            .collect();
        format!(
            "{{\n  \"version\": 1,\n  \"pages\": [\n{{\"id\":\"p1\",\n\"name\":\"One\",\"background\":\"#fff\"\n}}\n  ],\n  \"elements\": [\n{}\n  ],\n  \"tokens\": []\n}}\n",
            rows.join("\n,")
        )
    }

    fn frames(count: usize) -> Vec<Layer> {
        (0..count).map(|id| Layer { id, parent: (id % 10 != 0).then_some(id / 10 * 10), name: 0 }).collect()
    }

    /// Changes, adds and deletes layers, frames with all they hold.
    fn work_on(layers: &mut Vec<Layer>, made: usize, random: &mut impl FnMut(usize) -> usize) {
        for n in 0..=random(4) {
            let at = random(layers.len());
            match random(5) {
                0 | 1 => layers[at].name = 1 + random(3),
                2 | 3 => {
                    let frame = Some(layers[at].id).filter(|id| id % 10 == 0).or(layers[at].parent);
                    let id = made + 10 * n + random(2);
                    layers.insert(at + 1, Layer { id, parent: frame, name: 0 });
                }
                _ if layers.len() > 20 => {
                    let gone = layers[at].id;
                    layers.retain(|layer| layer.id != gone && layer.parent != Some(gone));
                    let left: HashSet<_> = layers.iter().map(|layer| layer.id).collect();
                    layers.retain(|layer| layer.parent.is_none_or(|parent| left.contains(&parent)));
                }
                _ => {}
            }
        }
    }

    #[tokio::test]
    async fn what_changed_joins_as_the_whole_canvases_do() {
        let mut seed = 242_usize;
        let mut random = |n: usize| {
            seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            (seed >> 33) % n
        };
        let base = frames(40);
        let mut joined = 0;
        let mut refused = 0;
        for round in 0..40 {
            let [mut was, mut draft, mut saved] = [base.clone(), base.clone(), base.clone()];
            work_on(&mut draft, 1000, &mut random);
            work_on(&mut saved, 2000, &mut random);
            // A file that lost a frame and kept what was in it.
            if round % 4 == 0 {
                let file = if round % 8 == 0 { &mut was } else { &mut saved };
                let frame = file.iter().filter_map(|layer| layer.parent).nth(random(20)).unwrap();
                file.retain(|layer| layer.id != frame);
            }
            let docs = [&was, &draft, &saved].map(|layers| canvas(layers));
            let whole = join(docs.clone()).await.ok().map(|joined| joined.text);
            refused += usize::from(whole.is_none());
            // Nothing where a deleted frame took new layers with it, or both sides are alike.
            let Some(changes) = join_changes(&docs) else { continue };
            assert_eq!(Some(changes.text), whole, "{docs:?}");
            joined += 1;
        }
        assert!(joined > 20 && refused > 5, "{joined} joined, {refused} refused");
    }

    #[test]
    fn only_what_changed_is_given_to_the_join() {
        let base = frames(5000);
        let [mut draft, mut saved] = [base.clone(), base.clone()];
        draft[2345].name = 1;
        saved[3456].name = 2;
        let docs = [&base, &draft, &saved].map(|layers| canvas(layers));
        let cut = cut(docs.each_ref().map(String::as_str)).unwrap();
        assert!(cut.parts.iter().all(|part| part.matches("\"id\":\"l").count() < 10));
        let joined = join_changes(&docs).unwrap();
        saved[2345].name = 1;
        assert!(joined.text == canvas(&saved) && joined.written);
    }

    #[test]
    fn a_canvas_is_joined_whole_where_a_part_would_not_do() {
        let base = frames(30);
        let changed = |change: &dyn Fn(&mut Vec<Layer>)| {
            let mut layers = base.clone();
            change(&mut layers);
            canvas(&layers)
        };
        let (was, draft) = (canvas(&base), changed(&|layers| layers[3].name = 1));
        let refused = |saved: String| cut([&was, &draft, &saved]).is_none();
        assert!(!refused(changed(&|layers| layers[4].name = 1)));
        assert!(refused(changed(&|layers| layers.swap(4, 5))), "restacked");
        assert!(refused(changed(&|layers| layers[4].parent = Some(10))), "moved");
        assert!(refused(was.replace("\"tokens\": []", "\"tokens\": [{\"id\":\"t\"}]")), "another token");
        assert!(refused(was.replace("#fff", "#000")), "another page");
        assert!(refused(changed(&|layers| layers.push(layers[4].clone()))), "a layer twice");
        assert!(refused(changed(&|layers| layers[4].name = 1).replace("\"é1\"", "\"é1")), "not JSON");
        assert!(refused(serde_json::from_str::<serde_json::Value>(&was).unwrap().to_string()), "another layout");
        assert!(cut([&was, &was, &was]).is_none(), "nothing to do");
        let both = |name: usize| changed(&|layers| layers.push(Layer { id: 99, parent: None, name }));
        assert!(cut([&was, &both(1), &both(2)]).is_none(), "added on both sides");
    }

    /// The layers left out are never read, so what the strict read asks of a file as a whole has to be
    /// seen here, even where the damage is far from what changed.
    #[test]
    fn a_file_damaged_as_a_whole_is_left_to_the_whole_join() {
        let base = frames(30);
        let mut drafted = base.clone();
        drafted[3].name = 1;
        let [sound, draft] = [&base, &drafted].map(|layers| canvas(layers));
        let layers = |change: &dyn Fn(&mut Vec<Layer>)| {
            let mut layers = base.clone();
            change(&mut layers);
            canvas(&layers)
        };
        let frame = |from: &str, to: &str| {
            let row = sound.split("\n,").find(|row| row.contains("\"id\":\"l10\"")).unwrap();
            sound.replacen(row, &row.replacen(from, to, 1), 1)
        };
        let page = "{\"id\":\"p1\",\n\"name\":\"One\",\"background\":\"#fff\"\n}";
        for (what, damaged) in [
            ("a frame gone from around its layers", layers(&|layers| drop(layers.remove(10)))),
            ("a parent that is no frame", frame("Frame", "Text")),
            ("a frame on another page than its layers", frame("\"page\":\"p1\"", "\"page\":\"p2\"")),
            ("a frame inside itself", layers(&|layers| layers[10].parent = Some(10))),
            ("two frames inside each other", layers(&|layers| (layers[10].parent, layers[20].parent) = (Some(20), Some(10)))),
            ("a layer twice", layers(&|layers| layers.push(layers[14].clone()))),
            ("another version", sound.replace("\"version\": 1", "\"version\": 2")),
            ("no pages", sound.replace(page, "")),
            ("a page twice", sound.replace(page, &format!("{page}\n,{page}"))),
            ("the page under another id", sound.replace("{\"id\":\"p1\"", "{\"id\":\"p3\"")),
            ("a token twice", sound.replace("\"tokens\": []", "\"tokens\": [\n{\"id\":\"t\"}\n,{\"id\":\"t\"}\n  ]")),
            ("a divider that is a page", sound.replace("\"tokens\": []", "\"tokens\": [],\n  \"dividers\": [\n{\"id\":\"p1\",\n\"index\":0\n}\n  ]")),
        ] {
            assert_ne!(damaged, sound, "{what}");
            // With something of its own to join, so the damage alone is what stops it.
            let edited = damaged.replacen("\"é0\"", "\"é2\"", 1);
            for docs in [[&sound, &draft, &edited], [&damaged, &draft, &sound]] {
                assert!(cut(docs.map(|doc| &doc[..])).is_none(), "{what}");
                let whole = run_join(&docs.map(String::clone));
                assert!(!whole.is_ok_and(|joined| joined.data == true), "{what} is no damage");
            }
        }
        assert!(cut([&sound, &draft, &sound.replacen("\"é0\"", "\"é2\"", 1)]).is_some());
    }

    #[test]
    fn a_join_that_did_more_than_foreseen_is_not_put_back_together() {
        let base = frames(30);
        let [mut draft, mut saved] = [base.clone(), base.clone()];
        draft[13].name = 1;
        saved[25].name = 1;
        let docs = [&base, &draft, &saved].map(|layers| canvas(layers));
        let cut = cut(docs.each_ref().map(String::as_str)).unwrap();
        let part = &cut.parts[1];
        assert_eq!(cut.whole(part).as_ref(), Some(&docs[1]));
        for (what, joined) in [
            ("a layer it left alone", part.replacen("\"é0\"", "\"é9\"", 1)),
            ("a page", part.replace("#fff", "#000")),
            ("no layers", part[..part.find(LAYERS).unwrap()].to_owned()),
        ] {
            assert!(cut.whole(&joined).is_none(), "{what}");
        }
        let (_, rows, _) = split(part).unwrap();
        assert!(cut.whole(&part.replacen(&format!("{}\n,", rows[0]), "", 1)).is_none(), "one gone");
    }

    #[test]
    fn the_newest_hashes_are_kept() {
        let hash = |n: usize| format!("kept-{n}");
        (0..=KEPT).for_each(|n| wrote(hash(n)));
        assert!(!was_written(&hash(0)) && WRITTEN.lock().unwrap().len() <= KEPT);
    }
}
