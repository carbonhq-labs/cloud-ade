//! A canvas several people have open at once. The workspace's service keeps the one everybody
//! agrees on and puts edits in order; this side brings each into the library and sends what was
//! drawn here. Both change it the same way (`patch.rs`), so every copy ends up alike.
//!
//! Three states of the canvas matter: what the service has written down (`saved`), what it holds
//! now (`agreed`), and what is in the library. Anything between the first and the last is work
//! only this computer is sure to have.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

use design_db::Db;
use design_db::b64;
use design_db::remote::Beside;
use design_model::Document;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::file;
use crate::patch::{self, Op, Sides, Times};

/// What a canvas is made of and how edits of it join. A change to either raises this, here and in
/// the service (`documentRoom.mjs`).
pub const VERSION: u64 = 1;
/// An edit that waited longer than this is sent with the time it was made.
const LATE: i64 = 5_000;

/// Who works on this computer.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Me { pub user: String, pub name: String }

impl Me {
    fn named(&self, author: &str) -> bool {
        author.strip_prefix("person:").and_then(|a| a.split_once(':')).is_some_and(|(user, _)| user == self.user)
    }

    /// The library calls its own person "user", whoever that is, so their name goes along. A message
    /// keeps the name it was sent under: two computers that know this person by two names would
    /// otherwise correct each other for ever.
    fn outgoing(&self, comments: &mut Value, before: &Value) {
        let known: HashMap<&str, &str> = messages(before).filter_map(|m| {
            let mut names = m["agreements"].as_array().into_iter().flatten().chain([&m["author"]]).filter_map(Value::as_str);
            Some((m["id"].as_str()?, names.find(|name| self.named(name))?))
        }).collect();
        let fresh = format!("person:{}:{}", self.user, self.name);
        authors(comments, |id, author| if author == "user" { (*known.get(id).unwrap_or(&fresh.as_str())).to_owned() } else { author.to_owned() });
    }

    /// This person's own messages in a copy that came from the service whole.
    pub fn own(&self, beside: &mut Beside) {
        for message in beside.threads.iter_mut().flat_map(|t| &mut t.messages) {
            for name in std::iter::once(&mut message.author).chain(&mut message.agreements) { if self.named(name) { *name = "user".into(); } }
        }
    }

    fn incoming(&self, comments: &mut Value) {
        authors(comments, |_, author| if self.named(author) { "user".into() } else { author.to_owned() });
    }
}

/// An edit as the service passes it on.
#[derive(Clone, Debug, Deserialize)]
pub struct Edit {
    pub seq: u64,
    pub ops: Vec<Op>,
    /// The seat it came from, and which of that seat's edits it is.
    #[serde(default)]
    pub from: Option<String>,
    #[serde(default)]
    pub count: u64,
}

struct Sent { count: u64, ops: Vec<Op>, at: i64, by: Option<String> }

struct Passed { seq: u64, ops: Vec<Op>, own: bool }

/// The bytes that came with an edit, kept out of the states so that comparing them stays quick.
#[derive(Default)]
pub struct Files { assets: Vec<(String, file::Asset)>, pictures: Vec<(String, (Vec<u8>, Vec<u8>))> }

impl Files {
    fn is_empty(&self) -> bool { self.assets.is_empty() && self.pictures.is_empty() }
}

pub struct Live {
    home: PathBuf,
    me: Me,
    saved: Value,
    agreed: Value,
    seq: u64,
    /// What came since `saved`.
    since: Vec<Passed>,
    sent: Option<Sent>,
    count: u64,
    /// In the room, where edits go out as they are made.
    joined: bool,
    /// What the service would not take. It is sent again once it is something else.
    refused: Option<Vec<Op>>,
    /// The canvas as last looked at, and when each thing in it that waits was drawn.
    seen: Value,
    times: Times,
    /// Whether anything was drawn here since the last edit went out. Nothing is sent otherwise: two
    /// versions that each spell one thing their own way would answer each other for ever.
    drawn: bool,
    /// The agent that drew some of it, whose name it goes out under.
    by: Option<String>,
    /// Whether the library was changed from here since it was last looked at.
    changed: bool,
    /// Whether `written.json` and `agreed.json` say what `times` and `saved` do.
    noted: bool,
    filed: bool,
}

fn now() -> i64 { design_db::now_ms() }

