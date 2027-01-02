//! One open canvas: a library of its own that Design's editor and tools work on, kept equal to its
//! file. The file is what lasts; the library is built from it at every open and thrown away after.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use serde_json::{Value, json};
use design_db::Db;
use design_db::comments::ImageSize;
use design_db::remote::{AssetInfo, Beside};
use design_model::Document;
use design_server::{Agents, web::Web};

use crate::file::{self, Asset, Contents, Unread};
use crate::live::{self, Around, Edit, Live, Me};
use crate::patch::{Lost, Op};
use crate::ports::Port;

/// How long edits rest before they are written, so a drag is one write.
const REST: Duration = Duration::from_millis(250);
/// The longest they wait while more keep coming.
const LONGEST: Duration = Duration::from_millis(1500);
const LOOK: Duration = Duration::from_millis(500);
/// How long an edit gathers others before people who have the canvas open get it.
const TOGETHER: Duration = Duration::from_millis(25);
/// Two writes this close can carry one time: Linux counts in 4ms steps, a USB stick in 2s ones.
const FRESH: Duration = Duration::from_millis(2500);

pub type Say = Arc<dyn Fn(Value) + Send + Sync>;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> { mutex.lock().unwrap_or_else(PoisonError::into_inner) }

/// What tells one state of a file from another without reading it.
#[derive(Clone, Copy, PartialEq)]
struct Stamp(SystemTime, u64);

impl Stamp {
    fn of(path: &Path) -> Option<Stamp> { Stamp::read(&std::fs::metadata(path).ok()?) }

    fn read(meta: &std::fs::Metadata) -> Option<Stamp> { Some(Stamp(meta.modified().ok()?, meta.len())) }

    /// Whether a later write is sure to carry another time.
    fn settled(self) -> bool { self.0.elapsed().map_or(true, |age| age > FRESH) }
}

fn digest(bytes: &[u8]) -> u64 {
    use std::hash::Hasher;
    let mut hasher = std::hash::DefaultHasher::new();
    hasher.write(bytes);
    hasher.finish()
}

/// Whether the file is still the one stamped, by its contents too while `fresh` holds their digest.
fn unmoved(path: &Path, stamp: Stamp, fresh: Option<u64>) -> bool {
    Stamp::of(path) == Some(stamp) && fresh.is_none_or(|known| std::fs::read(path).is_ok_and(|bytes| digest(&bytes) == known))
}

/// The library as it was when it last equalled the file.
struct Synced {
    revision: i64,
    assets: i64,
    document: Arc<Document>,
    beside: Beside,
}

struct State {
    synced: Synced,
    stamp: Option<Stamp>,
    /// The digest of the file's bytes, until its stamp alone can be trusted.
    fresh: Option<u64>,
    /// Pictures some layer has used. One that was never used was uploaded for later and is kept.
    used: HashSet<String>,
    /// The bytes of a converted file, copied aside before the first write replaces them.
    original: Option<Vec<u8>>,
    error: Option<String>,
    /// A canvas shared in a workspace has one.
    live: Option<Live>,
}

