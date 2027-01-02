//! The other people on a canvas a workspace shares. What this person looks at, picks and drags is told
//! to the page around the editor, which passes it on. Their drags and the camera of whoever is followed
//! are played here; the page draws their pointers and outlines over the board.
#![cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]

use std::collections::{HashMap, HashSet};

use rune::Live;
use design_model::{NodeId, PageId};

use crate::editor::{Editor, Gesture};

/// The service refuses more than 4096 characters about one person.
const MOST: usize = 24;
/// How long a dropped layer waits where it was let go for the edit that puts it there.
const HOLD: f64 = 2.;
const GLIDE: f64 = 0.05;
/// Farther than any design goes. What others say comes from their computers, not from this one.
const FAR: f32 = 1e7;

type Spot = (NodeId, f32, f32);
type Box = (NodeId, f32, f32, f32, f32);

/// What one person shows of themselves.
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Shown {
    pub page: Option<String>,
    pub sel: Vec<NodeId>,
    /// The part of the page their board shows: left, top, width and height.
    pub view: Option<[f32; 4]>,
    /// Where each layer they drag stands, so it lands once however the edit and this arrive.
    pub drag: Vec<Spot>,
    /// The boxes of layers they are resizing.
    pub size: Vec<Box>,
    /// Whose view this person keeps to.
    pub follow: Option<String>,
}

#[derive(serde::Deserialize, Debug)]
struct Peer {
    seat: String,
    /// An agent is on no page. It is where the layers it last changed are.
    #[serde(default)]
    agent: bool,
    #[serde(flatten)]
    shown: Shown,
}

#[derive(serde::Deserialize, Default)]
struct Heard {
    /// Each one's own JSON, so what cannot be read of one hides nobody else.
    people: Vec<String>,
    follow: Option<String>,
}

/// A layer somebody else is dragging.
struct Carried {
    live: Live<[f32; 2]>,
    /// Where the document has it.
    from: [f32; 4],
    at: [f32; 2],
    to: [f32; 2],
    dropped: Option<f64>,
}

type Camera = (Option<String>, [f32; 2], f32);

#[derive(Default)]
pub struct People {
    on: bool,
    peers: Vec<Peer>,
    carried: HashMap<NodeId, Carried>,
    follow: Option<String>,
    /// Where following last left the camera. Anywhere else, this person moved it.
    led: Option<(Camera, [f32; 4])>,
    clock: f64,
}

/// What a step changed: the picture, whether it goes on moving, and whether this person stopped following.
#[derive(Default, Debug, PartialEq)]
pub struct Step {
    pub changed: bool,
    pub moving: bool,
    pub left: bool,
}

fn near(values: &[f32]) -> bool { values.iter().all(|v| v.is_finite() && v.abs() < FAR) }

impl People {
    /// Takes who is here and what each of them shows, as JSON.
    pub fn hear(&mut self, json: &str) {
        let Ok(heard) = serde_json::from_str::<Heard>(json) else { return };
        self.on = true;
        self.peers = heard.people.into_iter().filter_map(|peer| serde_json::from_str::<Peer>(&peer).ok()).map(|mut peer| {
            let shown = &mut peer.shown;
            shown.sel.truncate(MOST);
            shown.drag.truncate(MOST);
            shown.size.truncate(MOST);
            shown.drag.retain(|(_, x, y)| near(&[*x, *y]));
            shown.size.retain(|(_, x, y, w, h)| near(&[*x, *y, *w, *h]));
            shown.view = shown.view.filter(|view| near(view) && view[2] >= 1. && view[3] >= 1.);
            peer
        }).collect();
        if self.follow != heard.follow { self.led = None; }
        self.follow = heard.follow;
    }

    /// Who decides what this board shows: the followed person, or whoever that one follows. Nobody where
    /// that comes back around, since two boards fitting each other's view would zoom out for ever.
    fn leader(&self) -> Option<&Peer> {
        let mut seat = self.follow.as_ref()?;
        for _ in 0..self.peers.len() {
            let peer = self.peers.iter().find(|peer| peer.seat == *seat)?;
            match &peer.shown.follow {
                Some(next) => seat = next,
                None => return Some(peer),
            }
        }
        None
    }

    /// Whether anybody is told what happens on this board.
    pub fn on(&self) -> bool { self.on }

    pub fn carried(&self) -> impl Iterator<Item = &NodeId> { self.carried.keys() }

