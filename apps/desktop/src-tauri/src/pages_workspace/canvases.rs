//! A workspace's canvases that are open on this machine, or hold edits the service has not taken.
//! `carbon-canvas` works on a copy of each, and this carries its edits to the canvas's room and the
//! others' back. One seat serves every window and agent here. See `docs/live.md`.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};

use serde_json::{json, Value};
use tokio::{
    fs,
    sync::{mpsc, oneshot},
    time::Instant,
};

use super::{valid, Answer, Failure, Library};
use crate::{
    canvas_host::{self as host, Opened},
    sink::Sink,
    store,
};

const EVENT: &str = "canvas_live";
const TICK: Duration = Duration::from_secs(5);
/// Windows say a canvas is still open every 20 seconds.
const UNUSED: Duration = Duration::from_secs(60);
const ALIVE: Duration = Duration::from_secs(20);
/// The longest an entry waits for its answer, which can be a whole canvas on a slow connection. One that dies says so itself.
const ANSWER: Duration = Duration::from_secs(300);
/// How long an agent waits for the canvas as others have it.
const MEET: Duration = Duration::from_secs(20);
const SETTLE: Duration = Duration::from_secs(30);

#[derive(Default)]
pub(super) struct Canvases {
    open: Mutex<Open>,
    /// Two windows opening one canvas make one copy of it.
    copying: tokio::sync::Mutex<()>,
}

#[derive(Default)]
struct Open {
    canvases: HashMap<String, mpsc::UnboundedSender<Note>>,
    /// Which canvas each seat is for. An answer from the service names the seat alone.
    seats: HashMap<String, String>,
}

enum Note {
    /// The connection to the workspace is up, or down for this reason.
    Up,
    Down(Option<String>),
    Said(Value),
    /// From the canvas's engine: an edit, or that it closed.
    Engine(Value),
    /// A window has it open and wants to know how it stands.
    Used,
    Show(Value),
    Settle(oneshot::Sender<Answer<()>>),
    /// Answered once this computer's copy is what the others have.
    Meet(oneshot::Sender<Answer<()>>),
}

impl Canvases {
    fn held(&self) -> std::sync::MutexGuard<'_, Open> {
        self.open.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn tell(&self, id: &str, note: Note) -> bool {
        self.held().canvases.get(id).is_some_and(|canvas| canvas.send(note).is_ok())
    }

    pub(super) fn up(&self) {
        for canvas in self.held().canvases.values() {
            let _ = canvas.send(Note::Up);
        }
    }

    pub(super) fn down(&self, why: Option<&str>) {
        for canvas in self.held().canvases.values() {
            let _ = canvas.send(Note::Down(why.map(str::to_owned)));
        }
    }

    /// Takes a message that is for a canvas's seat, and gives back any other.
    pub(super) fn heard(&self, message: Value) -> Option<Value> {
        let id = message["to"].as_str().and_then(|seat| self.held().seats.get(seat).cloned());
        let Some(id) = id else { return Some(message) };
        self.tell(&id, Note::Said(message));
        None
    }

    fn new_seat(&self, id: &str) -> String {
        let seat = uuid::Uuid::new_v4().to_string();
        let mut open = self.held();
        open.seats.retain(|_, canvas| canvas != id);
        open.seats.insert(seat.clone(), id.to_owned());
        seat
    }

    fn remove(&self, id: &str) {
        let mut open = self.held();
        open.canvases.remove(id);
        open.seats.retain(|_, canvas| canvas != id);
    }

    /// Ends every seat. What was not sent stays in the copies.
    pub(super) fn end(&self) {
        *self.held() = Open::default();
    }
}

/// Canvases keep a copy each in here, by workspace.
pub(super) fn shared(home: &Path) -> PathBuf {
    home.join("canvas/shared")
}

const COPY: &str = "Canvas.canvas.json";

/// A copy is whole once the engine has noted beside it what it started from.
async fn whole(home: &Path) -> bool {
    matches!(tokio::join!(fs::try_exists(home.join(COPY)), fs::try_exists(home.join("agreed.json"))), (Ok(true), Ok(true)))
}

