//! The `.canvas.json` file. Each layer, rule, component and picture sits on lines of its own with
//! its id first, so a change to one layer is a small diff and edits of two layers merge.

use std::collections::BTreeMap;

use serde_json::{Map, Value, json};
use design_db::b64;
use design_db::remote::Beside;
use design_model::Document;

pub const VERSION: u64 = 2;

#[derive(Clone, Debug, PartialEq)]
pub struct Asset {
    pub name: String,
    pub media_type: String,
    pub bytes: Vec<u8>,
}

/// A canvas as its file holds it.
pub struct Contents {
    pub document: Document,
    pub beside: Beside,
    pub assets: BTreeMap<String, Asset>,
    /// Pictures in comments: the full size and its thumbnail, by id.
    pub pictures: BTreeMap<String, (Vec<u8>, Vec<u8>)>,
}

#[derive(Debug, PartialEq)]
pub enum Unread {
    /// Written by Carbon's canvas before Design, which the caller converts.
    Legacy,
    Broken(String),
}

impl From<String> for Unread {
    fn from(why: String) -> Self { Self::Broken(why) }
}

fn text(value: &Value) -> String { serde_json::to_string(value).unwrap_or_default() }

fn key(name: &str) -> String { text(&Value::String(name.to_owned())) }

/// Objects sort their keys whatever map serde_json was built with, or files would churn.
fn inline(value: &Value, out: &mut String) {
    match value {
        Value::Object(map) => {
            out.push('{');
            fields(map, out);
            out.push('}');
        }
        Value::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 { out.push(','); }
                inline(item, out);
            }
            out.push(']');
        }
        other => out.push_str(&text(other)),
    }
}

fn sorted(map: &Map<String, Value>) -> Vec<(&String, &Value)> {
    let mut entries: Vec<_> = map.iter().collect();
    entries.sort_by_key(|(k, _)| *k);
    entries
}

fn fields(map: &Map<String, Value>, out: &mut String) {
    for (i, (k, v)) in sorted(map).into_iter().enumerate() {
        if i > 0 { out.push(','); }
        out.push_str(&key(k));
        out.push(':');
        inline(v, out);
    }
}

/// Three lines an entry: its id, the rest, the closing brace. Git needs an unchanged line between
/// two changes to merge them, and the brace is it. The comma leads, so the last entry is like any.
fn entries(value: &Value, out: &mut String) {
    let Value::Object(map) = value else { return inline(value, out) };
    out.push('{');
    for (i, (k, v)) in sorted(map).into_iter().enumerate() {
        out.push('\n');
        if i > 0 { out.push(','); }
        out.push_str(&key(k));
        out.push(':');
        match v {
            Value::Object(item) => {
                out.push_str("{\n");
                fields(item, out);
                out.push_str("\n}");
            }
            other => inline(other, out),
        }
    }
    out.push_str("\n}");
}

fn list(value: &Value, out: &mut String) {
    let Value::Array(items) = value else { return inline(value, out) };
    out.push('[');
    for (i, item) in items.iter().enumerate() {
        out.push('\n');
        if i > 0 { out.push(','); }
        inline(item, out);
    }
    out.push_str("\n]");
}

fn sheet(value: &Value, out: &mut String) {
    let Value::Object(map) = value else { return inline(value, out) };
    out.push('{');
    for (i, (k, v)) in sorted(map).into_iter().enumerate() {
        if i > 0 { out.push(','); }
        out.push('\n');
        out.push_str(&key(k));
        out.push(':');
        match k.as_str() {
            "rules" => entries(v, out),
            "ruleOrder" => list(v, out),
            _ => inline(v, out),
        }
    }
    out.push_str("\n}");
}

/// The document without what belongs to one open copy of it: its id, name and edit time.
fn portable(document: &Document) -> Value {
    let mut value = serde_json::to_value(document).unwrap_or_default();
    design_model::write_v2_page_attributes(&mut value);
    if let Some(map) = value.as_object_mut() {
        map.remove("id");
        map.remove("name");
        if let Some(meta) = map.get_mut("metadata").and_then(Value::as_object_mut) { meta.remove("updatedAt"); }
    }
    value
}

