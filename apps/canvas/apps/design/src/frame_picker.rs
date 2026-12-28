//! The frame tool and its searchable catalogue share the model's named sizes.

use rune::{Color, El, Icon, Key, KeyEvent, ScrollSpec, TextEdit, Tx, col, el, row, text_input};
use design_model::frames::{FRAME_PRESET_GROUPS, FramePreset, FramePresetGroup, IPHONE_18_PRO, find_preset};

use crate::App;
use crate::i18n::text;
use crate::icons::{FRAME_TOOL, icon, solid};
use crate::menu::{Anchor, Item, Menu};
use crate::theme::{Theme, mo, ty};
use crate::widgets::{Felt, icon_button, label, modal};

const TOOL: &str = "tool/frame";
const SEARCH: &str = "frames/search";
const LIST: &str = "frames/list";
const QUICK: &[&str] = &["Desktop", IPHONE_18_PRO.name, "iPad Pro 11″", "Slide 16:9", "A4", "Instagram story"];

fn dimensions(p: FramePreset) -> String {
    format!("{} × {}", p.width, p.height)
}

pub fn menu_open(s: &App) -> bool {
    matches!(s.menu.as_ref().map(|m| &m.anchor), Some(Anchor::Above(key)) if key == TOOL)
}

impl App {
    pub fn open_frame_menu(&mut self) {
        let mut menu = Menu::new(Anchor::Above(TOOL.into()), |s, id, tx| {
            if id == "more" {
                if let Some(ed) = s.editor_mut() {
                    ed.frame_picker = Some(Picker { query: TextEdit::new(""), group: None, at: None });
                    tx.focus(SEARCH, false);
                }
            } else if let Some(preset) = find_preset(id) {
                insert(s, preset);
            }
        });
        for &name in QUICK {
            if let Some((group, &preset)) = FRAME_PRESET_GROUPS.iter().find_map(|g| {
                g.presets.iter().find(|p| p.name == name).map(|p| (g, p))
            }) {
                menu = menu.item(Item::new(name, text(name)).icon(symbol(group.id)).detail(dimensions(preset)));
            }
        }
        menu = menu.separator().item(Item::new("more", tr!("View more")).icon(&solid::MAGNIFIER));
        menu.footer = Some(|t, s| device_switch(t, s.prefs.device_frames, true));
        self.open_menu(menu.separator());
    }
}

fn dismiss(s: &mut App) {
    if let Some(ed) = s.editor_mut() { ed.frame_picker = None; }
}

fn insert(s: &mut App, preset: FramePreset) {
    dismiss(s);
    let device_frames = s.prefs.device_frames;
    s.with_editor(|ed, db| ed.add_preset_frame(db, preset, device_frames));
}

fn device_switch(t: &Theme, on: bool, quick: bool) -> El {
    let name = tr!("Show device frames");
    let change = move |s: &mut App, on, tx: &mut Tx| {
        s.set_prefs(|p| p.device_frames = on);
        if !quick { tx.focus(SEARCH, false); }
    };
    row().w_full().h(if quick { 36. } else { 48. }).px(if quick { 10. } else { 20. }).gap(12.).items_center()
        .child(row().grow(1.).min_w(0.).h_full().items_center()
            .child(label(name, ty::MEDIUM, t.ink).truncate().help_when_truncated(name))
            .on_press(move |s: &mut App, tx: &mut Tx| change(s, !on, tx)))
        .child(crate::widgets::switch(t, "frames/devices", name, on, change))
}

pub struct Picker {
    query: TextEdit,
    group: Option<&'static str>,
    at: Option<usize>,
}

impl Picker {
    fn hits(&self) -> Vec<(&'static FramePresetGroup, FramePreset)> {
        let q = self.query.text.trim().to_lowercase().replace('×', "x").replace('″', "\"");
        // A pasted size is an ordered pair. "1920 × 1080" must not also
        // suggest portrait frames, and the X in "X post" is part of the name.
        let dimensions = q.split_once('x').and_then(|(w, h)| {
            Some((w.trim().parse::<f64>().ok()?, h.trim().parse::<f64>().ok()?))
        });
        let mut hits = Vec::new();
        for group in FRAME_PRESET_GROUPS {
            if self.group.is_some_and(|id| id != group.id) { continue; }
            for &p in group.presets {
                if let Some(size) = dimensions {
                    if size != (p.width, p.height) { continue; }
                } else if !q.is_empty() {
                    let names = format!("{} {} {} {} {} {}", group.label, text(group.label), p.name, text(p.name), p.width, p.height)
                        .to_lowercase().replace('″', "\"");
                    if !q.split_whitespace().all(|word| names.contains(word)) { continue; }
                }
                hits.push((group, p));
            }
        }
        hits
    }

