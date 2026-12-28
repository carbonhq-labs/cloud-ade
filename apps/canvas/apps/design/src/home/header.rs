//! Home's actions, its options menu and the empty library.

use rune::{El, Tx, col, row};

use super::Home;
use crate::App;
use crate::icons::{icon, imports};
use crate::menu::{Anchor, Item, Menu};
use crate::shortcuts::Command;
use crate::theme::{Theme, ty};
use crate::widgets::{accent_shell, chip_shell, icon_button, label};

/// `compact` leaves only the plus.
pub(super) fn new_design(t: &Theme, s: &App, compact: bool) -> El {
    let button = row().key("home/new").h(30.0).px(if compact { 8.0 } else { 12.0 }).gap(6.0).radius(10.0).continuous_corners().items_center();
    accent_shell(t, button).label(tr!("New design"))
        .help(s.prefs.shortcuts.hint(Command::New, tr!("New design")))
        .child(icon("plus", 14.0, t.accent_fg))
        .children((!compact).then(|| label(tr!("New design"), ty::MEDIUM, t.accent_fg)))
        .on_press(|s: &mut App, tx: &mut Tx| {
            s.create();
            crate::tabs::reveal_active(s, tx);
        })
}

pub(super) fn import(t: &Theme, s: &App, narrow: bool) -> El {
    let open = s.menu.as_ref().is_some_and(|m| matches!(&m.anchor, Anchor::BelowEnd(key) if key == "home/import"));
    let button = row().key("home/import").h(30.).px(if narrow { 8. } else { 11. }).gap(6.)
        .radius(10.).continuous_corners().items_center();
    let button = chip_shell(t, button, 10.).label(tr!("Import"))
        .has_popup(rune::HasPopup::Menu).expanded(open).press_on_return();
    let button = if narrow {
        button.help(tr!("Import")).child(icon("file-import", 14., t.ink))
    } else {
        button.child(label(tr!("Import"), ty::MEDIUM, t.ink))
            .child(icon("chevron-down", 11., if open { t.ink } else { t.muted_fg }))
    };
    button.on_press(|s: &mut App, tx: &mut Tx| {
        let menu = Menu::new(Anchor::BelowEnd("home/import".into()), |s, id, tx| match id {
            "figma" if crate::LINKED => s.choose_figma_files(tx),
            "figma" => s.show_figma_link_dialog(tx),
            "paper" => s.show_paper_link_dialog(tx),
            "sketch" => s.choose_sketch_files(tx),
            "penpot" => s.choose_penpot_files(tx),
            _ => {}
        });
        let menu = if crate::LINKED {
            menu.item(Item::new("figma", "Figma").logo(&imports::FIGMA).detail(".fig"))
        } else {
            menu.item(Item::new("figma", "Figma").logo(&imports::FIGMA).detail(tr!("Link or .fig")))
                .item(Item::new("paper", "Paper").logo(&imports::PAPER).detail(tr!("Link")))
        };
        s.open_menu(menu
            .item(Item::new("sketch", "Sketch").logo(&imports::SKETCH).detail(".sketch"))
            .item(Item::new("penpot", "Penpot").logo(&imports::PENPOT).detail(".penpot")));
        tx.focus("menu/item/0/figma", tx.by_keys());
    })
}

pub(super) fn options(t: &Theme, h: &Home) -> El {
    let (by_name, list) = (h.by_name, h.list_view);
    icon_button(t, "home/options", "more", tr!("Sort and layout")).on_press(move |s: &mut App| {
        let menu = Menu::new("home/options", |s, id, tx| {
            #[cfg(target_arch = "wasm32")]
            if id == "recover" { return crate::web::recover(s, None); }
            #[cfg(target_arch = "wasm32")]
            if id == "log-out" { return crate::web::ask_log_out(s); }
            s.with_home(|h, _| {
                match id {
                    "recent" | "name" => h.by_name = id == "name",
                    _ => h.list_view = id == "list",
                }
                h.hovered = None;
                h.viewport_changed();
                tx.scroll_to_instant("home/scroll", 0.0, 0.0);
            });
        })
            .item(Item::new("recent", tr!("Last edited")).checked(!by_name))
            .item(Item::new("name", tr!("Name")).checked(by_name))
            .separator()
            .item(Item::new("grid", tr!("Grid")).checked(!list))
            .item(Item::new("list", tr!("List")).checked(list));
        #[cfg(target_arch = "wasm32")]
        let menu = {
            let mut menu = menu.separator();
            if s.page.as_ref().is_some_and(crate::web::Page::hosted) {
                menu = menu.item(Item::new("recover", tr!("Recover edits")));
            }
            menu.item(Item::new("log-out", tr!("Log out…")).icon(&crate::icons::solid::LINK))
        };
        s.open_menu(menu);
    })
}

pub(super) fn empty(t: &Theme, h: &Home, compact: bool) -> El {
    let title = match h.projects.iter().find(|p| p.current) {
        Some(project) => tr!("No designs in {{0}} yet", project.name()),
        None => tr!("No designs yet").into(),
    };
    col().w_full().items_center()
        .child(crate::onboarding::library_art(t, if compact { 0.36 } else { 0.60 }))
        .child(label(title, ty::TITLE, t.ink).role("heading").mt(if compact { 8.0 } else { 18.0 }).truncate_fade())
        .children((h.projects.is_empty() && !crate::LINKED).then(|| crate::projects::open_button(t).mt(16.0)))
}
