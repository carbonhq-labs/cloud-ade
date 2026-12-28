//! Ruler guides live in page space, outside the document and its revision history.
use rune::{Color, Drag, El, Phase, el};
use design_db::{Db, guides::{CanvasGuide, LIMIT}};
use design_model::PageId;

use crate::{editor::{Editor, Gesture}, theme::{Theme, ty}, widgets::label};

pub(crate) const RULER: f32 = 20.;
pub(crate) const RULER_SIDE: f32 = 34.;

pub(crate) type PageUpdate = (PageId, Vec<CanvasGuide>);

/// Only a deleted page's guides go on the undo stack. Move the *current* guides
/// with the promoted page in either direction, including edits made since deletion.
#[derive(Clone)]
pub(crate) enum PageChange {
    Remove { page: PageId, promoted: PageId },
    Restore { page: PageId, promoted: PageId, saved: Vec<CanvasGuide> },
}

impl PageChange {
    pub fn plan(self, ed: &Editor) -> (Vec<PageUpdate>, Self) {
        let read = |key| ed.canvas_guides.get(key).cloned().unwrap_or_default();
        let mut updates = Vec::new();
        let inverse = match self {
            Self::Remove { page, promoted } => {
                let saved = read(&page);
                let mut replacement = Vec::new();
                if promoted.is_some() {
                    replacement = read(&promoted);
                    updates.push((promoted.clone(), Vec::new()));
                }
                updates.push((page.clone(), replacement));
                Self::Restore { page, promoted, saved }
            }
            Self::Restore { page, promoted, saved } => {
                if promoted.is_some() { updates.push((promoted.clone(), read(&page))); }
                updates.push((page.clone(), saved));
                Self::Remove { page, promoted }
            }
        };
        (updates, inverse)
    }
}

fn axis(vertical: bool) -> usize { usize::from(!vertical) }

fn on_ruler(vertical: bool, pointer: [f32; 2]) -> bool {
    if vertical { pointer[0] < RULER_SIDE } else { pointer[1] < RULER }
}

impl Editor {
    pub(crate) fn load_canvas_guides(&mut self, db: &Db) {
        match db.canvas_guides(&self.design.id) {
            Ok(pages) => {
                self.canvas_guides = pages;
                self.canvas_guides_loaded = true;
            }
            Err(e) => {
                self.canvas_guides_loaded = false;
                self.status = Some(tr!("Could not read ruler guides ({{0}}). Reopen the design to try again.", e));
            }
        }
    }

    pub(crate) fn page_guides(&self) -> &[CanvasGuide] {
        self.canvas_guides.get(&self.page).map(Vec::as_slice).unwrap_or_default()
    }

    pub(crate) fn replace_guides(&mut self, page: PageId, guides: Vec<CanvasGuide>) {
        if guides.is_empty() {
            self.canvas_guides.remove(&page);
        } else {
            self.canvas_guides.insert(page, guides);
        }
    }

    /// The drag comes from the ruler element, not the canvas below it.
    pub(crate) fn ruler_drag(&mut self, db: &Db, vertical: bool, d: &Drag) {
        let pointer = if vertical { [d.x, d.y + RULER] } else { [d.x + RULER_SIDE, d.y] };
        if d.phase == Phase::Down {
            if !self.gesture.is_idle() || !self.rulers || !self.canvas_guides_loaded || self.prototype.is_some() { return; }
            if self.page_guides().len() >= LIMIT {
                self.status = Some(tr!("Each page can have up to {{0}} guides. Drag a guide back to its ruler to remove it.", LIMIT));
                return;
            }
            let preview = CanvasGuide { vertical, at: self.to_page(pointer)[axis(vertical)].round() + 0.0 };
            self.gesture = Gesture::Guide { index: None, preview, pointer };
        } else {
            self.guide_drag(db, d, pointer);
        }
    }