/// A canvas as everyone's copy spells it, without the bytes of its pictures. `before` is an earlier state.
pub fn tree(document: &Document, beside: &Beside, shown: &HashSet<String>, me: &Me, before: &Value) -> Value {
    let mut comments = serde_json::to_value(&beside.threads).unwrap_or_default();
    me.outgoing(&mut comments, before);
    let pictures: Map<String, Value> = beside.threads.iter().flat_map(|t| &t.messages).flat_map(|m| &m.pictures)
        .map(|(id, ..)| (id.clone(), json!({}))).collect();
    let assets: Map<String, Value> = beside.assets.iter().filter(|a| shown.contains(&a.id))
        .map(|a| (a.id.clone(), json!({ "name": a.name, "type": a.media_type }))).collect();
    let grids: BTreeMap<_, _> = beside.grids.iter().filter(|(_, g)| !g.is_empty()).collect();
    let mut state = json!({
        "document": file::portable(document), "comments": comments, "assets": assets, "pictures": pictures,
        "grids": serde_json::to_value(grids).unwrap_or_default(),
    });
    plain(&mut state);
    spelled(&mut state);
    state
}

/// A state with the maps the library leaves out while they are empty. Two people who each put the first thing
/// in one would otherwise replace each other's. The service does the same (`whole` in `canvasShape.mjs`).
fn spelled(state: &mut Value) {
    fn give<'a>(map: Option<&'a mut Value>, name: &str, empty: Value) -> Option<&'a mut Value> {
        let held = map?.as_object_mut()?.entry(name).or_insert(Value::Null);
        if held.is_null() { *held = empty; }
        Some(held)
    }
    give(give(state.get_mut("document"), "metadata", json!({})), "layerStates", json!({}));
    for one in state["document"].get_mut("instances").and_then(Value::as_object_mut).into_iter().flat_map(Map::values_mut) { give(Some(one), "props", json!({})); }
    let threads = state.get_mut("comments").and_then(Value::as_array_mut).into_iter().flatten();
    for message in threads.filter_map(|t| t.get_mut("messages")?.as_array_mut()).flatten() {
        for name in ["agreements", "pictures"] { give(Some(&mut *message), name, json!([])); }
    }
}

/// Numbers as the service writes them, which knows no difference between 2 and 2.0.
fn plain(value: &mut Value) {
    match value {
        Value::Number(number) => if let Some(whole) = number.as_f64().filter(|n| number.is_f64() && n.fract() == 0.0 && n.abs() < 9e15) { *value = (whole as i64).into(); },
        Value::Array(list) => list.iter_mut().for_each(plain),
        Value::Object(map) => map.values_mut().for_each(plain),
        _ => {}
    }
}

fn messages(state: &Value) -> impl Iterator<Item = &Value> {
    state["comments"].as_array().into_iter().flatten().filter_map(|t| t["messages"].as_array()).flatten()
}

fn authors(comments: &mut Value, name: impl Fn(&str, &str) -> String) {
    for message in comments.as_array_mut().into_iter().flatten().filter_map(|t| t.get_mut("messages")?.as_array_mut()).flatten() {
        let id = message["id"].as_str().unwrap_or_default().to_owned();
        if let Some(author) = message.get("author").and_then(Value::as_str).map(|author| name(&id, author)) { message["author"] = author.into(); }
        for author in message.get_mut("agreements").and_then(Value::as_array_mut).into_iter().flatten() {
            if let Some(known) = author.as_str().map(|author| name(&id, author)) { *author = known.into(); }
        }
    }
}

/// Takes the bytes out of one entry of `assets` or `pictures`.
fn unpack(part: &str, id: &str, value: &mut Value, files: &mut Files) {
    let Some(map) = value.as_object_mut() else { return };
    let mut data = |name: &str| map.remove(name).and_then(|v| b64::decode(v.as_str()?));
    if part == "pictures" {
        if let Some(png) = data("png") { files.pictures.push((id.to_owned(), (png, data("thumbnail").unwrap_or_default()))); }
    } else if let Some(bytes) = data("data") {
        let field = |name: &str| map.get(name).and_then(Value::as_str).unwrap_or_default().to_owned();
        files.assets.push((id.to_owned(), file::Asset { name: field("name"), media_type: field("type"), bytes }));
    }
}

