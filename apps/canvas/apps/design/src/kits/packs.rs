//! Custom component libraries saved on this computer. A saved entry owns its definition, not a reference
//! to the design it came from. Only placing an entry changes a design.
use std::path::{Path, PathBuf};
use std::rc::Rc;

use rune::{El, ScrollSpec, TextEdit, Tx, col, el, row, text_input};
use serde::{Deserialize, Serialize};
use design_model::component_pack::Snapshot;
use design_model::component_sync::digest;

use super::{Kits, section_title};
use crate::App;
use crate::editor::Editor;
use crate::icons::icon;
use crate::theme::{Theme, ty};
use crate::menu::{Item, Menu};
use crate::widgets::{Felt, field_input, ghost, icon_button, label, modal, primary, secondary};

#[derive(Serialize, Deserialize)]
struct Entry {
    name: String,
    snapshot: Snapshot,
}

#[derive(Serialize, Deserialize)]
struct Pack {
    name: String,
    entries: Vec<Entry>,
}

struct Choice {
    name: String,
    selected: bool,
    source: Source,
}

enum Source {
    Saved(Snapshot),
    Design(String),
}

struct Draft {
    editing: Option<usize>,
    name: TextEdit,
    choices: Vec<Choice>,
    search: TextEdit,
    selected_only: bool,
    error: Option<String>,
    deleting: bool,
}

#[derive(Default)]
pub(super) struct Packs {
    path: Option<PathBuf>,
    saved: Vec<Rc<Pack>>,
    stamp: Option<String>,
    open: Option<usize>,
    draft: Option<Draft>,
    load_error: Option<String>,
}

impl Packs {
    pub(super) fn load(database: Option<&Path>) -> Self {
        let Some(database) = database else { return Self::default() };
        let path = database.with_added_extension("packs.json");
        let mut packs = Self { path: Some(path), ..Self::default() };
        if let Err(error) = packs.refresh() { packs.load_error = Some(error); }
        packs
    }

    /// Read one complete version of the atomically replaced file. Reuse the row
    /// handles only while they still identify that version.
    fn refresh(&mut self) -> Result<(), String> {
        let Some(path) = &self.path else { return Ok(()) };
        let text = read_file(path).map_err(|e| e.to_string())?;
        let stamp = text.as_deref().map(digest);
        if stamp == self.stamp { return Ok(()) }
        let saved: Vec<Pack> = serde_json::from_str(text.as_deref().unwrap_or("[]")).map_err(|e| e.to_string())?;
        self.open = self.open.and_then(|i| self.saved.get(i)).and_then(|old| saved.iter().position(|p| p.name == old.name));
        self.saved = saved.into_iter().map(Rc::new).collect();
        self.stamp = stamp;
        Ok(())
    }

    pub(super) fn showing(&self) -> bool { self.draft.is_some() }

    fn write(&self, draft: &Draft, ed: &Editor) -> Result<(Vec<Rc<Pack>>, String), String> {
        if let Some(error) = &self.load_error { return Err(tr!("Could not load component libraries: {{0}}", error)) }
        let path = self.path.as_ref().ok_or_else(|| tr!("Open a local design to save a library.").to_owned())?;
        let mut saved = self.saved.clone();
        if let Some(i) = draft.editing { saved.remove(i); }
        if !draft.deleting {
            let name = draft.name.text.trim();
            if name.is_empty() { return Err(tr!("Enter a library name.").into()) }
            if saved.iter().any(|p| p.name.to_lowercase() == name.to_lowercase()) {
                return Err(tr!("A library with this name already exists.").into());
            }
            let mut entries = Vec::new();
            for choice in draft.choices.iter().filter(|c| c.selected) {
                let snapshot = match &choice.source {
                    Source::Saved(snapshot) => snapshot.clone(),
                    Source::Design(id) => Snapshot::capture(&ed.doc, id)?,
                };
                entries.push(Entry { name: choice.name.clone(), snapshot });
            }
            saved.insert(draft.editing.unwrap_or(0), Rc::new(Pack { name: name.into(), entries }));
        }
        let text = serde_json::to_string(&saved.iter().map(Rc::as_ref).collect::<Vec<_>>()).map_err(|e| e.to_string())?;
        let stamp = replace(path, self.stamp.as_deref(), &text)?;
        Ok((saved, stamp))
    }
}

