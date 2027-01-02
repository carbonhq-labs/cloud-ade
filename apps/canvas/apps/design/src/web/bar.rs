//! What Carbon's top bar shows and does for the editor, which draws no bar of its own there.

use std::cell::{Cell, RefCell};

use rune::Tx;
use serde_json::json;
use wasm_bindgen::{JsCast, prelude::Closure};

use super::{Change, Handle, status};
use crate::{App, ask, editor_view, menu};
use crate::editor::Editor;

thread_local! {
    static SAID: RefCell<String> = const { RefCell::new(String::new()) };
    /// Whether the layers show, and whether they take the inspector's place.
    static PANELS: Cell<(bool, bool)> = const { Cell::new((false, false)) };
    static CHAT: Cell<f32> = const { Cell::new(0.) };
}

/// How wide Carbon's chat is at the board's lower right, where it stands level with the tools.
pub fn chat() -> f32 { CHAT.get() }

/// Tells Carbon what its bar should show, when that changes.
pub fn say(s: &App, ed: &Editor, layers: bool, single_panel: bool) {
    PANELS.set((layers, single_panel));
    let bar = json!({
        "layers": layers,
        "page": editor_view::page_shown(ed, single_panel && layers),
        "status": status::state(s, ed),
        "menu": menu::entries(&s.prefs.shortcuts, ed),
    }).to_string();
    SAID.with_borrow_mut(|said| if *said != bar {
        design_web::bar(&bar);
        *said = bar;
    });
}

/// Does what a press in Carbon's bar asks for.
pub fn run(id: &str, s: &mut App, tx: &mut Tx) {
    let (layers, single_panel) = PANELS.get();
    match id {
        id if id.starts_with("language:") => {
            if let Some(language) = crate::i18n::Language::parse(&id["language:".len()..]) {
                s.choose_language(language);
            }
        }
        "layers" => editor_view::toggle_layers(s, layers, single_panel),
        "page" => {
            let shown = s.editor().and_then(|e| editor_view::page_shown(e, single_panel && layers));
            if let Some(shown) = shown { editor_view::toggle_page(s, shown); }
        }
        "status" => status::press(s),
        "ask:on" => ask::turn(s, true),
        "ask:off" => ask::turn(s, false),
        "ask:offered" => ask::offer(true),
        "ask:none" => ask::offer(false),
        id => match id.strip_prefix("chat:").and_then(|width| width.parse().ok()) {
            Some(width) => CHAT.set(width),
            None => menu::run(id, s, tx),
        },
    }
}

/// Runs what Carbon's bar sends for as long as the page is open.
pub(super) fn follow(handle: &Handle) {
    // Known before the first frame, or the tools would start in the middle and slide over.
    if let Some(width) = design_web::held("chat").and_then(|width| width.parse().ok()) { CHAT.set(width); }
    ask::offer(design_web::held("asks").is_some());
    let heard = handle.clone();
    let people = Closure::<dyn Fn()>::new(move || {
        let Some(json) = design_web::held("people") else { return };
        // Nothing of it is on the page yet: the next frame's step says whether the board changes.
        heard.change_if(move |s, tx| {
            if let Some(ed) = s.editor_mut() { ed.people.hear(&json); }
            tx.wake_after(std::time::Duration::ZERO);
            false
        });
    });
    let _ = super::window().add_event_listener_with_callback("design-people", people.as_ref().unchecked_ref());
    people.forget();
    let handle = handle.clone();
    let sent = Closure::<dyn Fn()>::new(move || {
        let Some(id) = design_web::held("command") else { return };
        handle.change(move |s, tx| run(&id, s, tx));
    });
    let _ = super::window().add_event_listener_with_callback("design-command", sent.as_ref().unchecked_ref());
    sent.forget();
}