/// A whole canvas from the service, as its state, its bytes and its times.
pub fn take_apart(mut body: Value) -> (Value, Files, Times) {
    let mut files = Files::default();
    for part in ["assets", "pictures"] {
        for (id, item) in body.get_mut(part).and_then(Value::as_object_mut).into_iter().flatten() { unpack(part, id, item, &mut files); }
    }
    let times = body.get_mut("written").map(Value::take).and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default();
    let mut part = |name: &str, or: Value| body.get_mut(name).map(Value::take).filter(|v| !v.is_null()).unwrap_or(or);
    let mut state = json!({
        "document": part("document", json!({})), "comments": part("comments", json!([])), "grids": part("grids", json!({})),
        "assets": part("assets", json!({})), "pictures": part("pictures", json!({})),
    });
    spelled(&mut state);
    (state, files, times)
}

fn place(op: &Op) -> Option<(&str, &str)> {
    match op.path() { [part, id] if part == "assets" || part == "pictures" => Some((part, id)), _ => None }
}

/// The same for an edit.
fn split(ops: &mut [Op]) -> Files {
    let mut files = Files::default();
    for op in ops {
        let Some((part, id)) = place(op).map(|(part, id)| (part.to_owned(), id.to_owned())) else { continue };
        if let Op::Set(_, _, value) = op { unpack(&part, &id, value, &mut files); }
    }
    files
}

/// Gives an edit the bytes of the pictures it brings.
fn fill(db: &Db, design: &str, beside: &Beside, ops: &mut [Op]) -> Result<(), String> {
    let text = |e: design_db::DbError| e.to_string();
    for op in ops {
        let Some((part, id)) = place(op).map(|(part, id)| (part.to_owned(), id.to_owned())) else { continue };
        let Op::Set(_, _, value) = op else { continue };
        if part == "assets" {
            let (_, bytes) = db.asset_bytes(&id).map_err(text)?.ok_or("A picture on this canvas is missing.")?;
            value["data"] = b64::encode(&bytes).into();
        } else if let Some(thread) = beside.threads.iter().find(|t| t.messages.iter().any(|m| m.pictures.iter().any(|p| p.0 == id))) {
            let read = |size| db.comment_image(design, &thread.id, &id, size).map(|b| b64::encode(&b)).map_err(text);
            *value = json!({ "png": read(design_db::comments::ImageSize::Full)?, "thumbnail": read(design_db::comments::ImageSize::Thumbnail)? });
        }
    }
    Ok(())
}

/// The document in a state. Parts that no longer fit each other after two people's edits give way
/// rather than keep the whole canvas from opening.
fn document(state: &Value, id: &str, name: &str) -> Result<Document, String> {
    let mut value = state["document"].clone();
    let map = value.as_object_mut().ok_or("This canvas could not be read.")?;
    map.insert("id".into(), id.into());
    map.insert("name".into(), name.into());
    let parse = |value: &Value| Document::parse(value.to_string());
    let mut doc = match parse(&value) {
        Ok(doc) => doc,
        Err(design_model::ParseError::Component(_)) => unlink(value, parse)?,
        Err(why) => return Err(why.to_string()),
    };
    doc.sync_orders();
    Ok(doc)
}

/// Lets go of the code behind components until the rest fits: first of one, then of all.
fn unlink(value: Value, parse: impl Fn(&Value) -> Result<Document, design_model::ParseError>) -> Result<Document, String> {
    let keys = |part: &str| value.get(part).and_then(Value::as_object).map(|m| m.keys().cloned().collect::<Vec<_>>()).unwrap_or_default();
    let drop_one = |value: &mut Value, part: &str, id: &str, field: &str| { value[part][id].as_object_mut().map(|m| m.remove(field)); };
    for (part, field) in [("components", "program"), ("instances", "source")] {
        for id in keys(part) {
            let mut without = value.clone();
            drop_one(&mut without, part, &id, field);
            if let Ok(doc) = parse(&without) { return Ok(doc); }
        }
    }
    let mut without = value.clone();
    for (part, field) in [("components", "program"), ("instances", "source")] { for id in keys(part) { drop_one(&mut without, part, &id, field); } }
    parse(&without).map_err(|e| e.to_string())
}