async fn drop_copy(home: &Path, sink: &Sink) -> Answer<()> {
    host::close(&home.join(COPY), sink).await.map_err(|e| e.to_string())?;
    match fs::remove_dir_all(home).await {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

/// The copies in a workspace, or in all of them.
async fn copies(shared: &Path, workspace: Option<&str>) -> Vec<PathBuf> {
    let workspaces = match workspace {
        Some(one) => vec![shared.join(one)],
        None => super::folders(shared).await,
    };
    let mut found = Vec::new();
    for workspace in workspaces {
        for home in super::folders(&workspace).await {
            if home.join(COPY).is_file() {
                found.push(home);
            }
        }
    }
    found
}

async fn owner(shared: &Path) -> Option<Value> {
    serde_json::from_slice(&fs::read(shared.join("member.json")).await.ok()?).ok()
}

/// Removes the copies the service has all of.
pub(super) async fn forget_sent(shared: &Path, workspace: Option<&str>, sink: &Sink) {
    let Some(me) = owner(shared).await else { return };
    for home in copies(shared, workspace).await {
        if matches!(host::waits(&home.join(COPY), &me, sink).await, Ok(false)) {
            let _ = drop_copy(&home, sink).await;
        }
    }
}

/// Edits waiting to be sent belong to who made them, so nobody else signing in here finds them.
pub(super) async fn belong_to(shared: &Path, member: &str, name: &str, sink: &Sink) -> Answer<()> {
    let before = owner(shared).await;
    if before.as_ref().is_some_and(|before| before["user"] != member) {
        for home in copies(shared, None).await {
            drop_copy(&home, sink).await?;
        }
        let _ = fs::remove_dir_all(shared).await;
    }
    let me = json!({ "user": member, "name": name });
    if before.as_ref() != Some(&me) {
        fs::create_dir_all(shared).await?;
        store::write_atomic(&shared.join("member.json"), me.to_string()).await.map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Whose comments these are, where they name somebody by themselves ("user") or everybody.
fn authors(body: &str, name: impl Fn(&str) -> Option<String>) -> Result<Value, String> {
    let mut canvas: Value = serde_json::from_str(body).map_err(|_| "This canvas could not be read.")?;
    for thread in canvas["comments"].as_array_mut().into_iter().flatten() {
        for message in thread["messages"].as_array_mut().into_iter().flatten() {
            if let Some(known) = message["author"].as_str().and_then(&name) {
                message["author"] = known.into();
            }
            for one in message["agreements"].as_array_mut().into_iter().flatten() {
                if let Some(known) = one.as_str().and_then(&name) {
                    *one = known.into();
                }
            }
        }
    }
    Ok(canvas)
}

impl Library {
    /// A Personal canvas as everybody in the workspace will read it.
    pub(super) fn signed(&self, body: &str) -> Result<String, String> {
        let me = format!("person:{}:{}", self.member, self.name);
        Ok(authors(body, |author| (author == "user").then(|| me.clone()))?.to_string())
    }

    /// A workspace's canvas as this person's own.
    pub(super) fn unsigned(&self, body: &str) -> Result<String, String> {
        let me = format!("person:{}:", self.member);
        let mut canvas = authors(body, |author| author.starts_with(&me).then(|| "user".into()))?;
        if let Some(canvas) = canvas.as_object_mut() {
            canvas.remove("written");
        }
        Ok(canvas.to_string())
    }

    fn canvas_home(&self, id: &str) -> Answer<PathBuf> {
        valid(id)?;
        Ok(self.shared.join(&self.workspace).join(id))
    }

    fn me(&self) -> Value {
        json!({ "user": self.member, "name": self.name })
    }

    /// Opens this machine's copy of a canvas, made now where there is none, and takes a seat in its room.
    pub(super) async fn open_canvas(self: &Arc<Self>, id: &str) -> Answer<Opened> {
        let home = self.canvas_home(id)?;
        let copy = home.join(COPY);
        let _turn = self.canvases.copying.lock().await;
        if !whole(&home).await {
            let item = self.item(id).await?;
            if item.kind != "canvas" || item.trashed {
                return Err(Failure::Refused(0, "Restore this canvas before opening it.".into()));
            }
            drop_copy(&home, &self.sink).await?;
            fs::create_dir_all(&home).await?;
            store::write_atomic(&copy, item.body.unwrap_or_default()).await.map_err(|e| e.to_string())?;
        }
        let (opened, version) = host::open_shared(&copy, &self.me(), &self.sink).await.map_err(|e| e.to_string())?;
        self.seat(id, copy, version);
        self.canvases.tell(id, Note::Used);
        Ok(opened)
    }

    /// What this person points at and has selected, for the others. Also how a window says it is still open.
    pub(super) fn show_canvas(&self, id: &str, state: Value) -> bool {
        self.canvases.tell(id, Note::Show(state))
    }

    /// Returns once the service has written down everything drawn here, or says why it has not.
    pub(super) async fn settle_canvas(self: &Arc<Self>, id: &str) -> Answer<()> {
        let home = self.canvas_home(id)?;
        if !whole(&home).await || !self.unsent(&home).await {
            return Ok(());
        }
        self.open_canvas(id).await?;
        let (settled, answer) = oneshot::channel();
        self.canvases.tell(id, Note::Settle(settled));
        match tokio::time::timeout(SETTLE, answer).await {
            Ok(Ok(answer)) => answer,
            _ => Err(Failure::Refused(0, "The last edits of this canvas have not reached the workspace yet. Try again in a moment.".into())),
        }
    }

    /// Runs an agent's tool on a canvas as it stands for everyone, and under the agent's own name.
    pub(super) async fn draw_as(self: &Arc<Self>, id: &str, session: &str, agent: &str, tool: &str, arguments: Value) -> Answer<Value> {
        self.open_canvas(id).await?;
        let (met, answer) = oneshot::channel();
        self.canvases.tell(id, Note::Meet(met));
        match tokio::time::timeout(MEET, answer).await {
            Ok(Ok(answer)) => answer?,
            _ => return Err(Failure::Offline),
        }
        let copy = self.canvas_home(id)?.join(COPY);
        Ok(host::run(&copy, session, agent, tool, arguments, &self.sink).await.map_err(|e| e.to_string())?)
    }

    async fn unsent(&self, home: &Path) -> bool {
        host::waits(&home.join(COPY), &self.me(), &self.sink).await.unwrap_or(true)
    }

    /// Forgets the copy of a canvas that left the workspace.
    pub(super) async fn drop_canvas(&self, id: &str) {
        self.canvases.remove(id);
        if let Ok(home) = self.canvas_home(id) {
            let _ = drop_copy(&home, &self.sink).await;
        }
    }

    /// Sends canvas edits that were still here when Carbon or their board closed, such as those made offline.
    pub(super) async fn send_kept(self: &Arc<Self>) {
        for home in copies(&self.shared, Some(&self.workspace)).await {
            let Some(id) = home.file_name().and_then(|n| n.to_str()).map(str::to_owned) else { continue };
            if whole(&home).await && self.unsent(&home).await {
                let _ = self.open_canvas(&id).await;
            }
        }
    }

    fn seat(self: &Arc<Self>, id: &str, path: PathBuf, version: u64) {
        let mut open = self.canvases.held();
        if open.canvases.get(id).is_some_and(|canvas| !canvas.is_closed()) {
            return;
        }
        let (notes, heard) = mpsc::unbounded_channel();
        host::listen(path.clone(), {
            let notes = notes.downgrade();
            move |said| notes.upgrade().is_some_and(|notes| notes.send(Note::Engine(said)).is_ok())
        });
        open.canvases.insert(id.to_owned(), notes);
        drop(open);
        let seat = Seat {
            library: self.clone(),
            id: id.to_owned(),
            path,
            version,
            seat: self.canvases.new_seat(id),
            place: Place::Away,
            at: None,
            shown: Value::Null,
            you: Value::Null,
            people: Vec::new(),
            error: None,
            stuck: None,
            used: Instant::now(),
            beat: Instant::now(),
            again: None,
            wait: Duration::from_secs(1),
            settling: Vec::new(),
            meeting: Vec::new(),
            seen: Instant::now(),
            told: Value::Null,
        };
        tokio::spawn(seat.stay(heard));
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Place {
    Away,
    Entering(Instant),
    In,
}

struct Seat {
    library: Arc<Library>,
    id: String,
    path: PathBuf,
    version: u64,
    seat: String,
    place: Place,
    /// The room last entered and the last edit heard in it, to be told only what was missed.
    at: Option<(Value, u64)>,
    shown: Value,
    you: Value,
    people: Vec<Value>,
    error: Option<String>,
    /// Why the service will not take what is here. It is sent again once it has changed.
    stuck: Option<String>,
    used: Instant,
    beat: Instant,
    /// When to enter again after something went wrong, and how long to wait the next time.
    again: Option<Instant>,
    wait: Duration,
    settling: Vec<oneshot::Sender<Answer<()>>>,
    meeting: Vec<oneshot::Sender<Answer<()>>>,
    /// When a window last said it has this open. An agent alone here is no person looking.
    seen: Instant,
    /// What windows last heard, which a window that has just opened this has not.
    told: Value,
}

impl Seat {
    async fn stay(mut self, mut notes: mpsc::UnboundedReceiver<Note>) {
        let mut tick = tokio::time::interval(TICK);
        loop {
            let again = self.again.unwrap_or_else(|| Instant::now() + ANSWER);
            tokio::select! {
                note = notes.recv() => match note {
                    Some(note) => self.take(note).await,
                    None => break,
                },
                _ = tokio::time::sleep_until(again), if self.again.is_some() => self.enter(),
                _ = tick.tick() => if self.beat(&mut notes).await { break },
            }
            if notes.is_empty() {
                self.tell();
            }
        }
        self.say(json!({ "t": "leave" }));
        let _ = self.engine(json!({ "t": "apart" })).await;
    }

    /// Keeps the seat, and answers whether nothing needs it any more.
    async fn beat(&mut self, notes: &mut mpsc::UnboundedReceiver<Note>) -> bool {
        if !self.library.current() {
            return true;
        }
        if self.used.elapsed() > UNUSED && self.settling.is_empty() && matches!(self.waits().await, Ok(false)) {
            let mut open = self.library.canvases.held();
            // Somebody may have opened it again this moment.
            if notes.is_empty() {
                open.canvases.remove(&self.id);
                open.seats.remove(&self.seat);
                return true;
            }
        }
        if self.seen.elapsed() > UNUSED && !self.shown.is_null() {
            self.shown = Value::Null;
            self.show();
        }
        match self.place {
            Place::Entering(since) if since.elapsed() > ANSWER => self.place = Place::Away,
            Place::In | Place::Entering(_) if self.beat.elapsed() > ALIVE => {
                self.beat = Instant::now();
                if !self.say(json!({ "t": "alive", "seats": [self.seat] })) {
                    self.place = Place::Away;
                }
            }
            // Asking is also what brings the connection back.
            Place::Away if self.again.is_none() && self.library.say(super::live::ROOMS, &[]).is_some() => self.enter(),
            _ => {}
        }
        false
    }

    fn say(&self, mut message: Value) -> bool {
        message["seat"] = json!(self.seat);
        self.library.say(super::live::ROOMS, &[message]).is_some()
    }

    fn enter(&mut self) {
        self.again = None;
        let mut asking = json!({ "t": "enter", "item": self.id, "version": self.version });
        if let Some((epoch, seq)) = &self.at {
            (asking["epoch"], asking["seq"]) = (epoch.clone(), json!(seq));
        }
        self.place = if self.say(asking) { Place::Entering(Instant::now()) } else { Place::Away };
    }

    async fn engine(&self, heard: Value) -> Result<(), String> {
        host::hear(&self.path, heard, &self.library.sink).await.map_err(|e| e.to_string())
    }

    async fn waits(&self) -> Result<bool, String> {
        host::waits(&self.path, &self.library.me(), &self.library.sink).await.map_err(|e| e.to_string())
    }

    /// Out of the room, and back in it a little later.
    async fn part(&mut self) {
        let _ = self.engine(json!({ "t": "apart" })).await;
        self.place = Place::Away;
        self.again = Some(Instant::now() + self.wait);
        self.wait = (self.wait * 2).min(Duration::from_secs(30));
    }

    /// The engine could not follow. It starts from the whole canvas again, as somebody new: what it
    /// counted so far is no longer what it has.
    async fn start_over(&mut self, why: String) {
        eprintln!("[shared canvas] {why}");
        self.say(json!({ "t": "leave" }));
        (self.at, self.seat) = (None, self.library.canvases.new_seat(&self.id));
        if let Err(error) = host::open_shared(&self.path, &self.library.me(), &self.library.sink).await {
            self.error = Some(error.to_string());
        }
        self.part().await;
    }

    async fn take(&mut self, note: Note) {
        match note {
            Note::Up => {
                self.wait = Duration::from_secs(1);
                // Down always comes first, so a seat already on its way is on this connection.
                if self.place == Place::Away {
                    self.enter();
                }
            }
            Note::Down(why) => {
                let _ = self.engine(json!({ "t": "apart" })).await;
                (self.place, self.again) = (Place::Away, None);
                self.error = why;
            }
            Note::Used => {
                self.used = Instant::now();
                self.told = Value::Null;
                if self.place == Place::Away && self.again.is_none() {
                    self.enter();
                }
            }
            Note::Show(state) => {
                (self.used, self.seen) = (Instant::now(), Instant::now());
                if self.shown != state {
                    self.shown = state;
                    self.show();
                }
            }
            Note::Settle(settled) => {
                self.settling.push(settled);
                self.settle().await;
                if let Some(why) = self.stuck.clone() {
                    self.fail(&why);
                }
            }
            Note::Meet(met) if self.place == Place::In => drop(met.send(Ok(()))),
            Note::Meet(met) => self.meeting.push(met),
            Note::Engine(said) if said["event"] == "edit" => {
                // One drawn as the connection went is sent again once back in the room.
                if let (Place::In, Some((epoch, _))) = (self.place, &self.at) {
                    let mut edit = said;
                    if let Some(edit) = edit.as_object_mut() {
                        edit.remove("event");
                        edit.remove("path");
                        edit.insert("t".into(), "edit".into());
                        edit.insert("epoch".into(), epoch.clone());
                    }
                    self.say(edit);
                }
            }
            Note::Engine(_) => self.start_over("its editor closed".into()).await,
            Note::Said(message) => self.hear(message).await,
        }
    }

    fn show(&self) {
        if self.place == Place::In {
            self.say(json!({ "t": "here", "state": self.shown }));
        }
    }

    async fn hear(&mut self, mut message: Value) {
        // For a seat this one has given up.
        if message["to"] != self.seat.as_str() {
            return;
        }
        let kind = message["t"].as_str().unwrap_or_default().to_owned();
        let here = self.place == Place::In && self.at.as_ref().is_some_and(|(epoch, _)| message["epoch"] == *epoch);
        match kind.as_str() {
            "room" if matches!(self.place, Place::Entering(_)) => {
                let seq = message["seq"].as_u64().unwrap_or_default();
                let heard = if message["edits"].is_array() {
                    json!({ "t": "resume", "seat": self.seat, "edits": message["edits"].take(), "saved": message["saved"] })
                } else {
                    json!({ "t": "meet", "body": message["body"].take(), "seq": seq, "now": message["now"] })
                };
                // In before the engine hears of it, since its first edit can be on the way before its answer.
                self.place = Place::In;
                self.at = Some((message["epoch"].take(), seq));
                (self.you, self.people) = (message["you"].take(), message["people"].as_array().cloned().unwrap_or_default());
                match self.engine(heard).await {
                    Ok(()) => {
                        (self.error, self.wait, self.beat) = (None, Duration::from_secs(1), Instant::now());
                        if !self.shown.is_null() {
                            self.show();
                        }
                        for met in self.meeting.drain(..) {
                            let _ = met.send(Ok(()));
                        }
                        self.settle().await;
                    }
                    Err(why) => self.start_over(why).await,
                }
            }
            "edit" | "ack" if here => {
                let seq = message["seq"].as_u64().unwrap_or_default();
                match self.engine(message).await {
                    Ok(()) => {
                        if let Some((_, at)) = &mut self.at {
                            *at = seq;
                        }
                        if kind == "ack" {
                            (self.error, self.stuck) = (None, None);
                        }
                    }
                    Err(why) => self.start_over(why).await,
                }
            }
            "saved" if here => {
                if let Err(why) = self.engine(message).await {
                    return self.start_over(why).await;
                }
                self.error = None;
                self.settle().await;
            }
            "unsaved" => {
                if let Some(why) = message["message"].as_str() {
                    self.fail(why);
                }
            }
            "here" => {
                let (seat, person) = (message["seat"].take(), message);
                self.people.retain(|other| other["seat"] != seat);
                self.people.push(json!({ "seat": seat, "user": person["user"], "name": person["name"], "agent": person["agent"], "state": person["state"] }));
            }
            "gone" => self.people.retain(|other| other["seat"] != message["seat"]),
            "left" => self.part().await,
            "closed" | "refused" => {
                let why = message["message"].as_str().unwrap_or("The workspace refused this.").to_owned();
                let status = message["status"].as_u64().unwrap_or_default();
                if kind == "refused" && self.place == Place::In {
                    // Too large, say. A service in trouble or a lost membership is no verdict on the edit.
                    if matches!(status, 400 | 409 | 413) {
                        let _ = self.engine(json!({ "t": "refused" })).await;
                        self.stuck = Some(why.clone());
                    }
                } else {
                    // Trashed, say. It stays here, and is asked about again now and then.
                    self.wait = Duration::from_secs(30);
                }
                self.part().await;
                self.fail(&why);
                if status == 404 && self.used.elapsed() > UNUSED {
                    self.set_aside().await;
                }
            }
            _ => {}
        }
    }

    /// Nobody can open this canvas again, so what was still to be sent is kept with the other copies.
    async fn set_aside(&self) {
        let conflicts = self.library.shared.with_file_name("conflicts");
        let kept = conflicts.join(format!("{}.canvas.json", self.id));
        if fs::create_dir_all(&conflicts).await.is_ok() && fs::copy(&self.path, kept).await.is_ok() {
            self.library.drop_canvas(&self.id).await;
        }
    }

    fn fail(&mut self, why: &str) {
        self.error = Some(why.to_owned());
        for settled in self.settling.drain(..).chain(self.meeting.drain(..)) {
            let _ = settled.send(Err(Failure::Refused(0, why.to_owned())));
        }
    }

    async fn settle(&mut self) {
        if !self.settling.is_empty() && matches!(self.waits().await, Ok(false)) {
            for settled in self.settling.drain(..) {
                let _ = settled.send(Ok(()));
            }
        }
    }

    /// Tells the windows how this canvas stands.
    fn tell(&mut self) {
        let online = self.place == Place::In;
        let people: &[Value] = if online { &self.people } else { &[] };
        let now = json!({ "workspace": self.library.workspace, "id": self.id, "online": online, "error": self.stuck.as_ref().or(self.error.as_ref()), "you": self.you, "people": people });
        if self.told != now {
            let _ = self.library.sink.emit(EVENT, now.clone());
            self.told = now;
        }
    }
}