    pub fn offset(&self, id: &str) -> Option<&Live<[f32; 2]>> { self.carried.get(id).map(|c| &c.live) }
}

impl Editor {
    /// Moves what others drag, and the camera along with whoever is followed.
    pub fn step_people(&mut self, clock: f64) -> Step {
        let mut step = Step::default();
        if !self.people.on { return step; }
        let passed = (clock - self.people.clock).clamp(0., 0.25);
        self.people.clock = clock;
        let glide = 1. - (-passed / GLIDE).exp() as f32;
        self.step_drags(clock, glide, &mut step);
        self.step_camera(glide, &mut step);
        step
    }

    fn step_drags(&mut self, clock: f64, glide: f32, step: &mut Step) {
        let own: HashSet<NodeId> = if self.dragging() { self.dragged().into_iter().collect() } else { HashSet::new() };
        let asked: HashMap<&NodeId, [f32; 2]> = self.people.peers.iter().filter(|peer| !peer.agent && peer.shown.page == self.page)
            .flat_map(|peer| &peer.shown.drag).filter(|(id, ..)| !own.contains(id)).map(|(id, x, y)| (id, [*x, *y])).collect();
        if asked.is_empty() && self.people.carried.is_empty() { return; }
        let rects: HashMap<NodeId, [f32; 4]> = asked.keys().copied().chain(self.people.carried.keys())
            .filter_map(|id| Some((id.clone(), self.displayed_rect(id)?))).collect();
        let asked: Vec<(NodeId, [f32; 2])> = asked.into_iter().map(|(id, to)| (id.clone(), to)).collect();

        let carried = &mut self.people.carried;
        let before = carried.len();
        for layer in carried.values_mut() { layer.dropped = layer.dropped.or(Some(clock)); }
        let mut added = false;
        for (id, to) in asked {
            let Some(&from) = rects.get(&id) else { continue };
            let layer = carried.entry(id).or_insert_with(|| {
                added = true;
                Carried { live: Live::new([0.; 2]), from, at: [from[0], from[1]], to, dropped: None }
            });
            (layer.to, layer.dropped) = (to, None);
        }
        carried.retain(|id, layer| {
            let Some(&now) = rects.get(id) else { return false };
            // An edit that lands while they still drag is an earlier drop's.
            if layer.dropped.is_none() { layer.from = now; }
            if own.contains(id) { return false; }
            let over = layer.dropped.is_some_and(|at| now != layer.from || clock - at > HOLD);
            // The edit is often here before the layer got to where it was let go. It glides the rest of the way.
            if over { (layer.to, layer.from, layer.dropped) = ([now[0], now[1]], now, Some(f64::NEG_INFINITY)); }
            for axis in [0, 1] {
                let left = layer.to[axis] - layer.at[axis];
                layer.at[axis] = if left.abs() < 0.05 { layer.to[axis] } else { layer.at[axis] + left * glide };
            }
            if over && layer.at == layer.to { return false; }
            if layer.at != layer.to || layer.dropped.is_some() { step.moving = true; }
            layer.live.set([layer.at[0] - now[0], layer.at[1] - now[1]]);
            true
        });
        // Which layers hang from a live offset is baked into the picture. How far they hang is not.
        step.changed |= added || carried.len() != before;
    }

    fn step_camera(&mut self, glide: f32, step: &mut Step) {
        if self.people.follow.is_none() { return; }
        let here = (self.page.clone(), self.pan, self.zoom);
        // A board that changed size moves its camera by itself.
        let moved = self.people.led.as_ref().is_some_and(|(camera, board)| *board == self.viewport && *camera != here);
        if moved || !self.gesture.is_idle() || self.canvas_text.is_some() {
            self.people.follow = None;
            self.people.led = None;
            step.left = true;
            return;
        }
        if !self.fitted || self.viewport[2] <= 0. || self.viewport[3] <= 0. { return; }
        if let Some(peer) = self.people.leader() {
            let (shown, page) = (peer.shown.clone(), self.page_shown_by(peer));
            self.look_along(&shown, page, glide, step);
        }
        self.people.led = Some(((self.page.clone(), self.pan, self.zoom), self.viewport));
    }