/// A layer that outlived the frame around it brings that frame back.
fn revive(joined: &mut Value, sides: [&Value; 2]) {
    let node = |state: &Value, id: &str| state["document"]["nodes"].get(id).cloned();
    let Some(nodes) = joined["document"]["nodes"].as_object_mut() else { return };
    let parent = |node: &Value| node["parentId"].as_str().map(str::to_owned);
    let mut wanted: Vec<String> = nodes.values().filter_map(parent).filter(|id| !nodes.contains_key(id)).collect();
    while let Some(id) = wanted.pop() {
        if nodes.contains_key(&id) { continue; }
        let Some(back) = sides.iter().find_map(|side| node(side, &id)) else { continue };
        wanted.extend(parent(&back));
        nodes.insert(id, back);
    }
}

fn read<T: for<'a> Deserialize<'a>>(path: &Path) -> Option<T> { serde_json::from_slice(&std::fs::read(path).ok()?).ok() }

fn write(path: &Path, value: &impl Serialize) -> Result<(), String> {
    let fail = |e: std::io::Error| format!("Carbon could not keep this canvas's state ({e}).");
    let part = path.with_extension("part");
    std::fs::write(&part, serde_json::to_vec(value).unwrap_or_default()).and_then(|()| std::fs::rename(&part, path)).map_err(fail)
}

/// The canvas beside this without what was drawn here, when it was last worked on. One that cannot be read is
/// empty, so that everything here passes for drawn here and nothing is lost.
pub fn agreed(home: &Path) -> Option<Value> {
    let file = home.join("agreed.json");
    file.exists().then(|| read(&file).unwrap_or_else(|| json!({})))
}

/// What a change to the library came from, for what it is allowed to do.
pub struct Around<'a> { pub db: &'a Db, pub id: &'a str, pub name: &'a str, pub beside: &'a Beside }

impl Live {
    /// The live side of the canvas in the folder `home`, whose library holds `state` now.
    pub fn open(home: &Path, me: Me, state: Value) -> Result<Live, String> {
        // Without one, this copy was just made from what the service holds.
        let saved = match agreed(home) { Some(saved) => saved, None => { write(&home.join("agreed.json"), &state)?; state.clone() } };
        Ok(Live {
            drawn: state != saved, changed: false, home: home.to_owned(), me, agreed: saved.clone(), saved, seq: 0, since: Vec::new(), sent: None, count: 0, joined: false,
            refused: None, by: None, seen: state, times: read(&home.join("written.json")).unwrap_or_default(), noted: true, filed: true,
        })
    }

    /// The library's canvas as everyone's copy spells it.
    pub fn spell(&self, document: &Document, beside: &Beside, shown: &HashSet<String>) -> Value { tree(document, beside, shown, &self.me, &self.seen) }

    /// Looks at the library's canvas, and notes when what changed in it was drawn.
    pub fn look(&mut self, state: Value, agent: Option<&str>) {
        let ops = patch::diff(&self.seen, &state);
        if ops.is_empty() { return; }
        patch::stamp(&mut self.times, &ops, now());
        self.seen = state;
        (self.noted, self.drawn) = (false, true);
        if agent.is_some() { self.by = agent.map(str::to_owned); }
    }

    /// Whether the library was changed by what just came in.
    pub fn changed(&self) -> bool { self.changed }

    /// What the library made of that, which is nothing that was drawn here.
    pub fn took(&mut self, state: Value) { (self.seen, self.changed) = (state, false); }

    /// Nothing can go out before the answer to the last edit, which looks at the library again.
    pub fn busy(&self) -> bool { self.joined && self.sent.is_some() }

    /// Writes down what the next open starts from. Only once the canvas's file holds as much: what
    /// the file lacks of `saved` would pass for something deleted here.
    pub fn keep(&mut self) -> Result<(), String> {
        if !self.filed { write(&self.home.join("agreed.json"), &self.elsewhere())?; self.filed = true; }
        if !self.noted { write(&self.home.join("written.json"), &self.times)?; self.noted = true; }
        Ok(())
    }

    /// The canvas as far as it was not drawn here. What others did counts before it is written down, or somebody
    /// who comes back later would bring back what they have deleted since.
    fn elsewhere(&self) -> Value {
        let mut state = self.saved.clone();
        for passed in self.since.iter().filter(|p| !p.own) { patch::apply(&mut state, &passed.ops); }
        state
    }

    /// Whether anything here is not written down by the service.
    pub fn waits(&self) -> bool { self.drawn || self.sent.is_some() || self.refused.is_some() || !self.since.is_empty() }