fn read_file(path: &Path) -> std::io::Result<Option<String>> {
    match std::fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// Replaces the library file if it still is the one `stamp` names (none for no file), and
/// returns the new stamp. Every window saves through here: the lock covers the check and the
/// write, so of two windows saving at once the second is told instead of undoing the first.
fn replace(path: &Path, stamp: Option<&str>, text: &str) -> Result<String, String> {
    let failed = |e: std::io::Error| tr!("Could not save component libraries: {{0}}", e);
    let lock = std::fs::File::options().create(true).truncate(false).write(true).open(path.with_extension("lock")).map_err(failed)?;
    lock.lock().map_err(failed)?;
    let current = read_file(path).map_err(|e| tr!("Could not load component libraries: {{0}}", e))?.as_deref().map(digest);
    if current.as_deref() != stamp { return Err(tr!("Libraries changed in another window. Reopen Design and try again.").into()) }
    design_setup::write_atomic(path, text).map_err(failed)?;
    Ok(digest(text))
}

pub(super) fn start(s: &mut App, editing: Option<usize>) {
    let Some(ed) = s.editor() else { return };
    let pack = editing.and_then(|i| s.kits.packs.saved.get(i));
    let mut choices = Vec::new();
    if let Some(pack) = pack {
        for entry in &pack.entries {
            choices.push(Choice { name: entry.name.clone(), selected: true, source: Source::Saved(entry.snapshot.clone()) });
        }
    }
    let selected = ed.selected_instance().map(|(inst, _)| &inst.component_id);
    for id in &ed.lists().components {
        let Some(c) = ed.doc.components.get(id) else { continue };
        choices.push(Choice { name: c.name.clone(), selected: editing.is_none() && selected == Some(id), source: Source::Design(id.clone()) });
    }
    let name = TextEdit::new(pack.map_or("", |p| p.name.as_str()));
    s.kits.packs.draft = Some(Draft { editing, name, choices, search: TextEdit::new(""), selected_only: false, error: None, deleting: false });
}

pub(crate) fn library_item(kits: &Kits) -> Item {
    let title = tr!("Add to library…");
    if kits.packs.saved.is_empty() { return Item::new("library/new", title) }
    let mut items = vec![Item::new("library/new", tr!("Create library"))];
    items.extend(kits.packs.saved.iter().enumerate().map(|(i, pack)| Item::new(format!("library/{i}"), pack.name.clone())));
    Item::new("libraries", title).submenu(items)
}

pub(crate) fn library_action(s: &mut App, component: &str, key: &str) {
    let Some(name) = s.editor().and_then(|e| e.doc.components.get(component)).map(|c| c.name.clone()) else { return };
    let editing = match key.strip_prefix("library/") {
        Some("new") => None,
        Some(index) => {
            let Ok(i) = index.parse::<usize>() else { return };
            if i >= s.kits.packs.saved.len() { return }
            Some(i)
        }
        None => return,
    };
    start(s, editing);
    let Some(d) = &mut s.kits.packs.draft else { return };
    for choice in &mut d.choices {
        if let Source::Design(id) = &choice.source { choice.selected = id == component; }
    }
    if editing.is_some() {
        let library = d.name.text.clone();
        save(s);
        if !s.kits.packs.showing() && let Some(ed) = s.editor_mut() {
            ed.status = Some(tr!("Added {{0}} to {{1}}.", name, library));
        }
    }
}

fn close(s: &mut App) { s.kits.packs.draft = None; }

fn save(s: &mut App) {
    let Some(draft) = s.kits.packs.draft.as_ref() else { return };
    let Some(ed) = s.editor() else { return };
    match s.kits.packs.write(draft, ed) {
        Ok((saved, stamp)) => {
            s.kits.packs.stamp = Some(stamp);
            s.kits.packs.open = (!draft.deleting).then_some(draft.editing.unwrap_or(0));
            s.kits.packs.saved = saved;
            s.kits.reset_browser();
            close(s);
        }
        Err(error) => if let Some(d) = &mut s.kits.packs.draft { d.error = Some(error); },
    }
}

impl Draft {
    fn visible(&self) -> impl Iterator<Item = (usize, &Choice)> {
        let query = self.search.text.trim().to_lowercase();
        self.choices.iter().enumerate().filter(move |(_, c)| {
            (!self.selected_only || c.selected) && (query.is_empty() || c.name.to_lowercase().contains(&query))
        })
    }

    fn select_visible(&mut self, selected: bool) {
        let indices: Vec<_> = self.visible().map(|(i, _)| i).collect();
        for i in indices { self.choices[i].selected = selected; }
        self.error = None;
    }
}

/// Lists longer than this can be searched and reviewed; shorter ones show whole.
const SEARCHABLE: usize = 7;
const CHOICE: f32 = 32.;

/// The components to keep, as one panel: search, the list, then what is selected.
fn picker(t: &Theme, d: &Draft) -> El {
    let searchable = d.choices.len() > SEARCHABLE;
    let count = d.choices.iter().filter(|c| c.selected).count();
    let rule = |key: &'static str| el().key(key).w_full().h(1.).fill(t.ink.alpha(0.08));
    let mut panel = col().key("packs/picker").w_full().radius(10.).continuous_corners().clip_rounded(10.)
        .fill(t.field).border(1., t.field_edge);
    if searchable {
        let input = text_input(&d.search, ty::SM).key("packs/search").single_line().w_full().color(t.ink)
            .placeholder(tr!("Search components"), t.muted_fg).label(tr!("Search components"))
            .on_edit(|s: &mut App| match &mut s.kits.packs.draft { Some(d) => &mut d.search, None => &mut s.scratch });
        panel = panel.child(row().key("packs/search/row").w_full().h(36.).px(10.).gap(8.).items_center()
            .child(icon("search", 14., t.muted_fg)).child(el().grow(1.).min_w(0.).child(input)))
            .child(rule("packs/search/rule"));
    }

    // Headings only tell apart what the library has from what the design could add.
    let design = |c: &Choice| matches!(c.source, Source::Design(_));
    let grouped = d.choices.iter().any(|c| !design(c)) && d.choices.iter().any(design);
    let mut list = col().w_full().padding(4.);
    let mut group = None;
    for (i, choice) in d.visible() {
        if grouped && group != Some(design(choice)) {
            list = list.child(row().key(format!("packs/heading/{}", design(choice))).h(24.).px(8.).items_center()
                .child(label(if design(choice) { tr!("This design") } else { tr!("In this library") }, ty::XS, t.muted_fg)));
        }
        group = Some(design(choice));
        let check = el().size(16., 16.).radius(5.).center();
        let check = if choice.selected {
            check.fill(t.accent_fill).child(icon("check", 12., t.accent_fg))
        } else { check.border(1., t.muted_fg.alpha(0.5)) };
        list = list.child(row().key(format!("packs/choice/{i}")).w_full().h(CHOICE).px(8.).gap(8.).items_center().radius(6.).hover(t.hover)
            .focusable(true).felt().role("checkbox").checked(choice.selected).label(choice.name.clone())
            .child(icon("component", 14., t.component))
            .child(label(choice.name.clone(), ty::SM, t.ink).truncate().grow(1.).min_w(0.))
            .child(check)
            .on_press(move |s: &mut App| {
                if let Some(d) = &mut s.kits.packs.draft {
                    d.choices[i].selected = !d.choices[i].selected;
                    d.error = None;
                }
            }));
    }
    if group.is_none() {
        list = list.child(row().key("packs/none").h(CHOICE).px(8.).items_center().child(label(tr!("No components match."), ty::SM, t.muted_fg)));
    }
    // As tall as every choice, so searching does not resize the dialog. A long list ends on
    // half a row, which shows there is more.
    let height = (d.choices.len() as f32 * CHOICE + 8. + if grouped { 48. } else { 0. }).min(CHOICE * 6.5 + 4.);
    panel = panel.child(col().key(format!("packs/choices/{}/{}", d.selected_only, d.search.text)).w_full().h(height)
        .scroll(ScrollSpec::default()).child(list));

    let ink = if d.selected_only { t.ink } else { t.muted_fg };
    let mut review = row().key("packs/review").h(26.).px(8.).gap(5.).items_center().radius(6.)
        .child(label(tr!("{{0}} selected", count), ty::SM, ink));
    if searchable && (count > 0 || d.selected_only) {
        let help = if d.selected_only { tr!("Show all") } else { tr!("Show selected") };
        review = review.hover(t.hover).focusable(true).felt().role("button").label(tr!("{{0}} selected", count)).help(help)
            .on_press(|s: &mut App| {
                if let Some(d) = &mut s.kits.packs.draft {
                    d.selected_only = !d.selected_only;
                    d.search = TextEdit::new("");
                }
            });
        review = if d.selected_only { review.fill(t.hover).child(icon("close", 12., ink)) } else { review };
    }
    let action = |key: &str, title: &'static str, select: bool| {
        row().key(key.to_owned()).h(26.).px(8.).items_center().radius(6.).hover(t.hover).focusable(true).felt().label(title)
            .child(label(title, ty::SM, t.ink)).on_press(move |s: &mut App| {
                if let Some(d) = &mut s.kits.packs.draft { d.select_visible(select); }
            })
    };
    let mut tools = row().key("packs/tools").w_full().h(34.).px(4.).items_center().child(review).child(el().key("packs/gap").grow(1.));
    if d.visible().any(|(_, c)| c.selected) { tools = tools.child(action("packs/clear", tr!("Clear"), false)); }
    if d.visible().any(|(_, c)| !c.selected) { tools = tools.child(action("packs/all", tr!("Select all"), true)); }
    panel.child(rule("packs/tools/rule")).child(tools)
}