    fn look_along(&mut self, shown: &Shown, page: Option<PageId>, glide: f32, step: &mut Step) {
        let Some(page) = page else { return };
        if page != self.page && page.as_deref().is_none_or(|id| self.doc.is_page_node(id)) {
            self.set_page(page.clone());
            if !self.fitted { self.fit_or_restore(); }
            step.changed = true;
        }
        if page == self.page && let Some((pan, zoom)) = self.camera_on(shown) {
            let arrived = (zoom / self.zoom - 1.).abs() < 0.001 && (0..2).all(|axis| (pan[axis] - self.pan[axis]).abs() < 0.5);
            if !arrived {
                // The middle and the scale glide, since panning by itself swings while the scale changes.
                let [_, _, w, h] = self.viewport;
                let at = self.to_page([w / 2., h / 2.]);
                let to = [(w / 2. - pan[0]) / zoom, (h / 2. - pan[1]) / zoom];
                let off = |ed: &Self| {
                    let [x, y] = ed.to_page([w / 2., h / 2.]);
                    (zoom / ed.zoom).ln().abs() + ((x - to[0]).abs() + (y - to[1]).abs()) * zoom
                };
                let (before, was) = ((self.pan, self.zoom), off(self));
                let next = self.zoom * (zoom / self.zoom).powf(glide);
                let at = [0, 1].map(|axis| at[axis] + (to[axis] - at[axis]) * glide);
                self.set_camera([w / 2. - at[0] * next, h / 2. - at[1] * next], next);
                // Far out the numbers are too coarse for a small step, and it would sway there for ever.
                let closer = off(self) < was;
                if !closer { self.set_camera(before.0, before.1); }
                (step.changed, step.moving) = (step.changed || closer, step.moving || closer);
            }
        }
    }

    /// `None` for an agent whose layers are gone.
    fn page_shown_by(&self, peer: &Peer) -> Option<PageId> {
        if !peer.agent { return Some(peer.shown.page.clone()); }
        peer.shown.sel.iter().find(|id| self.doc.nodes.contains_key(*id)).map(|id| design_render::page_of(&self.doc, id))
    }

    /// The camera that shows what somebody sees, or what an agent, which sees nothing, works on.
    fn camera_on(&self, shown: &Shown) -> Option<([f32; 2], f32)> {
        let [_, _, vw, vh] = self.viewport;
        let (view, most) = match shown.view {
            Some(view) => (view, crate::editor::MAX_ZOOM),
            None => {
                let rects: Vec<_> = shown.sel.iter().filter_map(|id| self.displayed_rect(id)).collect();
                let low = |i: usize| rects.iter().map(|r| r[i]).fold(f32::INFINITY, f32::min);
                let high = |i: usize| rects.iter().map(|r| r[i] + r[i + 2]).fold(f32::NEG_INFINITY, f32::max);
                if rects.is_empty() { return None; }
                ([low(0) - 80., low(1) - 80., high(0) - low(0) + 160., high(1) - low(1) + 160.], self.zoom.max(0.25).min(1.))
            }
        };
        let zoom = (vw / view[2]).min(vh / view[3]).clamp(crate::editor::MIN_ZOOM, most);
        Some(([vw / 2. - (view[0] + view[2] / 2.) * zoom, vh / 2. - (view[1] + view[3] / 2.) * zoom], zoom))
    }

    fn dragging(&self) -> bool { matches!(self.gesture, Gesture::Moving { .. } | Gesture::Reordering { .. }) }

    /// What this person shows others.
    pub fn shown(&self) -> Shown {
        let sel: Vec<_> = self.selected.iter().chain(&self.additional_selection).take(MOST).cloned().collect();
        let [_, _, w, h] = self.viewport;
        let [x, y] = self.to_page([0., 0.]);
        let view = (w > 0. && h > 0. && self.fitted).then(|| [x, y, w / self.zoom, h / self.zoom].map(|v| (v * 10.).round() / 10.));
        let moved = match &self.gesture {
            Gesture::Moving { moved, .. } | Gesture::Reordering { moved, .. } if *moved != [0.; 2] => Some(*moved),
            _ => None,
        };
        let drag = moved.map_or_else(Vec::new, |[x, y]| self.dragged().into_iter().take(MOST)
            .filter_map(|id| self.displayed_rect(&id).map(|rect| (id, rect[0] + x, rect[1] + y))).collect());
        let size = match &self.gesture {
            Gesture::Resizing { id, last: Some(_), .. } => self.displayed_rect(id).map(|[x, y, w, h]| (id.clone(), x, y, w, h)).into_iter().collect(),
            _ => Vec::new(),
        };
        Shown { page: self.page.clone(), sel, view, drag, size, follow: self.people.follow.clone() }
    }