pub fn write(contents: &Contents) -> String {
    let mut out = format!("{{\n\"version\":{VERSION},\n\"editor\":\"design\",\n\"document\":{{");
    let document = portable(&contents.document);
    for (i, (k, v)) in document.as_object().map(sorted).unwrap_or_default().into_iter().enumerate() {
        if i > 0 { out.push(','); }
        out.push('\n');
        out.push_str(&key(k));
        out.push(':');
        match k.as_str() {
            "nodes" | "components" | "instances" => entries(v, &mut out),
            "roots" | "stylesheetOrder" => list(v, &mut out),
            "stylesheets" => {
                out.push('{');
                for (i, (id, one)) in v.as_object().map(sorted).unwrap_or_default().into_iter().enumerate() {
                    out.push('\n');
                    if i > 0 { out.push(','); }
                    out.push_str(&key(id));
                    out.push(':');
                    sheet(one, &mut out);
                }
                out.push_str("\n}");
            }
            _ => inline(v, &mut out),
        }
    }
    out.push_str("\n},\n\"comments\":");
    list(&serde_json::to_value(&contents.beside.threads).unwrap_or_default(), &mut out);
    out.push_str(",\n\"grids\":");
    let grids: BTreeMap<_, _> = contents.beside.grids.iter().filter(|(_, g)| !g.is_empty()).collect();
    entries(&serde_json::to_value(grids).unwrap_or_default(), &mut out);
    out.push_str(",\n\"assets\":");
    let assets: Map<String, Value> = contents.assets.iter()
        .map(|(id, a)| (id.clone(), json!({ "name": a.name, "type": a.media_type, "data": b64::encode(&a.bytes) }))).collect();
    entries(&Value::Object(assets), &mut out);
    out.push_str(",\n\"pictures\":");
    let pictures: Map<String, Value> = contents.pictures.iter()
        .map(|(id, (png, small))| (id.clone(), json!({ "png": b64::encode(png), "thumbnail": b64::encode(small) }))).collect();
    entries(&Value::Object(pictures), &mut out);
    out.push_str("\n}\n");
    out
}

/// Whether the file is one from before Design: a list of `elements` and no document.
fn legacy(value: &Value) -> bool { value.get("document").is_none() && value.get("elements").is_some_and(Value::is_array) }

/// Reads a canvas and gives it the id and name it goes by here.
pub fn read(bytes: &[u8], id: &str, name: &str) -> Result<Contents, Unread> {
    let value: Value = serde_json::from_slice(bytes).map_err(|e| {
        let conflicted = bytes.split(|b| *b == b'\n').any(|line| line.starts_with(b"<<<<<<< "));
        if conflicted { "This canvas has Git conflict markers in it. Resolve them in the file, then open it again.".to_owned() }
        else { format!("This canvas file is not valid JSON ({e}). Restore an earlier version of it.") }
    })?;
    if legacy(&value) { return Err(Unread::Legacy); }
    parse(value, id, name).map_err(Unread::Broken)
}

/// The same from a value, which is also what a conversion brings.
pub fn parse(mut value: Value, id: &str, name: &str) -> Result<Contents, String> {
    let version = value.get("version").and_then(Value::as_u64).unwrap_or(VERSION);
    if version > VERSION { return Err("This canvas was saved by a newer Carbon. Update Carbon to open it.".into()); }
    let mut document = value.get_mut("document").map(Value::take).ok_or("This file holds no canvas.")?;
    if value.get("version").and_then(Value::as_u64) == Some(2) && value.get("editor").is_none() {
        design_model::preserve_custom_page_attributes(&mut document);
    }
    let map = document.as_object_mut().ok_or("This file holds no canvas.")?;
    map.insert("id".into(), id.into());
    map.insert("name".into(), name.into());
    let document = Document::parse(document.to_string()).map_err(|e| e.to_string())?;
    let mut part = |name: &str| value.get_mut(name).map(Value::take).filter(|v| !v.is_null());
    let what = |part: &'static str| move |e: serde_json::Error| format!("The canvas's {part} could not be read ({e}).");
    let mut beside = Beside::default();
    if let Some(threads) = part("comments") { beside.threads = serde_json::from_value(threads).map_err(what("comments"))?; }
    if let Some(grids) = part("grids") { beside.grids = serde_json::from_value(grids).map_err(what("grids"))?; }
    let data = |item: &Value, field: &str| item.get(field).and_then(Value::as_str).and_then(b64::decode);
    let mut assets = BTreeMap::new();
    for (id, item) in part("assets").as_ref().and_then(Value::as_object).into_iter().flatten() {
        let bytes = data(item, "data").ok_or_else(|| format!("The picture {id} in this canvas is damaged."))?;
        let field = |name: &str| item.get(name).and_then(Value::as_str).unwrap_or_default().to_owned();
        assets.insert(id.clone(), Asset { name: field("name"), media_type: field("type"), bytes });
    }
    let mut pictures = BTreeMap::new();
    for (id, item) in part("pictures").as_ref().and_then(Value::as_object).into_iter().flatten() {
        pictures.insert(id.clone(), (data(item, "png").unwrap_or_default(), data(item, "thumbnail").unwrap_or_default()));
    }
    Ok(Contents { document, beside, assets, pictures })
}