pub(super) fn dialog(t: &Theme, kits: &Kits) -> Option<El> {
    let d = kits.packs.draft.as_ref()?;
    let title = if d.deleting { tr!("Delete library?") } else if d.editing.is_some() { tr!("Edit library") } else { tr!("Create library") };
    let mut body = col().w(380.).padding(20.).gap(14.);
    if d.deleting {
        body = body.child(label(title, ty::TITLE, t.ink)).child(label(tr!("Delete “{{0}}” from this computer? Placed components won’t change.", d.name.text), ty::SM, t.ink).wrap().w_full());
    } else {
        body = body.child(col().w_full().gap(4.).child(label(title, ty::TITLE, t.ink))
                .child(label(tr!("Saves copies to reuse in any design on this computer."), ty::SM, t.muted_fg).wrap().w_full()))
            .child(field_input(t, text_input(&d.name, ty::SM).key("packs/name").w_full().single_line().autofocus().color(t.ink)
                .placeholder(tr!("Library name"), t.muted_fg).label(tr!("Library name"))
                .on_edit(|s: &mut App| match &mut s.kits.packs.draft { Some(d) => { d.error = None; &mut d.name }, None => &mut s.scratch })
                .on_submit(|s: &mut App, _: &mut Tx| save(s)), "packs/name").h(36.).px(10.).radius(10.).continuous_corners());
        if !d.choices.is_empty() { body = body.child(picker(t, d)); }
    }
    if let Some(error) = &d.error { body = body.child(label(error.clone(), ty::SM, t.destructive).key("packs/error").wrap().w_full()); }
    let mut actions = row().key("packs/actions").w_full().gap(8.).items_center();
    let submit = if d.deleting { tr!("Delete") } else if d.editing.is_some() { tr!("Save") } else { tr!("Create") };
    actions = actions.child(el().grow(1.)).child(ghost(t, "packs/cancel", tr!("Cancel")).h(30.).px(14.).on_press(close));
    actions = actions.child(primary(t, "packs/save", submit).on_press(save));
    Some(modal(t, "packs/dialog", body.child(actions), close).role("dialog").label(title).modal(false, close))
}