    /// The next edit to send, if there is one and none is on its way.
    pub fn next(&mut self, around: &Around) -> Result<Option<Value>, String> {
        if !self.joined || self.sent.is_some() || !self.drawn { return Ok(None); }
        let ops = patch::diff(&self.agreed, &self.seen);
        if self.refused.as_ref() == Some(&ops) { return Ok(None); }
        if ops.is_empty() {
            (self.drawn, self.by) = (false, None);
            if !self.times.is_empty() { self.times.clear(); self.noted = false; }
            return Ok(None);
        }
        let mut full = ops.clone();
        fill(around.db, around.id, around.beside, &mut full)?;
        let at = now();
        let late: HashMap<&String, &i64> = self.times.iter().filter(|(_, time)| **time < at - LATE).collect();
        self.count += 1;
        let mut edit = json!({ "count": self.count, "ops": full });
        if !late.is_empty() { edit["late"] = json!(late); edit["now"] = at.into(); }
        let by = self.by.take();
        if let Some(agent) = &by { edit["agent"] = agent.as_str().into(); }
        self.sent = Some(Sent { count: self.count, ops, at, by });
        (self.refused, self.drawn) = (None, false);
        Ok(Some(edit))
    }

    /// Takes the service's answer to the last edit: it landed as number `seq`, with what had to be put right.
    pub fn ack(&mut self, around: &Around, seq: u64, count: u64, fix: Vec<Op>) -> Result<(), String> {
        let Some(sent) = self.sent.as_ref().filter(|sent| sent.count == count) else { return Ok(()) };
        self.follows(seq)?;
        let (mut ops, at) = (sent.ops.clone(), sent.at);
        let mut agreed = self.agreed.clone();
        patch::apply(&mut agreed, &ops);
        if !fix.is_empty() {
            let base = agreed.clone();
            patch::apply(&mut agreed, &fix);
            self.bring(around, &base, agreed.clone(), Files::default())?;
        }
        ops.extend(fix);
        self.times.retain(|_, time| *time > at);
        (self.sent, self.noted) = (None, false);
        self.move_on(agreed, Passed { seq, ops, own: true });
        Ok(())
    }

    /// Takes somebody else's edit.
    pub fn edit(&mut self, around: &Around, mut edit: Edit) -> Result<(), String> {
        if edit.seq <= self.seq { return Ok(()); }
        self.follows(edit.seq)?;
        let files = split(&mut edit.ops);
        let mut agreed = self.agreed.clone();
        patch::apply(&mut agreed, &edit.ops);
        let base = std::mem::take(&mut self.agreed);
        let brought = self.bring(around, &base, agreed.clone(), files);
        self.agreed = base;
        brought?;
        self.move_on(agreed, Passed { seq: edit.seq, ops: edit.ops, own: false });
        Ok(())
    }

    /// Only once the library has it: a canvas it could not take in must not pass for one it changed.
    fn move_on(&mut self, agreed: Value, passed: Passed) {
        (self.agreed, self.seq) = (agreed, passed.seq);
        self.filed &= passed.own;
        self.since.push(passed);
    }

    fn follows(&self, seq: u64) -> Result<(), String> {
        if seq == self.seq + 1 { Ok(()) } else { Err("An edit is missing.".into()) }
    }

    /// Back in the same room after a break, with what it missed. All of it comes in at once, since each time
    /// the whole canvas is read. The service has written down everything up to `saved`.
    pub fn resume(&mut self, around: &Around, seat: &str, edits: Vec<Edit>, saved: u64) -> Result<(), String> {
        let (mut base, mut agreed) = (self.agreed.clone(), self.agreed.clone());
        let (mut files, mut missed, mut seq, mut settled) = (Files::default(), Vec::new(), self.seq, None);
        for mut edit in edits {
            if edit.seq <= seq { continue; }
            if edit.seq != seq + 1 { return Err("An edit is missing.".into()); }
            seq = edit.seq;
            let brought = split(&mut edit.ops);
            // Its own, taken while the answer was lost.
            let own = self.sent.as_ref().filter(|sent| edit.from.as_deref() == Some(seat) && edit.count == sent.count);
            match own {
                Some(sent) => { patch::apply(&mut base, &sent.ops); settled = Some(sent.at); }
                None => { files.assets.extend(brought.assets); files.pictures.extend(brought.pictures); }
            }
            patch::apply(&mut agreed, &edit.ops);
            missed.push(Passed { seq, own: own.is_some(), ops: edit.ops });
        }
        if !missed.is_empty() { self.bring(around, &base, agreed.clone(), files)?; }
        for passed in missed { self.move_on(Value::Null, passed); }
        self.agreed = agreed;
        if let Some(at) = settled {
            self.times.retain(|_, time| *time > at);
            (self.sent, self.noted) = (None, false);
        }
        self.unsend();
        // Sent again as it is: nobody has refused it.
        (self.refused, self.joined) = (None, true);
        self.saved(saved);
        Ok(())
    }

