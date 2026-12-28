//! Ask: Carbon lays its own overlay over the board to mark layers and areas for an agent. The
//! overlay stands outside the page, so the editor tells it what is drawn where.
#![cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]

use std::cell::Cell;

use rune::Icon;
use design_model::Node;

use crate::editor::Editor;

thread_local! {
    /// Carbon has a chat that takes the notes.
    static OFFERED: Cell<bool> = const { Cell::new(false) };
    static ON: Cell<bool> = const { Cell::new(false) };
}

pub fn offered() -> bool { OFFERED.get() }

pub fn offer(offered: bool) { OFFERED.set(offered); }

/// Whether the overlay is over the board, where it takes the pointer and has its own bar.
pub fn on() -> bool { ON.get() }

/// The button beside the comment tool, drawn as Carbon's browser draws it.
pub static ICON: Icon = Icon::svg("design/ask", r#"<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.35" stroke-linecap="round" stroke-linejoin="round"><path fill="currentColor" d="M12.034 12.681a.498.498 0 0 1 .647-.647l9 3.5a.5.5 0 0 1-.033.943l-3.444 1.068a1 1 0 0 0-.66.66l-1.067 3.443a.5.5 0 0 1-.943.033z"/><path d="M5 3a2 2 0 0 0-2 2M19 3a2 2 0 0 1 2 2M5 21a2 2 0 0 1-2-2M9 3h1M9 21h2M14 3h1M3 9v1M21 9v2M3 14v1"/></svg>"#);

/// How much the button adds to the tool bar: itself and the gap before it.
pub const BUTTON: f32 = 38.;

/// One layer as the overlay finds and names it.
#[derive(serde::Serialize, Debug, PartialEq)]
pub struct Layer {
    id: String,
    tag: String,
    name: String,
    /// Left, top, width and height on the page.
    rect: [f32; 4],
    /// The part its clipping frames let through.
    seen: [f32; 4],
}

/// Every layer drawn on the page, in paint order, so the last one holding a point is on top there.
pub fn layers(ed: &Editor) -> Vec<Layer> {
    fn walk(ed: &Editor, i: usize, clip: [f32; 4], out: &mut Vec<Layer>) {
        let b = &ed.layout.boxes[i];
        let node = &ed.styled.nodes[b.styled];
        if i != 0 && !b.anonymous && node.style.opacity <= 0.001 { return; }
        let mut clip = clip;
        if i != 0 && !b.anonymous && let Some(id) = node.node_id() && let Some(rect) = ed.displayed_rect(id) {
            let seen = overlap(rect, clip);
            if node.style.visible && let Some(seen) = seen {
                let tag = match ed.doc.nodes.get(id) {
                    Some(Node::Element(e)) => e.tag.clone(),
                    _ => "text".into(),
                };
                out.push(Layer { id: id.to_owned(), tag, name: ed.doc.layer_name(id), rect, seen });
            }
            let hides = design_css::style::Overflow::Visible;
            if node.style.overflow_x != hides || node.style.overflow_y != hides {
                let Some(seen) = seen else { return };
                clip = seen;
            }
        }
        for &child in design_render::paint::in_paint_order(&ed.layout, &ed.styled, &b.children).iter() {
            walk(ed, child, clip, out);
        }
    }
    let mut out = Vec::new();
    if !ed.layout.boxes.is_empty() {
        walk(ed, 0, [-1e9, -1e9, 2e9, 2e9], &mut out);
    }
    out
}

fn overlap(a: [f32; 4], b: [f32; 4]) -> Option<[f32; 4]> {
    let (x, y) = (a[0].max(b[0]), a[1].max(b[1]));
    let (w, h) = ((a[0] + a[2]).min(b[0] + b[2]) - x, (a[1] + a[3]).min(b[1] + b[3]) - y);
    (w > 0. && h > 0.).then_some([x, y, w, h])
}

#[cfg(target_arch = "wasm32")]
pub use web::{follow, press, turn};

#[cfg(target_arch = "wasm32")]
mod web {
    use std::cell::{Cell, RefCell};

    use super::{ON, layers, offered, on};
    use crate::App;
    use crate::editor::{Editor, Tool};

    type Drawn = (Option<String>, u64, usize);

    thread_local! {
        static CAMERA: Cell<[f32; 3]> = const { Cell::new([f32::NAN; 3]) };
        /// The page and layout the overlay was last told about.
        static DRAWN: RefCell<Option<Drawn>> = const { RefCell::new(None) };
    }

    /// Asks Carbon to lay the overlay over the board, or to take it away.
    pub fn press() -> bool {
        if offered() { design_web::ask(!on()); }
        offered()
    }

    /// Carbon did.
    pub fn turn(s: &mut App, to: bool) {
        ON.set(to);
        CAMERA.set([f32::NAN; 3]);
        DRAWN.set(None);
        if to { s.with_editor(|e, db| e.set_tool(db, Tool::Select)); }
    }

    /// Tells the overlay, before each frame, where the board stands and what is on it.
    pub fn follow(ed: &Editor) {
        if !on() { return; }
        // A tool picked from the keyboard needs the pointer back.
        if ed.tool != Tool::Select { design_web::ask(false); }
        let drawn = (ed.page.clone(), ed.canvas_gen, std::sync::Arc::as_ptr(&ed.layout) as usize);
        if DRAWN.with_borrow(|last| last.as_ref() != Some(&drawn)) {
            let name = ed.doc.pages().into_iter().find(|p| p.id == ed.page).map(|p| p.name).unwrap_or_default();
            design_web::layers(&serde_json::json!({ "page": { "id": ed.page, "name": name }, "layers": layers(ed) }).to_string());
            DRAWN.set(Some(drawn));
        }
        let camera = [ed.pan[0], ed.pan[1], ed.zoom];
        if CAMERA.replace(camera) != camera { design_web::camera(camera); }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_layer_is_marked_where_its_frame_lets_it_show() {
        let mut app = crate::App::init_at(":memory:".into(), true);
        app.create();
        app.with_editor(|e, db| {
            e.drop_text(db, [0., 0.], "<div style=\"position:relative;width:100px;height:80px;overflow:hidden\"><p style=\"position:absolute;left:60px;top:10px;width:90px;height:20px;margin:0\">Hi</p><i style=\"position:absolute;left:300px;top:0;width:10px;height:10px\"></i></div>");
        });
        let ed = app.editor().expect("editor");
        let found = layers(ed);
        let at = found.iter().position(|l| l.tag == "p").expect("the paragraph");
        let (frame, text) = (&found[at - 1], &found[at]);
        assert_eq!(frame.tag, "div", "a frame comes before what it holds");
        assert_eq!(text.rect[2], 90.);
        assert_eq!(text.seen[2], 40., "{text:?}");
        assert_eq!(text.seen[0] + text.seen[2], frame.rect[0] + frame.rect[2]);
        assert!(found.iter().all(|l| l.tag != "i"), "nothing of it shows");
    }
}