pub(super) fn sections(t: &Theme, packs: &Packs, query: &str, mut separated: bool) -> Option<El> {
    if let Some(error) = &packs.load_error {
        return Some(label(tr!("Could not load component libraries: {{0}}", error), ty::SM, t.destructive).wrap().w_full());
    }
    let mut list = col().w_full();
    let mut found = false;
    for (i, pack) in packs.saved.iter().enumerate() {
        let open = !query.is_empty() || packs.open == Some(i);
        let all = query.is_empty() || pack.name.to_lowercase().contains(query);
        let mut rows = col().w_full();
        let mut matches = false;
        if open {
            for (j, entry) in pack.entries.iter().enumerate() {
                if !all && !entry.name.to_lowercase().contains(query) { continue }
                matches = true;
                let key = format!("pack/{i}/{j}");
                let click = pack.clone();
                let drag = pack.clone();
                let item = crate::editor_view::component_entry(t, &entry.name).key(key.clone())
                    .label(tr!("Insert {{0}} instance", entry.name))
                    .child(icon("plus", 14., t.component))
                    .on_press(move |s: &mut App| place(s, &click, j, None));
                rows = rows.child(super::with_drop(item, entry.name.clone(), move |s, at| place(s, &drag, j, at)).mb(1.));
            }
        }
        if open && pack.entries.is_empty() && all {
            matches = true;
            rows = rows.child(secondary(t, &format!("pack/{i}/add"), tr!("Add components")).on_press(move |s: &mut App| start(s, Some(i))));
        }
        if !matches && !query.is_empty() { continue }
        if separated { list = list.child(el().w_full().h(1.).fill(t.edge).my(4.)); }
        separated = true;
        found = true;
        let key = format!("pack/{i}");
        let toggle = query.is_empty().then_some((key.as_str(), open, move |s: &mut App| {
            s.kits.packs.open = (!open).then_some(i);
        }));
        let menu_key = format!("{key}/menu");
        let more = icon_button(t, &menu_key, "more", tr!("More")).on_press(move |s: &mut App| {
            let menu = Menu::new(menu_key.as_str(), move |s: &mut App, action, _| {
                start(s, Some(i));
                if action == "delete" && let Some(d) = &mut s.kits.packs.draft { d.deleting = true; }
            }).item(Item::new("edit", tr!("Edit library")))
              .item(Item::new("delete", tr!("Delete library")).destructive());
            s.open_menu(menu);
        });
        list = list.child(row().w_full().h(34.).items_center().gap(4.)
            .child(section_title(t, &pack.name, toggle)).child(more))
            .child(rows);
    }
    found.then_some(list)
}