/// Joins two changes of one value. Where both changed the same field, `theirs` is taken.
fn join(base: Option<&Value>, ours: Option<&Value>, theirs: Option<&Value>) -> Option<Value> {
    if ours == base { return theirs.cloned(); }
    if theirs == base { return ours.cloned(); }
    match (base, ours, theirs) {
        // One side deleted what the other changed: the change stays.
        (_, None, kept) | (_, kept, None) => kept.cloned(),
        (base, Some(Value::Object(a)), Some(Value::Object(b))) => {
            let empty = Map::new();
            let base = base.and_then(Value::as_object).unwrap_or(&empty);
            let keys: std::collections::BTreeSet<&String> = a.keys().chain(b.keys()).collect();
            Some(Value::Object(keys.into_iter().filter_map(|k| Some((k.clone(), join(base.get(k), a.get(k), b.get(k))?))).collect()))
        }
        // Orders of ids: theirs, less what we removed, then what we added.
        (Some(Value::Array(base)), Some(Value::Array(a)), Some(Value::Array(b))) if [base, a, b].iter().all(|l| l.iter().all(Value::is_string)) => {
            let mut out: Vec<Value> = b.iter().filter(|id| a.contains(id) || !base.contains(id)).cloned().collect();
            for id in a { if !base.contains(id) && !out.contains(id) { out.push(id.clone()); } }
            Some(Value::Array(out))
        }
        (_, _, theirs) => theirs.cloned(),
    }
}

/// `ours` and `theirs` as one document, or `None` where they do not fit together.
pub fn merge(base: &Document, ours: &Document, theirs: &Document) -> Option<Document> {
    let value = |d: &Document| serde_json::to_value(d).ok();
    let joined = join(Some(&value(base)?), Some(&value(ours)?), Some(&value(theirs)?))?;
    Document::parse(joined.to_string()).ok()
}

/// Three versions of one file as one. Pictures are kept from both sides; writing drops the unused.
pub fn join_texts(base: &str, ours: &str, theirs: &str) -> Result<String, Unread> {
    let read = |text: &str| read(text.as_bytes(), "canvas", "Canvas");
    let (base, ours, mut theirs) = (read(base)?, read(ours)?, read(theirs)?);
    theirs.document = merge(&base.document, &ours.document, &theirs.document)
        .ok_or_else(|| "Two people changed this canvas in ways that do not fit together.".to_owned())?;
    theirs.beside = merge_beside(&base.beside, &ours.beside, &theirs.beside);
    let shown: std::collections::HashSet<_> = design_model::assets::references(&theirs.document).into_iter().map(|id| id.into_owned()).collect();
    theirs.assets.extend(ours.assets.into_iter().filter(|(id, _)| shown.contains(id)));
    theirs.pictures.extend(ours.pictures);
    Ok(write(&theirs))
}