    /// Called only on a press that reached the canvas, never on a resize handle.
    pub(crate) fn grab_guide(&mut self, pointer: [f32; 2]) -> bool {
        if !self.rulers || !self.canvas_guides_loaded || !self.gesture.is_idle() { return false; }
        let distance = |g: &CanvasGuide| {
            let i = axis(g.vertical);
            (pointer[i] - (g.at * self.zoom + self.pan[i])).abs()
        };
        let Some((index, &preview)) = self.page_guides().iter().enumerate()
            .filter(|(_, g)| distance(g) <= 4.)
            .min_by(|(_, a), (_, b)| distance(a).total_cmp(&distance(b))) else { return false };
        self.gesture = Gesture::Guide { index: Some(index), preview, pointer };
        true
    }

    pub(crate) fn guide_drag(&mut self, db: &Db, d: &Drag, pointer: [f32; 2]) {
        let Gesture::Guide { index, mut preview, .. } = self.gesture else { return };
        let i = axis(preview.vertical);
        preview.at = self.to_page(pointer)[i].round() + 0.0;
        if d.phase == Phase::Move {
            self.gesture = Gesture::Guide { index, preview, pointer };
            return;
        }
        self.gesture = Gesture::Idle;
        if d.cancelled() || !self.rulers || !self.canvas_guides_loaded || !preview.at.is_finite() { return; }
        let mut guides = self.page_guides().to_vec();
        let remove = on_ruler(preview.vertical, pointer);
        match index {
            Some(i) if i < guides.len() && remove => { guides.remove(i); }
            Some(i) if i < guides.len() && d.dx.hypot(d.dy) > crate::snapping::SLOP => guides[i] = preview,
            None if !remove => guides.push(preview),
            _ => return,
        }
        if guides == self.page_guides() { return; }
        match db.set_canvas_guides(&self.design.id, self.page.as_deref(), &guides) {
            Ok(()) => self.replace_guides(self.page.clone(), guides),
            Err(e) => self.status = Some(tr!("Could not save ruler guides ({{0}}). Try dragging again.", e)),
        }
    }
}

/// Never give the lines a pointer target: this layer paints above the selection handles.
pub(crate) fn paint(t: &Theme, ed: &Editor, mut layer: El) -> El {
    let [_, _, w, h] = ed.viewport;
    let line = |g: CanvasGuide| {
        let i = axis(g.vertical);
        let at = ed.pan[i] + g.at * ed.zoom - 0.5;
        // This overlay sits over the pink snap stroke. Highlight the caught guide
        // itself so it cannot cover the alignment feedback.
        let caught = match &ed.gesture {
            Gesture::Moving { snap, .. } | Gesture::Resizing { snap, .. } =>
                snap.guides.iter().any(|line| line.vertical == g.vertical && line.at == g.at),
            _ => false,
        };
        let colour = if caught { Color::srgb(crate::snapping::PINK) } else { t.selection };
        let stroke = el().fill(colour).inert().a11y_hidden();
        if g.vertical { stroke.absolute(at, 0.).size(1., h) } else { stroke.absolute(0., at).size(w, 1.) }
    };
    for (i, &guide) in ed.page_guides().iter().enumerate() {
        if matches!(ed.gesture, Gesture::Guide { index: Some(n), .. } if n == i) { continue; }
        let at = guide.at * ed.zoom + ed.pan[axis(guide.vertical)];
        if at >= 0. && at <= if guide.vertical { w } else { h } {
            layer = layer.child(line(guide).key(format!("canvas-guide/{i}")));
        }
    }
    if let Gesture::Guide { preview, pointer, .. } = ed.gesture && !on_ruler(preview.vertical, pointer) {
        let text = preview.at.to_string();
        let width = rune::text::measure(&text, &[], ty::MONO_XS, None).0.ceil() + 12.;
        let x = (pointer[0] + 10.).min(w - width).max(RULER_SIDE);
        let y = (pointer[1] + 10.).min(h - 20.).max(RULER);
        layer = layer.child(line(preview).key("canvas-guide/preview"))
            .child(el().key("canvas-guide/position").inert().a11y_hidden().absolute(x, y)
                .size(width, 20.).center().radius(10.).fill(t.selection)
                .child(label(text, ty::MONO_XS, Color::WHITE)));
    }
    layer
}