    fn reset(&mut self, group: Option<&'static str>, tx: &mut Tx) {
        self.group = group;
        self.at = (!self.query.text.trim().is_empty()).then_some(0);
        tx.scroll_to_instant(LIST, 0., 0.);
    }
}

fn input_key(s: &mut App, ev: &KeyEvent, tx: &mut Tx) -> bool {
    if !matches!(ev.key, Key::Up | Key::Down | Key::Enter) { return false; }
    let Some(p) = s.editor_mut().and_then(|ed| ed.frame_picker.as_mut()) else { return false };
    let hits = p.hits();
    let n = hits.len();
    if n == 0 { return true; }
    if ev.key == Key::Enter {
        if let Some(&(_, preset)) = p.at.and_then(|i| hits.get(i)) {
            insert(s, preset);
        }
    } else {
        let at = if ev.key == Key::Down { p.at.map_or(0, |i| (i + 1) % n) } else { (p.at.unwrap_or(0) + n - 1) % n };
        p.at = Some(at);
        tx.scroll_into_view_in(LIST, hit_key(hits[at].1));
        crate::widgets::tick(tx);
    }
    true
}

fn hit_key(p: FramePreset) -> String {
    format!("frames/preset/{}", p.name)
}

fn search(t: &Theme, picker: &Picker, active: Option<FramePreset>) -> El {
    let hint = tr!("Search frames by name or size");
    let input = text_input(&picker.query, rune::TextStyle { size: 15., weight: 400., ..ty::MEDIUM })
        .key(SEARCH).w_full().color(t.ink).label(hint).placeholder(hint, t.muted_fg).controls(LIST)
        .active_descendant(active.map(hit_key).unwrap_or_default())
        .on_edit(|s: &mut App| s.editor_edit(|ed| ed.frame_picker.as_mut().map(|p| &mut p.query)))
        .on_input_change(|s: &mut App, tx| {
            if let Some(p) = s.editor_mut().and_then(|ed| ed.frame_picker.as_mut()) {
                // Starting a search reaches every category, even after browsing just one.
                p.reset(None, tx);
            }
        })
        .on_input_key(input_key);
    row().w_full().h(54.).pl(18.).pr(12.).gap(10.).items_center()
        .child(icon("search", 17., t.muted_fg))
        .child(el().grow(1.).min_w(0.).child(input))
        .children((!picker.query.text.is_empty()).then(|| {
            row().key("frames/clear").h(26.).px(8.).radius(7.).items_center().hover(t.hover)
                .felt().focusable(true).label(tr!("Clear search")).child(label(tr!("Clear"), ty::SM, t.muted_fg))
                .on_press(|s: &mut App, tx: &mut Tx| {
                    if let Some(p) = s.editor_mut().and_then(|ed| ed.frame_picker.as_mut()) {
                        p.query = TextEdit::new("");
                        p.reset(None, tx);
                        tx.focus(SEARCH, false);
                    }
                })
        }))
        .child(icon_button(t, "frames/close", "close", tr!("Close  Esc")).label(tr!("Close")).on_press(dismiss))
}