/// The same for comments, by thread.
pub fn merge_beside(base: &Beside, ours: &Beside, theirs: &Beside) -> Beside {
    let by_id = |b: &Beside| {
        let threads: Map<String, Value> = b.threads.iter().filter_map(|t| Some((t.id.clone(), serde_json::to_value(t).ok()?))).collect();
        json!({ "threads": threads, "grids": b.grids })
    };
    let joined = join(Some(&by_id(base)), Some(&by_id(ours)), Some(&by_id(theirs))).unwrap_or_default();
    let threads = joined["threads"].as_object().into_iter().flat_map(|m| m.values()).filter_map(|t| serde_json::from_value(t.clone()).ok());
    let mut threads: Vec<design_db::remote::Thread> = threads.collect();
    threads.sort_by(|a, b| (a.created_at, &a.id).cmp(&(b.created_at, &b.id)));
    Beside { threads, grids: serde_json::from_value(joined["grids"].clone()).unwrap_or_default(), assets: theirs.assets.clone() }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn contents(nodes: Value, roots: Value) -> Contents {
        parse(json!({ "document": { "model": "web", "schemaVersion": 3, "nodes": nodes, "roots": roots } }), "d", "Board").unwrap()
    }

    fn layer(id: &str, width: &str) -> Value {
        json!({ "kind": "element", "id": id, "parentId": null, "order": 1, "namespace": "html", "tag": "div", "attributes": {}, "styles": { "width": width } })
    }

    fn two(a: &str, b: &str) -> Contents { contents(json!({ "a": layer("a", a), "b": layer("b", b) }), json!(["a", "b"])) }

    #[test]
    fn a_canvas_reads_back_as_it_was_written() {
        let mut board = two("1px", "2px");
        board.assets.insert("asset_1".into(), Asset { name: "Cat".into(), media_type: "image/png".into(), bytes: vec![1, 2, 3] });
        board.pictures.insert("p".into(), (vec![4], vec![5]));
        let written = write(&board);
        let again = read(written.as_bytes(), "d", "Board").ok().unwrap();
        assert_eq!(again.document, board.document);
        assert_eq!(again.assets, board.assets);
        assert_eq!(again.pictures, board.pictures);
        assert_eq!(write(&again), written);
    }

    #[test]
    fn old_custom_page_attributes_do_not_create_or_rename_pages() {
        let mut a = layer("a", "20px");
        let mut b = layer("b", "30px");
        a["attributes"] = json!({"data-design-page":"pricing"});
        b["attributes"] = json!({"data-sheet-page":"Plans", "data-design-page":"plans"});
        let file = json!({ "version": 2, "document": {
            "model":"web", "schemaVersion":3, "nodes":{"a":a,"b":b}, "roots":["a","b"],
            "stylesheets":{"s":{"id":"s","name":"Theme","order":1,"rules":{
                "r":{"id":"r","order":1,"selector":"[data-sheet-page] [data-design-page]"}
            }}}
        }});
        let board = parse(file, "d", "Board").unwrap();
        let reopened = read(write(&board).as_bytes(), "d", "Board").ok().unwrap();
        let doc = &reopened.document;
        assert_eq!(doc.visible_roots(&None), ["a"]);
        assert_eq!(doc.pages()[1].name, "Plans");
        assert_eq!(doc.element("a").unwrap().attributes["data-user-design-page"], "pricing");
        assert_eq!(doc.element("b").unwrap().attributes["data-user-design-page"], "plans");
        assert_eq!(doc.stylesheets["s"].rules["r"].selector, "[data-design-page] [data-user-design-page]");
        assert_eq!(doc, &board.document);
    }

    #[test]
    fn version_two_pages_survive_an_edit_in_an_older_editor() {
        let mut page = layer("b", "30px");
        page["attributes"] = json!({"data-design-page":"Plans"});
        let board = parse(json!({ "version":2, "editor":"design", "document":{
            "model":"web", "schemaVersion":3, "nodes":{"a":layer("a", "20px"),"b":page}, "roots":["a","b"],
            "stylesheets":{"s":{"id":"s","name":"Theme","order":1,"rules":{
                "r":{"id":"r","order":1,"selector":r#"[data-design-page][title="[data-design-page]"]"#}
            }}}
        }}), "d", "Board").unwrap();
        let mut saved: Value = serde_json::from_str(&write(&board)).unwrap();
        saved.as_object_mut().unwrap().remove("editor");
        let doc = &mut saved["document"];
        assert_eq!(doc["stylesheets"]["s"]["rules"]["r"]["selector"], r#"[data-sheet-page][title="[data-design-page]"]"#);
        let attrs = &mut doc["nodes"]["b"]["attributes"];
        assert_eq!(attrs["data-sheet-page"], "Plans");
        assert!(attrs.get("data-design-page").is_none());
        attrs["data-sheet-page"] = json!("Pricing");
        let reopened = parse(saved, "d", "Board").unwrap().document;
        assert_eq!(reopened.visible_roots(&None), ["a"]);
        assert_eq!(reopened.pages()[1].name, "Pricing");
        assert_eq!(reopened.stylesheets, board.document.stylesheets);
    }

    #[test]
    fn old_canvas_properties_survive_an_edit_and_reopen() {
        let mut frame = layer("a", "20px");
        frame["attributes"] = json!({
            "data-sheet-page": "Page 1", "data-sheet-interactions": "[]",
            "data-sheet-custom": "user data", "data-name": "data-sheet-page",
            "data-sheet-device": "old", "data-design-device": "new"
        });
        frame["styles"]["-sheet-material"] = json!("liquid-glass");
        let file = json!({ "document": {
            "model": "web", "schemaVersion": 3, "nodes": { "a": frame }, "roots": ["a"],
            "stylesheets": { "s": { "id": "s", "name": "Theme", "order": 1, "rules": {
                "r": { "id": "r", "order": 1, "selector": "[data-sheet-page] [data-sheet-page-custom]",
                       "declarations": { "-sheet-material": "vibrancy-sidebar dark" } }
            } } }
        } });
        let mut board = read(file.to_string().as_bytes(), "d", "Board").ok().unwrap();
        board.document.name = "Edited".into();
        let saved = write(&board);
        let reopened = read(saved.as_bytes(), "d", "Edited").ok().unwrap();
        assert_eq!(board.document, reopened.document);
        let a = reopened.document.nodes.get("a").unwrap().as_element().unwrap();
        assert_eq!(a.attributes["data-design-page"], "Page 1");
        assert_eq!(a.attributes["data-design-interactions"], "[]");
        assert_eq!(a.attributes["data-design-device"], "new");
        assert_eq!(a.attributes["data-sheet-custom"], "user data");
        assert_eq!(a.attributes["data-name"], "data-sheet-page");
        assert_eq!(a.styles["-design-material"], "liquid-glass");
        let rule = &reopened.document.stylesheets["s"].rules["r"];
        assert_eq!(rule.selector, "[data-design-page] [data-sheet-page-custom]");
        assert_eq!(rule.declarations["-design-material"], "vibrancy-sidebar dark");
    }

    #[test]
    fn one_changed_layer_is_one_changed_line() {
        let (before, after) = (write(&two("1px", "2px")), write(&two("9px", "2px")));
        assert_eq!(before.lines().count(), after.lines().count());
        assert_eq!(before.lines().zip(after.lines()).filter(|(a, b)| a != b).count(), 1);
    }

    #[test]
    fn edits_of_two_layers_join_and_the_file_wins_one_value() {
        let (base, ours, theirs) = (two("1px", "2px"), two("5px", "2px"), two("7px", "8px"));
        let joined = merge(&base.document, &ours.document, &theirs.document).unwrap();
        assert_eq!(joined, theirs.document);
        let joined = merge(&base.document, &ours.document, &two("1px", "8px").document).unwrap();
        assert_eq!(joined, two("5px", "8px").document);
    }

    #[test]
    fn two_texts_of_one_canvas_join_with_the_pictures_of_both() {
        let picture = |name: &str| Asset { name: name.into(), media_type: "image/png".into(), bytes: vec![1] };
        let (base, mut ours, mut theirs) = (two("1px", "2px"), two("5px", "2px"), two("1px", "8px"));
        ours.assets.insert("unused".into(), picture("Ours"));
        theirs.assets.insert("theirs".into(), picture("Theirs"));
        let joined = join_texts(&write(&base), &write(&ours), &write(&theirs)).ok().unwrap();
        let joined = read(joined.as_bytes(), "d", "Board").ok().unwrap();
        assert_eq!(joined.document, two("5px", "8px").document);
        assert_eq!(joined.assets.keys().collect::<Vec<_>>(), ["theirs"]);
        assert!(matches!(join_texts(r#"{"version":1,"elements":[]}"#, "{}", "{}"), Err(Unread::Legacy)));
    }

    #[test]
    fn a_layer_added_on_each_side_is_kept_from_both() {
        let one = |ids: &[&str]| contents(ids.iter().map(|id| (id.to_string(), layer(id, "1px"))).collect(), json!(ids)).document;
        let joined = merge(&one(&["a"]), &one(&["a", "b"]), &one(&["a", "c"])).unwrap();
        assert_eq!(joined.roots, ["a", "c", "b"]);
        assert_eq!(joined.node_count(), 3);
    }

    #[test]
    fn older_newer_and_conflicted_files_say_what_they_are() {
        assert!(matches!(read(br#"{"version":1,"elements":[]}"#, "d", "B"), Err(Unread::Legacy)));
        assert!(matches!(read(br#"{"version":3,"document":{}}"#, "d", "B"), Err(Unread::Broken(why)) if why.contains("newer")));
        assert!(matches!(read(b"{\n<<<<<<< HEAD\n", "d", "B"), Err(Unread::Broken(why)) if why.contains("conflict")));
    }

    /// Carbon's server writes this file for a new canvas, so it has to be what this one would write.
    #[test]
    fn a_new_canvas_is_already_in_this_form() {
        let blank = include_str!("../blank.canvas.json");
        assert_eq!(write(&read(blank.as_bytes(), "d", "B").ok().unwrap()), blank);
    }
}