    /// Joins what is here with the whole canvas from the service. Where both changed one thing, what was
    /// drawn last stays. Answers whose work that left out.
    pub fn meet(&mut self, around: &Around, body: Value, seq: u64, their_now: i64) -> Result<patch::Lost, String> {
        let (theirs, files, written) = take_apart(body);
        let ahead = their_now - now();
        let mine: Times = self.times.iter().map(|(key, time)| (key.clone(), time + ahead)).collect();
        let (mut joined, lost) = patch::join_latest(&self.elsewhere(), &self.seen, &theirs, &Sides { mine: &mine, theirs: &written });
        revive(&mut joined, [&theirs, &self.seen]);
        patch::repair(&mut joined, &Vec::new());
        if joined != self.seen || !files.is_empty() { self.put(around, joined, files)?; }
        (self.agreed, self.saved, self.seq) = (theirs.clone(), theirs, seq);
        self.since.clear();
        self.drawn = self.agreed != self.seen;
        (self.sent, self.refused, self.filed) = (None, None, false);
        self.joined = true;
        Ok(lost)
    }

    /// The service has written down everything up to `seq`.
    pub fn saved(&mut self, seq: u64) {
        let after = self.since.partition_point(|passed| passed.seq <= seq);
        for passed in self.since.drain(..after) { patch::apply(&mut self.saved, &passed.ops); self.filed = false; }
    }

    /// The service would not take the last edit.
    pub fn refuse(&mut self) {
        self.unsend();
        self.joined = false;
    }

    /// What was sent counts as drawn and not sent.
    fn unsend(&mut self) {
        let Some(sent) = self.sent.take() else { return };
        self.drawn = true;
        if self.by.is_none() { self.by = sent.by; }
        self.refused = Some(sent.ops);
    }

    /// The connection is gone. An edit still on its way is settled when it is back.
    pub fn apart(&mut self) { self.joined = false; }

    /// Moves the library from `base` to `next`, and puts what was drawn here since `base` on top.
    fn bring(&mut self, around: &Around, base: &Value, next: Value, files: Files) -> Result<(), String> {
        let mine = patch::diff(base, &self.seen);
        let mut state = next;
        if !mine.is_empty() {
            let stood = patch::places(&state, &mine);
            patch::apply(&mut state, &mine);
            patch::repair(&mut state, &stood);
        }
        if state == self.seen && files.is_empty() { return Ok(()); }
        self.put(around, state, files)
    }

    fn put(&mut self, Around { db, id, name, .. }: &Around, state: Value, files: Files) -> Result<(), String> {
        let text = |e: design_db::DbError| e.to_string();
        for (asset, held) in &files.assets { db.keep_asset(id, asset, &held.name, &held.media_type, &held.bytes).map_err(text)?; }
        if ["comments", "grids"].iter().any(|part| state[part] != self.seen[part]) {
            let what = |e: serde_json::Error| format!("The canvas's comments could not be read ({e}).");
            let mut comments = state["comments"].clone();
            self.me.incoming(&mut comments);
            let next = Beside { threads: serde_json::from_value(comments).map_err(what)?, grids: serde_json::from_value(state["grids"].clone()).map_err(what)?, assets: db.beside(id).map_err(text)?.assets };
            db.take_beside(id, &next).map_err(text)?;
        }
        for (picture, (png, small)) in &files.pictures { db.keep_picture(picture, png, small).map_err(text)?; }
        if state["document"] != self.seen["document"] { db.take_document(id, document(&state, id, name)?).map_err(text)?; }
        (self.seen, self.changed) = (state, true);
        Ok(())
    }

    /// The pictures on the canvas everybody agrees on.
    pub fn assets(&self) -> HashSet<String> { self.agreed["assets"].as_object().into_iter().flat_map(Map::keys).cloned().collect() }
}