    /// The boxes to outline for each of the others on this page, in page points.
    pub fn outlines(&self) -> Vec<(&str, Vec<[f32; 4]>)> {
        self.people.peers.iter().filter(|peer| self.page_shown_by(peer).as_ref() == Some(&self.page)).map(|peer| {
            // One box around what an agent wrote says it better than one for every layer in it.
            let inside = |id: &str| peer.agent && self.holders(id).any(|holder| peer.shown.sel.iter().any(|other| other == holder));
            let rects = peer.shown.sel.iter().filter(|id| !inside(id)).filter_map(|id| {
                let sized = peer.shown.size.iter().find(|(layer, ..)| layer == id).map(|&(_, x, y, w, h)| [x, y, w, h]);
                sized.or_else(|| self.drawn_rect(id))
            }).collect();
            (peer.seat.as_str(), rects)
        }).collect()
    }

    fn holders<'a>(&'a self, id: &str) -> impl Iterator<Item = &'a str> {
        let parent = |id: &str| self.doc.nodes.get(id).and_then(|node| node.parent_id());
        std::iter::successors(parent(id), move |id| parent(id))
    }

    /// Where a layer is drawn right now, with whatever it or a layer around it is being dragged by.
    fn drawn_rect(&self, id: &str) -> Option<[f32; 4]> {
        let mut rect = self.displayed_rect(id)?;
        let own = match &self.gesture {
            Gesture::Moving { moved, .. } | Gesture::Reordering { moved, .. } => Some((self.dragged(), *moved)),
            _ => None,
        };
        for id in std::iter::once(id).chain(self.holders(id)) {
            let by = match (&own, self.people.carried.get(id)) {
                (Some((layers, by)), _) if layers.iter().any(|layer| layer == id) => *by,
                (_, Some(layer)) => [layer.at[0] - layer.from[0], layer.at[1] - layer.from[1]],
                _ => [0.; 2],
            };
            rect[0] += by[0];
            rect[1] += by[1];
        }
        Some(rect)
    }
}

#[cfg(target_arch = "wasm32")]
pub use web::{follow, step};

#[cfg(target_arch = "wasm32")]
mod web {
    use std::cell::{Cell, RefCell};
    use std::time::Duration;

    use rune::Tx;

    use crate::editor::Editor;

    thread_local! {
        static SHOWN: RefCell<String> = const { RefCell::new(String::new()) };
        static OUTLINES: RefCell<String> = const { RefCell::new(String::new()) };
        static CAMERA: Cell<[f32; 3]> = const { Cell::new([f32::NAN; 3]) };
    }

    /// Before each frame. True when the board has to be drawn again.
    pub fn step(ed: &mut Editor, clock: f64, tx: &mut Tx) -> bool {
        let step = ed.step_people(clock);
        if step.left { design_web::follow(false); }
        if step.moving { tx.wake_after(Duration::from_millis(8)); }
        step.changed
    }

    /// Tells the page, before each frame, what this person shows and where the others' outlines stand.
    pub fn follow(ed: &Editor) {
        if !ed.people.on() { return; }
        say(&SHOWN, serde_json::json!(ed.shown()).to_string(), design_web::here);
        say(&OUTLINES, serde_json::json!(ed.outlines()).to_string(), design_web::outlines);
        let camera = [ed.pan[0], ed.pan[1], ed.zoom];
        if CAMERA.replace(camera) != camera { design_web::placed(camera); }
    }