/// An answer from the service, or word of the connection to it.
#[derive(serde::Deserialize)]
#[serde(tag = "t", rename_all = "camelCase")]
pub enum Heard {
    /// The whole canvas, on the way in.
    Meet { body: Value, seq: u64, now: i64 },
    /// Or what was missed, back in the same room.
    Resume { seat: String, edits: Vec<Edit>, #[serde(default)] saved: u64 },
    Edit { #[serde(flatten)] edit: Edit },
    Ack { seq: u64, count: u64, #[serde(default)] fix: Vec<Op> },
    Saved { seq: u64 },
    Refused,
    Apart,
}

pub struct Canvas {
    pub path: PathBuf,
    pub id: String,
    pub port: u16,
    pub token: String,
    db_path: PathBuf,
    kept: PathBuf,
    web: Web,
    agents: Agents,
    state: Mutex<State>,
    db: Mutex<Db>,
    closed: AtomicBool,
    touched: AtomicI64,
    /// The agent at work, whose edits go out under its name.
    agent: Mutex<Option<String>>,
    say: Say,
    _port: Port,
    _home: tempfile::TempDir,
}

/// Fills the library with a file's contents. Pictures already there stay for undo.
fn take(db: &Db, id: &str, contents: Contents) -> Result<(), String> {
    let text = |e: design_db::DbError| e.to_string();
    for (asset, held) in &contents.assets { db.keep_asset(id, asset, &held.name, &held.media_type, &held.bytes).map_err(text)?; }
    let mut beside = contents.beside;
    beside.assets = db.beside(id).map_err(text)?.assets;
    db.take_beside(id, &beside).map_err(text)?;
    for (picture, (png, small)) in &contents.pictures { db.keep_picture(picture, png, small).map_err(text)?; }
    db.take_document(id, contents.document).map_err(text)?;
    Ok(())
}

fn synced(db: &Db, id: &str) -> Result<Synced, String> {
    let text = |e: design_db::DbError| e.to_string();
    let assets = db.asset_stamp().map_err(text)?;
    let (revision, document) = db.live_document(id).map_err(text)?;
    Ok(Synced { revision, assets, document, beside: db.beside(id).map_err(text)? })
}

/// The pictures that belong to the canvas: those drawn, and those uploaded for later.
fn shown(now: &Synced, used: &HashSet<String>) -> HashSet<String> {
    let drawn: HashSet<String> = self::used(&now.document).collect();
    now.beside.assets.iter().map(|a| &a.id).filter(|id| !used.contains(*id) || drawn.contains(*id)).cloned().collect()
}

fn used(document: &Document) -> impl Iterator<Item = String> { design_model::assets::references(document).into_iter().map(|id| id.into_owned()) }

/// A library holding one canvas's file.
struct Library {
    id: String,
    db: Db,
    db_path: PathBuf,
    folder: tempfile::TempDir,
    digest: u64,
    /// The file's bytes, where it was converted to be read.
    original: Option<Vec<u8>>,
}

impl Library {
    fn of(path: &Path, home: &Path, converted: Option<Value>, shared: Option<&Me>) -> Result<Library, Unread> {
        let name = name_of(path);
        let id = design_model::new_id("canvas");
        let bytes = std::fs::read(path).map_err(|e| format!("{name} could not be read ({e})."))?;
        let digest = digest(&bytes);
        let (mut contents, original) = match (file::read(&bytes, &id, &name), converted) {
            (Err(Unread::Legacy), Some(converted)) => (file::parse(converted, &id, &name)?, Some(bytes)),
            (read, _) => (read?, None),
        };
        if let Some(me) = shared { me.own(&mut contents.beside); }
        let open = home.join("open");
        let folder = std::fs::create_dir_all(&open)
            .and_then(|()| tempfile::Builder::new().prefix("canvas-").tempdir_in(&open))
            .map_err(|e| format!("Carbon's data folder could not be written ({e})."))?;
        let db_path = folder.path().join("design.db");
        let fail = |e: design_db::DbError| Unread::Broken(e.to_string());
        let db = Db::open(&db_path).map_err(fail)?;
        db.seed(&id, &contents.document).map_err(fail)?;
        take(&db, &id, contents)?;
        Ok(Library { id, db, db_path, folder, digest, original })
    }
}

/// Draws a canvas's file small, for a list, into `to`. An empty picture is a canvas that shows nothing.
pub fn thumbnail(path: &Path, home: &Path, converted: Option<Value>, to: &Path) -> Result<(), Unread> {
    let library = Library::of(path, home, converted, None)?;
    let png = design_server::web::thumbnail(&library.db_path, &library.id)?;
    std::fs::write(to, png).map_err(|e| format!("The picture could not be written ({e}).").into())
}

impl Canvas {
    /// Opens the canvas at `path`. A file from before Design needs `converted`, and stays as it is
    /// until the first edit.
    pub fn open(path: &Path, home: &Path, converted: Option<Value>, shared: Option<Me>, say: Say) -> Result<Arc<Canvas>, Unread> {
        let stamp = Stamp::of(path);
        let Library { id, db, db_path, folder, digest, original } = Library::of(path, home, converted, shared.as_ref())?;
        let state = synced(&db, &id)?;
        let used: HashSet<String> = used(&state.document).collect();
        let live = shared.map(|me| {
            let home = path.parent().unwrap_or(Path::new("."));
            let now = live::tree(&state.document, &state.beside, &shown(&state, &used), &me, &live::agreed(home).unwrap_or_default());
            Live::open(home, me, now)
        }).transpose()?;
        let (port, web) = Port::claim(home, |port| Web::start(&db_path, format!("127.0.0.1:{port}"), port))?;
        let token = web.embed()?;
        let canvas = Arc::new(Canvas {
            path: path.into(),
            id,
            port: port.number,
            token,
            agents: Agents::new(db_path.clone()),
            db_path,
            kept: home.to_owned(),
            web,
            state: Mutex::new(State { used, synced: state, stamp, fresh: Some(digest), original, error: None, live }),
            db: Mutex::new(db),
            closed: AtomicBool::new(false),
            touched: AtomicI64::new(design_db::now_ms()),
            agent: Mutex::default(),
            say,
            _port: port,
            _home: folder,
        });
        let following = canvas.clone();
        std::thread::Builder::new().name("canvas-file".into()).spawn(move || following.follow())
            .map_err(|e| format!("The canvas could not be opened ({e})."))?;
        if lock(&canvas.state).live.is_some() {
            let sending = canvas.clone();
            std::thread::Builder::new().name("canvas-live".into()).spawn(move || sending.send())
                .map_err(|e| format!("The canvas could not be opened ({e})."))?;
        }
        Ok(canvas)
    }

    /// Sends what is drawn here on to the others, as it is drawn.
    fn send(&self) {
        let Ok(db) = Db::open_worker(&self.db_path) else { return };
        let mut sent = None;
        while !self.closed.load(Ordering::Acquire) {
            let seen = db.edit_generation();
            if sent != Some(seen) {
                match self.push(&db, &mut lock(&self.state)) {
                    Ok(()) => sent = Some(seen),
                    Err(why) => eprintln!("[carbon-canvas] {}: {why}", self.path.display()),
                }
            }
            db.wait_for_edit(seen, LOOK);
            std::thread::sleep(TOGETHER);
        }
    }

    /// Runs `work` on the live side once it has seen the library as it is now.
    fn with_live<T>(&self, db: &Db, state: &mut State, work: impl FnOnce(&mut Live, &Around) -> Result<T, String>) -> Result<T, String> {
        let State { live, used, .. } = state;
        let live = live.as_mut().ok_or("This canvas is not shared.")?;
        let now = synced(db, &self.id)?;
        used.extend(self::used(&now.document));
        live.look(live.spell(&now.document, &now.beside, &shown(&now, used)), lock(&self.agent).as_deref());
        let before = live.assets();
        let done = work(live, &Around { db, id: &self.id, name: &now.document.name, beside: &now.beside })?;
        // A picture another copy let go of is let go of here, and one it brought is kept, drawn yet or not.
        let after = live.assets();
        used.extend(before.difference(&after).cloned());
        for id in after.difference(&before) { used.remove(id); }
        if live.changed() {
            let now = synced(db, &self.id)?;
            live.took(live.spell(&now.document, &now.beside, &shown(&now, used)));
        }
        Ok(done)
    }

    fn push(&self, db: &Db, state: &mut State) -> Result<(), String> {
        if state.live.as_ref().is_none_or(Live::busy) { return Ok(()); }
        if let Some(mut edit) = self.with_live(db, state, |live, around| live.next(around))? {
            edit["event"] = "edit".into();
            edit["path"] = json!(self.path);
            (self.say)(edit);
        }
        Ok(())
    }

    /// Takes what the service says of a shared canvas. After an error nothing goes out until the
    /// whole canvas has come in again, since the library may not hold what was agreed on.
    pub fn hear(&self, heard: Heard) -> Result<(), String> {
        let db = lock(&self.db);
        let mut state = lock(&self.state);
        self.take_in(&db, &mut state, heard).inspect_err(|_| if let Some(live) = &mut state.live { live.apart(); })
    }

    fn take_in(&self, db: &Db, state: &mut State, heard: Heard) -> Result<(), String> {
        let live = state.live.as_mut().ok_or("This canvas is not shared.")?;
        match heard {
            Heard::Saved { seq } => { live.saved(seq); return Ok(()); }
            Heard::Apart => { live.apart(); return Ok(()); }
            Heard::Refused => { live.refuse(); return Ok(()); }
            Heard::Ack { seq, count, fix } if fix.is_empty() => self.with_live(db, state, |live, around| live.ack(around, seq, count, fix))?,
            // An edit made between reading the library and changing it would be lost.
            Heard::Meet { body, seq, now } => {
                let theirs = json!({ "version": file::VERSION, "editor": "design" });
                let theirs: Value = theirs.as_object().into_iter().chain(body.as_object()).flatten().filter(|(k, _)| *k != "written").map(|(k, v)| (k.clone(), v.clone())).collect::<serde_json::Map<_, _>>().into();
                let (mine, lost) = db.alone(&self.id, || {
                    let mine = synced(db, &self.id)?;
                    Ok((mine, self.with_live(db, state, |live, around| live.meet(around, body, seq, now))?))
                })?;
                self.keep_lost(db, state, lost, &mine, &theirs)?;
            }
            heard => db.alone(&self.id, || self.with_live(db, state, |live, around| match heard {
                Heard::Resume { seat, edits, saved } => live.resume(around, &seat, edits, saved),
                Heard::Edit { edit } => live.edit(around, edit),
                Heard::Ack { seq, count, fix } => live.ack(around, seq, count, fix),
                _ => Ok(()),
            }))?,
        }
        self.push(db, state)
    }

    /// Two people changed one thing while apart and only the later one shows, so the other canvas is kept.
    fn keep_lost(&self, db: &Db, state: &State, lost: Lost, mine: &Synced, theirs: &Value) -> Result<(), String> {
        if lost.mine {
            let text = self.contents(db, mine, &state.used).map(|contents| file::write(&contents));
            // A picture in a comment that is gone by now keeps nobody from the rest.
            if let Ok(text) = text { self.set_aside(text.as_bytes(), "conflicts")?; }
        }
        if lost.theirs { self.set_aside(theirs.to_string().as_bytes(), "conflicts")?; }
        Ok(())
    }

    /// Whether anything drawn here is not written down by the service.
    pub fn waits(&self) -> Result<bool, String> {
        let db = lock(&self.db);
        self.with_live(&db, &mut lock(&self.state), |live, _| Ok(live.waits()))
    }

    pub fn touch(&self) { self.touched.store(design_db::now_ms(), Ordering::Relaxed); }

    /// How long nobody has looked at it or worked on it.
    pub fn idle(&self) -> Duration {
        if self.web.watched() { self.touch(); }
        Duration::from_millis(design_db::now_ms().saturating_sub(self.touched.load(Ordering::Relaxed)).max(0) as u64)
    }

    /// Writes what is not in the file yet and stops following it.
    pub fn close(&self) -> Result<(), String> {
        // Notes when the last edits were drawn. One that cannot be read is no reason to stay open.
        let _ = self.waits();
        let saved = self.flush();
        self.closed.store(true, Ordering::Release);
        saved
    }

    /// Both ways at once: what changed in the file comes in, then what changed here goes out.
    pub fn flush(&self) -> Result<(), String> {
        let db = lock(&self.db);
        let mut state = lock(&self.state);
        // The file can change again between the two. A tool that keeps rewriting it is left to `follow`.
        let mut written = false;
        for _ in 0..10 {
            self.read_file(&db, &mut state)?;
            written = self.write_file(&db, &mut state)?;
            if written { break; }
        }
        if written && let Some(live) = &mut state.live { live.keep()?; }
        Ok(())
    }

    fn follow(&self) {
        let Ok(db) = Db::open_worker(&self.db_path) else { return };
        while !self.closed.load(Ordering::Acquire) {
            let seen = db.edit_generation();
            self.settle(&db, seen);
            let result = self.flush();
            let error = result.err();
            let mut state = lock(&self.state);
            if state.error != error {
                state.error.clone_from(&error);
                drop(state);
                (self.say)(json!({ "event": "trouble", "path": self.path, "error": error }));
            } else {
                drop(state);
            }
            db.wait_for_edit(seen, LOOK);
        }
    }

    /// Waits until edits pause.
    fn settle(&self, db: &Db, mut seen: u64) {
        if !lock(&self.state).synced.behind(db, &self.id) { return; }
        let began = Instant::now();
        while began.elapsed() < LONGEST {
            db.wait_for_edit(seen, REST);
            let now = db.edit_generation();
            if now == seen { return; }
            seen = now;
        }
    }

    fn read_file(&self, db: &Db, state: &mut State) -> Result<(), String> {
        // Gone, as while Git switches branches. It is not written back; it may return.
        let Some(found) = Stamp::of(&self.path) else { return Ok(()) };
        let settled = found.settled();
        if state.stamp == Some(found) && unmoved(&self.path, found, state.fresh) {
            if settled { state.fresh = None; }
            return Ok(());
        }
        let bytes = std::fs::read(&self.path).map_err(|e| e.to_string())?;
        let theirs = match file::read(&bytes, &self.id, &name_of(&self.path)) {
            Ok(contents) => contents,
            Err(Unread::Legacy) => {
                (self.say)(json!({ "event": "legacy", "path": self.path }));
                (state.stamp, state.fresh) = (Some(found), Some(digest(&bytes)));
                return Ok(());
            }
            Err(Unread::Broken(why)) => return Err(why),
        };
        // An edit made between reading the library and replacing it would be lost.
        state.synced = db.alone(&self.id, || self.take_file(db, state, &bytes, theirs))?;
        state.used.extend(used(&state.synced.document));
        (state.stamp, state.fresh) = (Some(found), Some(digest(&bytes)));
        state.original = None;
        (self.say)(json!({ "event": "changed", "path": self.path }));
        Ok(())
    }

    /// Brings the file's contents into the library, and answers what the two now have in common.
    fn take_file(&self, db: &Db, state: &State, bytes: &[u8], mut theirs: Contents) -> Result<Synced, String> {
        let ours = synced(db, &self.id)?;
        if state.synced.differs(&ours) {
            match file::merge(&state.synced.document, &ours.document, &theirs.document) {
                Some(joined) => {
                    theirs.document = joined;
                    theirs.beside = file::merge_beside(&state.synced.beside, &ours.beside, &theirs.beside);
                }
                None => self.set_aside(file::write(&self.contents(db, &ours, &state.used)?).as_bytes(), "conflicts")?,
            }
            let base = file::read(bytes, &self.id, &name_of(&self.path));
            take(db, &self.id, theirs)?;
            // Compared with the file as it is, so what was joined in from here is written next.
            let now = synced(db, &self.id)?;
            Ok(match base {
                Ok(base) => Synced { revision: -1, assets: now.assets, document: Arc::new(base.document), beside: base.beside },
                Err(_) => now,
            })
        } else {
            take(db, &self.id, theirs)?;
            synced(db, &self.id)
        }
    }

    /// False where the file changed meanwhile and has to be read first.
    fn write_file(&self, db: &Db, state: &mut State) -> Result<bool, String> {
        let now = synced(db, &self.id)?;
        let Some(expected) = state.stamp else { return Ok(true) };
        if !state.synced.differs(&now) || !self.path.exists() { return Ok(true); }
        state.used.extend(used(&now.document));
        let contents = self.contents(db, &now, &state.used)?;
        if let Some(original) = &state.original {
            self.set_aside(original, "originals")?;
        }
        let text = file::write(&contents);
        let written = replace(&self.path, text.as_bytes(), || unmoved(&self.path, expected, state.fresh))
            .map_err(|e| format!("{} could not be saved ({e}). Your edits are kept here until it can be.", name_of(&self.path)))?;
        let Some(stamp) = written else { return Ok(false) };
        state.original = None;
        (state.stamp, state.fresh) = (Some(stamp), Some(digest(text.as_bytes())));
        state.synced = now;
        (self.say)(json!({ "event": "saved", "path": self.path }));
        Ok(true)
    }

    fn contents(&self, db: &Db, now: &Synced, used: &HashSet<String>) -> Result<Contents, String> {
        let text = |e: design_db::DbError| e.to_string();
        let drawn: HashSet<String> = self::used(&now.document).collect();
        let mut assets = BTreeMap::new();
        for AssetInfo { id, name, .. } in &now.beside.assets {
            if used.contains(id) && !drawn.contains(id) { continue; }
            if let Some((media_type, bytes)) = db.asset_bytes(id).map_err(text)? {
                assets.insert(id.clone(), Asset { name: name.clone(), media_type, bytes });
            }
        }
        let mut pictures = BTreeMap::new();
        for thread in &now.beside.threads {
            for (id, ..) in thread.messages.iter().flat_map(|m| &m.pictures) {
                let read = |size| db.comment_image(&self.id, &thread.id, id, size).map_err(text);
                pictures.insert(id.clone(), (read(ImageSize::Full)?, read(ImageSize::Thumbnail)?));
            }
        }
        Ok(Contents { document: (*now.document).clone(), beside: now.beside.clone(), assets, pictures })
    }

    /// A copy in Carbon's own folder of a file that is about to change for good.
    fn set_aside(&self, bytes: &[u8], folder: &str) -> Result<(), String> {
        let dir = self.kept.join(folder);
        let file = dir.join(format!("{}-{}.canvas.json", name_of(&self.path), design_db::now_ms()));
        std::fs::create_dir_all(&dir).and_then(|()| std::fs::write(&file, bytes))
            .map_err(|e| format!("Carbon could not keep a copy of this canvas ({e}), so it was not saved."))
    }

    /// Runs an agent's tool. The canvas is the command's, never one the agent names.
    pub fn call(&self, session: &str, client: &str, name: &str, mut arguments: Value) -> Result<Value, String> {
        let op = arguments.get("op").and_then(Value::as_str).unwrap_or(name).to_owned();
        if REFUSED.contains(&op.as_str()) {
            return Err(format!("`{op}` is not available here. Use `carbon canvas list`, `create`, `rename` and `archive` for whole canvases."));
        }
        if Agents::takes(name, &arguments, "designId") {
            arguments.as_object_mut().ok_or("Pass the tool's fields as one JSON object.")?.insert("designId".into(), self.id.clone().into());
        }
        self.touch();
        *lock(&self.agent) = Some(client.to_owned());
        let answer = self.agents.call(session, client, name, arguments);
        // Looked at before the name goes, or its last edit would go out as the reader's own.
        let sent = {
            let (db, mut state) = (lock(&self.db), lock(&self.state));
            let seen = if state.live.is_some() { self.with_live(&db, &mut state, |_, _| Ok(())) } else { Ok(()) };
            seen.and_then(|()| self.push(&db, &mut state))
        };
        *lock(&self.agent) = None;
        self.touch();
        sent.and(answer)
    }
}

impl Synced {
    fn differs(&self, other: &Synced) -> bool {
        self.revision != other.revision && self.document != other.document
            || self.assets != other.assets && ids(&self.beside) != ids(&other.beside)
            || self.beside.threads != other.beside.threads
            || self.beside.grids != other.beside.grids
    }

    /// Whether the library may have moved on, without reading the document.
    fn behind(&self, db: &Db, id: &str) -> bool {
        db.revision(id).ok().flatten() != Some(self.revision) || db.beside(id).is_ok_and(|b| b != self.beside)
    }
}

fn ids(beside: &Beside) -> HashSet<&str> { beside.assets.iter().map(|a| a.id.as_str()).collect() }

/// Whether the copy of a shared canvas in this file, which nobody has open, holds work the service lacks.
pub fn waits(path: &Path, me: &Me) -> Result<bool, Unread> {
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    let Contents { document, mut beside, assets, .. } = file::read(&bytes, "canvas", "Canvas")?;
    beside.assets = assets.iter().map(|(id, a)| AssetInfo { id: id.clone(), name: a.name.clone(), media_type: a.media_type.clone(), size: 0 }).collect();
    let Some(agreed) = live::agreed(path.parent().unwrap_or(Path::new("."))) else { return Ok(false) };
    Ok(live::tree(&document, &beside, &assets.into_keys().collect(), me, &agreed) != agreed)
}

/// What only makes sense where Design keeps many designs, or its cloud. Carbon has a file for each.
const REFUSED: [&str; 9] = ["deleteDesign", "stopSharing", "shareDesign", "listShares", "createHandOffLink", "createDesign", "renameDesign", "openProject", "listDesigns"];

/// The agents' tools without the refused ones, whole tools and the operations inside a grouped one.
pub fn tools() -> Value {
    let mut tools = design_server::Agents::tools();
    let Some(list) = tools.as_array_mut() else { return tools };
    list.retain(|tool| !REFUSED.iter().any(|name| tool["name"] == *name));
    for tool in list {
        if let Some(ops) = tool["inputSchema"]["properties"]["op"]["enum"].as_array_mut() { ops.retain(|op| !REFUSED.iter().any(|name| op == name)); }
        if let Some(text) = tool["description"].as_str() {
            let kept: Vec<_> = text.lines().filter(|line| !REFUSED.iter().any(|name| line.starts_with(&format!("{name}(")))).collect();
            tool["description"] = kept.join("\n").into();
        }
    }
    tools
}

pub fn name_of(path: &Path) -> String {
    let file = path.file_name().unwrap_or_default().to_string_lossy();
    file.strip_suffix(".canvas.json").unwrap_or(&file).to_owned()
}

/// Puts the new contents in place whole, with the file's own permissions, and answers their stamp.
/// `None` where the file is not `unmoved`, which is left alone.
fn replace(path: &Path, bytes: &[u8], unmoved: impl Fn() -> bool) -> std::io::Result<Option<Stamp>> {
    use std::io::Write;
    // A canvas may be a link into another folder, which has to stay one.
    let path = path.canonicalize()?;
    let mut temp = tempfile::Builder::new().prefix(".carbon-canvas-").tempfile_in(path.parent().unwrap_or(Path::new(".")))?;
    temp.write_all(bytes)?;
    temp.as_file().set_permissions(std::fs::metadata(&path)?.permissions())?;
    temp.as_file().sync_all()?;
    // Read off the new file before it is in place: after, it could be someone else's.
    let stamp = Stamp::read(&temp.as_file().metadata()?);
    if !unmoved() { return Ok(None); }
    temp.persist(&path).map_err(|e| e.error)?;
    Ok(stamp)
}

#[cfg(test)]
mod tests {
    #[test]
    fn agents_are_never_offered_what_carbon_refuses() {
        let tools = super::tools();
        assert!(tools.as_array().unwrap().iter().any(|tool| tool["name"] == "writeHtml"));
        let text = tools.to_string();
        for name in super::REFUSED { assert!(!text.contains(name), "{name}"); }
        assert!(text.contains("getSelection(") && text.contains("createFrame"));
    }
}