fn categories(t: &Theme, picker: &Picker, compact: bool) -> El {
    let tab = |id: Option<&'static str>, name: &'static str, glyph: &'static Icon| {
        let on = picker.group == id;
        let button = row().key(format!("frames/group/{}", id.unwrap_or("all"))).role("tab").label(name)
            .a11y_selected(on).focus_selected(on).focusable(true).felt().items_center()
            .w_full().h(34.).px(10.).gap(10.).radius(9.).continuous_corners().motion(mo::HOVER)
            .fill(if on { t.ink.alpha(if t.dark { 0.1 } else { 0.075 }) } else { Color::TRANSPARENT })
            .hover(if on { t.ink.alpha(0.1) } else { t.hover })
            .child(rune::icon(glyph, 16.).color(if on { t.ink } else { t.muted_fg }))
            .on_press(move |s: &mut App, tx: &mut Tx| {
                if let Some(p) = s.editor_mut().and_then(|ed| ed.frame_picker.as_mut()) {
                    p.reset(id, tx);
                    tx.focus(SEARCH, false);
                }
            });
        if compact {
            button.help(name)
        } else {
            button.child(label(name, ty::MEDIUM, if on { t.ink } else { t.ink.alpha(0.82) }).min_w(0.).truncate().help_when_truncated(name))
        }
    };
    let tabs = col().w_full().padding(10.).gap(2.).role("tablist").label(tr!("Frame")).focus_group()
        .child(tab(None, tr!("All frames"), &FRAME_TOOL))
        .child(crate::widgets::inset_rule(t))
        .children(FRAME_PRESET_GROUPS.iter().map(|g| tab(Some(g.id), text(g.label), symbol(g.id))));
    col().key("frames/groups").w(if compact { 56. } else { 188. }).h_full().scroll(ScrollSpec::default()).child(tabs)
}

fn preset_row(t: &Theme, preset: FramePreset, n: usize, active: bool, narrow: bool, glyph: Option<&'static Icon>) -> El {
    let name = text(preset.name);
    let size = dimensions(preset);
    // A small silhouette makes orientations and foldable displays easy to scan.
    let scale = 17. / preset.width.max(preset.height);
    let (w, h) = ((preset.width * scale).round() as f32, (preset.height * scale).round() as f32);
    let swatch = el().size(w, h).radius(2.).continuous_corners()
        .fill(t.ink.alpha(0.06)).border(1., t.ink.alpha(0.45));
    let swatch = match glyph {
        Some(icon) => rune::icon(icon, 16.).color(t.muted_fg),
        None => swatch,
    };
    let button = row().key(hit_key(preset)).role("option").label(format!("{name}, {size}")).a11y_selected(active)
        .focusable(true).focus_selected(active).felt().w_full().h(if narrow { 46. } else { 34. }).px(12.).gap(10.).items_center().radius(8.).continuous_corners()
        .fill(if active { t.ink.alpha(if t.dark { 0.09 } else { 0.055 }) } else { Color::TRANSPARENT })
        .press(t.ink.alpha(0.14))
        // This also covers tabbing into the group, before the first arrow key.
        .on_focus_change(move |s: &mut App, focused, tx: &mut Tx| {
            if focused && let Some(p) = s.editor_mut().and_then(|ed| ed.frame_picker.as_mut()) {
                p.at = Some(n);
                tx.scroll_into_view_in(LIST, hit_key(preset));
            }
        })
        .on_pointer_move_local(move |s: &mut App, _: rune::PointerEvent, tx: &mut Tx| {
            if let Some(p) = s.editor_mut().and_then(|ed| ed.frame_picker.as_mut()) && p.at != Some(n) {
                p.at = Some(n);
                if tx.focused().is_some_and(|key| key.starts_with("frames/preset/")) {
                    tx.focus(SEARCH, false);
                }
            } else {
                tx.live_only();
            }
        })
        .on_press(move |s: &mut App| insert(s, preset))
        .child(el().size(18., 18.).center().child(swatch));
    let title = label(name, rune::TextStyle { weight: 450., ..ty::MEDIUM }, t.ink).min_w(0.).truncate().help_when_truncated(name);
    let detail = label(size, ty::SM.features("'tnum' 1"), t.muted_fg);
    if narrow {
        button.child(col().grow(1.).min_w(0.).gap(2.).child(title).child(detail))
    } else {
        button.child(title.grow(1.)).child(detail)
    }
}