fn place(s: &mut App, pack: &Rc<Pack>, index: usize, at: Option<[f32; 2]>) {
    let packs = &mut s.kits.packs;
    if packs.showing() { return }
    // A drag can outlive the row that started it. Never use its old index in a new list.
    let error = match packs.refresh() {
        Err(e) => Some(tr!("Could not load component libraries: {{0}}", e)),
        Ok(()) if !packs.saved.iter().any(|p| Rc::ptr_eq(p, pack)) => {
            Some(tr!("Libraries changed in another window. Select the component again.").to_owned())
        }
        Ok(()) => None,
    };
    if let Some(error) = error {
        if let Some(ed) = s.editor_mut() { ed.status = Some(error); }
        return;
    }
    s.with_editor(|ed, db| match pack.entries[index].snapshot.plan(&ed.doc) {
        Ok((id, ops)) => ed.place_component(db, &id, at, ops),
        Err(error) => ed.status = Some(error),
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_clicks_and_drops_refresh_the_library_without_placing_an_old_copy() {
        let dir = tempfile::tempdir().unwrap();
        let database = dir.path().join("design.db");
        let path = database.with_added_extension("packs.json");
        let library = |symbol: &str| {
            let doc = design_model::Document::empty("source", "Source", 0.);
            let plan = doc.import_component(&design_model::jsx::Import {
                symbol: symbol.into(), code: format!("function {symbol}() {{ return <div/>; }}"), ..Default::default()
            }).unwrap();
            let doc = doc.apply(&design_model::Transaction::new("Import", plan.operations)).unwrap().document;
            let snapshot = Snapshot::capture(&doc, &plan.component_id).unwrap();
            serde_json::to_string(&[Pack { name: "Kit".into(), entries: vec![Entry { name: symbol.into(), snapshot }] }]).unwrap()
        };
        let stamp = replace(&path, None, &library("Old")).unwrap();
        let mut app = App::init_at(database, true);
        app.create();
        let old = app.kits.packs.saved[0].clone();
        let stamp = replace(&path, Some(&stamp), &library("New")).unwrap();
        place(&mut app, &old, 0, None);
        let current = app.kits.packs.saved[0].clone();
        assert_eq!(current.entries[0].name, "New");
        place(&mut app, &old, 0, Some([100., 100.]));
        assert!(app.editor().unwrap().doc.components.is_empty());
        place(&mut app, &current, 0, None);
        let before = app.editor().unwrap().doc.clone();
        assert_eq!(before.components.values().next().unwrap().name, "New");
        replace(&path, Some(&stamp), "[]").unwrap();
        place(&mut app, &current, 0, Some([100., 100.]));
        assert!(app.kits.packs.saved.is_empty());
        assert_eq!(app.editor().unwrap().doc, before);
    }

    #[test]
    fn of_windows_saving_at_once_one_wins_and_the_rest_are_told() {
        let dir = tempfile::tempdir().expect("sandbox");
        let path = dir.path().join("design.db.packs.json");
        let mut stamp = None;
        for round in 0..20 {
            let start = std::sync::Barrier::new(8);
            let saved: Vec<_> = std::thread::scope(|scope| {
                let windows: Vec<_> = (0..8).map(|window| {
                    let (path, stamp, start) = (&path, &stamp, &start);
                    scope.spawn(move || {
                        let text = format!("{round}/{window}");
                        start.wait();
                        replace(path, Option::as_deref(stamp), &text).map(|stamp| (text, stamp)).ok()
                    })
                }).collect();
                windows.into_iter().filter_map(|w| w.join().expect("window")).collect()
            });
            let [(text, new)] = saved.as_slice() else { panic!("{} saves succeeded in round {round}", saved.len()) };
            assert_eq!(&std::fs::read_to_string(&path).expect("file"), text);
            stamp = Some(new.clone());
        }
    }
}