    fn say(said: &'static std::thread::LocalKey<RefCell<String>>, next: String, tell: fn(&str)) {
        said.with_borrow_mut(|said| if *said != next {
            tell(&next);
            *said = next;
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn board() -> (crate::App, Vec<String>) {
        let mut app = crate::App::init_at(":memory:".into(), true);
        app.create();
        app.with_editor(|e, db| {
            e.drop_text(db, [0., 0.], "<div style=\"position:absolute;left:10px;top:20px;width:100px;height:80px\"><p style=\"margin:0\">Hi</p></div>");
            e.viewport = [0., 0., 800., 600.];
            e.set_camera([0., 0.], 1.);
            e.fitted = true;
        });
        let ed = app.editor().expect("editor");
        let ids = crate::ask::layers(ed).iter().map(|layer| serde_json::json!(layer)["id"].as_str().unwrap().to_owned()).collect();
        (app, ids)
    }

    fn tell(ed: &mut Editor, state: serde_json::Value, follow: bool) {
        let mut peer = state;
        peer["seat"] = json!("bo");
        peer["page"] = json!(ed.page);
        let broken = r#"{ "seat": "di", "page": "\ud800" }"#;
        ed.people.hear(&json!({ "people": [broken, r#"{ "seat": 4 }"#, peer.to_string()], "follow": follow.then_some("bo") }).to_string());
    }

    #[test]
    fn a_layer_somebody_drags_moves_here_and_lands_once() {
        let (mut app, ids) = board();
        app.with_editor(|ed, db| {
            let id = ids[0].clone();
            let [x, y, w, h] = ed.displayed_rect(&id).unwrap();
            tell(ed, json!({ "sel": [id], "drag": [[id, x + 50., y]] }), false);
            assert!(ed.step_people(1.).changed, "the picture holds the layer apart");
            for frame in 1..60 { ed.step_people(1. + frame as f64 / 60.); }
            assert_eq!(ed.people.offset(&id).unwrap().get(), [50., 0.]);
            assert_eq!(ed.outlines()[0].1, [[x + 50., y, w, h]]);

            // Let go, with the edit still on its way: it stays put.
            tell(ed, json!({ "sel": [id] }), false);
            ed.step_people(2.1);
            assert_eq!(ed.people.offset(&id).unwrap().get(), [50., 0.]);
            ed.commit_move(db, &[(id.clone(), x, y)], [50., 0.]);
            let landed = ed.displayed_rect(&id).unwrap();
            assert_ne!(landed[0], x);
            assert!(ed.step_people(2.2).changed);
            assert!(ed.people.offset(&id).is_none());
            assert_eq!(ed.outlines()[0].1, [landed]);
        });
    }

    #[test]
    fn a_layer_dragged_again_before_its_first_drop_arrives_stays_with_them() {
        let (mut app, ids) = board();
        app.with_editor(|ed, db| {
            let id = ids[0].clone();
            let [x, y, w, h] = ed.displayed_rect(&id).unwrap();
            tell(ed, json!({ "sel": [id], "drag": [[id, x + 50., y]] }), false);
            for frame in 0..60 { ed.step_people(1. + frame as f64 / 60.); }
            tell(ed, json!({ "sel": [id] }), false);
            ed.step_people(2.1);
            tell(ed, json!({ "sel": [id], "drag": [[id, x + 80., y]] }), false);
            ed.step_people(2.15);
            ed.commit_move(db, &[(id.clone(), x, y)], [50., 0.]);
            for frame in 0..60 { ed.step_people(2.2 + frame as f64 / 60.); }
            assert_eq!(ed.outlines()[0].1, [[x + 80., y, w, h]]);

            tell(ed, json!({ "sel": [id] }), false);
            ed.step_people(3.3);
            assert_eq!(ed.outlines()[0].1, [[x + 80., y, w, h]], "it waits for the second edit");

            // Dragged on, let go and landed before it got there: it never jumps.
            tell(ed, json!({ "sel": [id], "drag": [[id, x + 180., y]] }), false);
            ed.step_people(3.32);
            tell(ed, json!({ "sel": [id] }), false);
            let was = ed.outlines()[0].1[0][0];
            ed.commit_move(db, &[(id.clone(), x + 50., y)], [130., 0.]);
            ed.step_people(3.34);
            let now = ed.outlines()[0].1[0][0];
            assert!(now > was && now < x + 180., "{was} {now}");
            for frame in 0..60 { ed.step_people(3.36 + frame as f64 / 60.); }
            assert!(ed.people.offset(&id).is_none());
            assert_eq!(ed.outlines()[0].1[0][0], x + 180.);
        });
    }

    #[test]
    fn two_people_who_follow_each_other_stand_still() {
        let (mut app, _) = board();
        app.with_editor(|ed, _| {
            let view = json!([1000., 500., 400., 300.]);
            tell(ed, json!({ "view": view, "follow": "me" }), true);
            assert_eq!(ed.step_people(1.), Step::default());
            assert_eq!((ed.pan, ed.zoom), ([0., 0.], 1.));
            assert_eq!(ed.shown().follow.as_deref(), Some("bo"));
            tell(ed, json!({ "view": view }), true);
            assert!(ed.step_people(1.1).moving, "they stopped following, so they lead");
            tell(ed, json!({ "view": view, "follow": "me" }), true);
            ed.set_camera([5., 5.], 1.);
            assert!(ed.step_people(1.2).left, "moving away still ends it");
        });
    }

    #[test]
    fn following_who_follows_shows_what_the_first_one_sees() {
        let (mut app, _) = board();
        app.with_editor(|ed, _| {
            let bo = json!({ "seat": "bo", "page": ed.page, "view": [0., 0., 9000., 9000.], "follow": "cy" });
            let cy = json!({ "seat": "cy", "page": ed.page, "view": [1000., 500., 400., 300.] });
            ed.people.hear(&json!({ "people": [bo.to_string(), cy.to_string()], "follow": "bo" }).to_string());
            for frame in 0..200 { ed.step_people(1. + frame as f64 / 60.); }
            assert!((ed.zoom - 2.).abs() < 0.01, "{}", ed.zoom);
        });
    }

    #[test]
    fn following_somebody_very_far_out_comes_to_rest() {
        let (mut app, _) = board();
        app.with_editor(|ed, _| {
            tell(ed, json!({ "view": [9_000_000.3, 9_000_000.7, 50., 37.5] }), true);
            for frame in 0..600 { ed.step_people(1. + frame as f64 / 60.); }
            assert_eq!(ed.step_people(1. + 600. / 60.), Step::default());
            let [x, y] = ed.to_page([400., 300.]);
            assert!((x - 9_000_025.).abs() < 20. && (y - 9_000_019.).abs() < 20., "{x} {y}");
        });
    }

    #[test]
    fn a_drop_that_changes_nothing_goes_back() {
        let (mut app, ids) = board();
        app.with_editor(|ed, _| {
            tell(ed, json!({ "drag": [[ids[0], 400., 0.]] }), false);
            ed.step_people(1.);
            tell(ed, json!({}), false);
            assert!(ed.step_people(1.1).moving, "it asks to be looked at again");
            assert!(ed.people.offset(&ids[0]).is_some());
            for frame in 0..60 { ed.step_people(1.1 + HOLD + 0.1 + frame as f64 / 60.); }
            assert!(ed.people.offset(&ids[0]).is_none());
        });
    }

    #[test]
    fn following_shows_what_they_see_until_this_person_moves() {
        let (mut app, _) = board();
        app.with_editor(|ed, _| {
            tell(ed, json!({ "view": [1000., 500., 400., 300.] }), true);
            for frame in 0..200 { assert!(!ed.step_people(1. + frame as f64 / 60.).left); }
            assert!((ed.zoom - 2.).abs() < 0.01, "{}", ed.zoom);
            let [x, y] = ed.to_page([0., 0.]);
            assert!((x - 1000.).abs() < 1. && (y - 500.).abs() < 1., "{x} {y}");
            ed.set_camera([0., 0.], 1.);
            assert!(ed.step_people(9.).left);
            assert_eq!(ed.step_people(9.1), Step::default());
        });
    }

    #[test]
    fn an_agent_is_followed_by_the_layers_it_changes() {
        let (mut app, ids) = board();
        app.with_editor(|ed, _| {
            let agent = json!({ "seat": "agent", "agent": true, "sel": ["gone", ids[0]] });
            ed.people.hear(&json!({ "people": [agent.to_string()], "follow": "agent" }).to_string());
            for frame in 0..200 { ed.step_people(1. + frame as f64 / 60.); }
            let rect = ed.displayed_rect(&ids[0]).unwrap();
            assert_eq!(ed.outlines(), [("agent", vec![rect])]);
            let middle = ed.to_page([400., 300.]);
            assert!((middle[0] - rect[0] - rect[2] / 2.).abs() < 1., "{middle:?}");
            assert_eq!(ed.zoom, 1.);
        });
    }

    #[test]
    fn nonsense_from_elsewhere_changes_nothing() {
        let (mut app, ids) = board();
        app.with_editor(|ed, _| {
            tell(ed, json!({ "sel": ["nobody"], "view": [0., 0., 0., 1e300], "drag": [[ids[0], 1e300, 0.], ["nobody", 1., 1.]] }), true);
            assert_eq!(ed.step_people(1.), Step::default());
            assert_eq!(ed.outlines(), [("bo", vec![])]);
        });
    }
}