fn results(t: &Theme, hits: &[(&FramePresetGroup, FramePreset)], at: Option<usize>, narrow: bool, devices: bool) -> El {
    let mut list = col().w_full().padding(8.);
    let mut previous = None;
    for (n, &(group, preset)) in hits.iter().enumerate() {
        if previous != Some(group.id) {
            previous = Some(group.id);
            list = list.child(row().w_full().h(30.).px(12.).items_center()
                .child(label(text(group.label), ty::LABEL, t.muted_fg).role("heading")));
        }
        let glyph = preset.mockup().filter(|_| devices).map(|d| {
            use design_model::frames::DeviceKind::*;
            symbol(match d.kind {
                DuoOpen | PixelFold => "fold",
                MacBookAir | MacBookPro => "laptop",
                PixelTablet | Surface => "landscape",
                _ => group.id,
            })
        });
        list = list.child(preset_row(t, preset, n, at == Some(n), narrow, glyph));
    }
    let pane = col().key(LIST).grow(1.).min_w(0.).h_full().fill(t.surface);
    if hits.is_empty() {
        return pane.center().child(label(tr!("No matching frames"), ty::MEDIUM, t.muted_fg).role("status"));
    }
    pane.role("listbox").label(tr!("Frame")).focus_group().scroll(ScrollSpec::default()).child(list)
}

pub fn dialog(t: &Theme, picker: &Picker, devices: bool, window: (f32, f32)) -> El {
    let width = (window.0 - 40.).clamp(300., 620.);
    let hits = picker.hits();
    let active = picker.at.and_then(|i| hits.get(i)).map(|&(_, preset)| preset);
    let panel = col().key("frames/dialog").role("dialog").label(tr!("Frame"))
        .modal(true, dismiss).focus_return(TOOL)
        .size(width, (window.1 - 48.).clamp(260., 486.))
        .child(search(t, picker, active))
        .child(el().w_full().h(1.).fill(t.edge))
        .child(row().w_full().grow(1.).min_h(0.)
            .child(categories(t, picker, width < 526.))
            .child(el().w(1.).h_full().fill(t.edge))
            .child(results(t, &hits, picker.at, width < 394., devices)))
        .child(el().w_full().h(1.).fill(t.edge))
        .child(device_switch(t, devices, false));
    modal(t, "frames", panel, dismiss)
}

// These optical sizes are shared by the toolbar menu and the category list.
fn symbol(group: &str) -> &'static Icon {
    macro_rules! mark {
        ($name:literal, $shape:literal) => {{
            static ICON: Icon = Icon::svg(concat!("design/frames/", $name), concat!(
                r#"<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">"#,
                $shape, "</svg>"
            ));
            &ICON
        }};
    }
    match group {
        "fold" => mark!("fold", r#"<rect x="1.25" y="3" width="13.5" height="10" rx="2.25"/><path d="M8 3v2m0 6v2"/>"#),
        "laptop" => mark!("laptop", r#"<rect x="2.5" y="3" width="11" height="8" rx="1.25"/><path d="M1 13h14"/>"#),
        "landscape" => mark!("landscape", r#"<rect x="1.5" y="2.25" width="13" height="11.5" rx="2.25"/><path d="M6.5 11.25h3"/>"#),
        "phone" => mark!("phone", r#"<rect x="3.75" y="1.5" width="8.5" height="13" rx="2.25"/><path d="M7 12.25h2"/>"#),
        "tablet" => mark!("tablet", r#"<rect x="2.25" y="1.5" width="11.5" height="13" rx="2.25"/><path d="M6.5 12.25h3"/>"#),
        "desktop" => mark!("desktop", r#"<rect x="1.25" y="2" width="13.5" height="9.5" rx="2"/><path d="M8 11.5V14m-2.5 0h5"/>"#),
        "presentation" => mark!("presentation", r#"<path d="M1 2h14M2 2v6.5Q2 10 3.5 10h9Q14 10 14 8.5V2M5 14l3-4 3 4"/>"#),
        "smartwatch" => mark!("watch", r#"<rect x="3.25" y="3.5" width="9.5" height="9" rx="2.5"/><path d="m5 3.5.75-2.25h4.5L11 3.5m-6 9 .75 2.25h4.5L11 12.5"/>"#),
        "paper" => mark!("paper", r#"<path d="M9 1.5H4.75a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h6.5a2 2 0 0 0 2-2V5.75ZM9 1.5v3a1.25 1.25 0 0 0 1.25 1.25h3"/>"#),
        "social" => mark!("social", r#"<path d="M3 2h6a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H6l-3 2V9a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm10 4a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2v1.5L10.5 13H8a2 2 0 0 1-2-2"/>"#),
        _ => &FRAME_TOOL,
    }
}
