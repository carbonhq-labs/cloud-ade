//! The cloud's copy of the library: every design, the pictures they show and their thumbnails. The
//! relay says what it has, and only what differs is sent.
use std::collections::HashSet;
use std::sync::atomic::AtomicU64;
use std::sync::mpsc::{Receiver, RecvTimeoutError, SyncSender};

use serde_json::json;
use sha2::{Digest, Sha256};
use tungstenite::Message;

use super::*;

const MAX_COPY: usize = 4 * 1024 * 1024;
/// Small enough that an answer a page is waiting for never sits behind much of a copy.
const PART: usize = 64 * 1024;
/// How long a design rests before its thumbnail is drawn for the cloud, and the longest one that
/// keeps changing goes without.
const REST_MS: i64 = 1_500;
const STALE: Duration = Duration::from_secs(8);
/// How long the relay's word on its pictures is waited for.
const ANSWER: Duration = Duration::from_secs(10);
// A reply can outlive the mirror thread that asked, even on the same socket.
static NEXT_SETTLEMENT: AtomicU64 = AtomicU64::new(1);

pub(super) enum Copy {
    Whole(Message),
    /// The relay answers each of these once it has it.
    Part(Vec<u8>),
}

/// The pictures the relay has, as it answers each list of those that are shown.
pub(super) struct Stored {
    pub settlement: u64,
    pub assets: HashMap<String, String>,
    pub room: usize,
}

/// What the relay asked for.
pub(super) struct Wanted {
    /// Older relays take only whole messages, and no thumbnails.
    pub parts: bool,
    /// The copies it has, each with the version this library gave it.
    pub have: HashMap<String, String>,
    /// Last delivered journal entry covered by each copy when the relay requested this pass.
    pub receipts: HashMap<String, i64>,
    /// How many bytes of pictures still fit.
    pub room: usize,
    pub answers: Receiver<Stored>,
}

#[derive(serde::Serialize)]
struct CopyFrame<'a, T> {
    copy: &'a str,
    data: &'a T,
    #[serde(skip_serializing_if = "Option::is_none")]
    through: Option<i64>,
}

#[derive(serde::Serialize)]
struct Snapshot<'a> {
    document: &'a Document,
    beside: &'a Beside,
    turn: u64,
    assets: i64,
}

fn missing(path: &str) -> Copy {
    Copy::Whole(Message::text(json!({"copy": path, "missing": true}).to_string()))
}

fn tag(of: &impl serde::Serialize) -> Option<String> {
    let mut hash = Sha256::new();
    serde_json::to_writer(&mut hash, of).ok()?;
    Some(format!("{:x}", hash.finalize()))
}

/// Brings one connection's copies up to date.
struct Sender<'a> {
    send: SyncSender<Copy>,
    parts: bool,
    have: HashMap<String, String>,
    receipts: HashMap<String, i64>,
    room: usize,
    answers: Receiver<Stored>,
    running: &'a dyn Fn() -> bool,
}

/// The connection or the pairing is over.
struct Over;

impl Sender<'_> {
    fn put(&self, copy: Copy) -> Result<(), Over> {
        if !(self.running)() { return Err(Over); }
        self.send.send(copy).map_err(|_| Over)
    }

    fn part(&self, mut head: serde_json::Value, bytes: &[u8]) -> Result<(), Over> {
        head["size"] = bytes.len().into();
        let mut at = 0;
        loop {
            let end = bytes.len().min(at + PART);
            head["at"] = at.into();
            let mut frame = vec![0; 4];
            frame.extend_from_slice(head.to_string().as_bytes());
            frame.push(b'\n');
            frame.extend_from_slice(&bytes[at..end]);
            self.put(Copy::Part(frame))?;
            at = end;
            if at == bytes.len() { return Ok(()); }
        }
    }

    /// Sends the list or a design, unless the relay has this version of it.
    fn json(&mut self, path: &str, tag: Option<String>, data: &impl serde::Serialize) -> Result<(), Over> {
        // The relay sent these sequences after replay and before we read the
        // library. A later acknowledgement can overtake our queued copy.
        let through = self.receipts.get(path).copied();
        if tag.is_some() && self.have.get(path) == tag.as_ref() {
            // A retry can succeed without changing an already mirrored document.
            if let Some(through) = through {
                self.put(Copy::Whole(Message::text(json!({"copy": path, "tag": tag, "through": through}).to_string())))?;
            }
            return Ok(());
        }
        let text = if self.parts { serde_json::to_string(data) } else { serde_json::to_string(&CopyFrame { copy: path, data, through }) };
        match text.ok().filter(|text| text.len() <= MAX_COPY) {
            // Only confirmed deletion invalidates the last usable copy.
            None => return Ok(()),
            Some(text) if self.parts => self.part(json!({"copy": path, "tag": tag, "through": through.unwrap_or(0)}), text.as_bytes())?,
            Some(text) => self.put(Copy::Whole(Message::text(text)))?,
        }
        if let Some(tag) = tag { self.have.insert(path.to_owned(), tag); }
        Ok(())
    }

    /// True if the relay was sent a new version.
    fn asset(&mut self, db: &Db, id: &str) -> Result<bool, Over> {
        let key = format!("asset:{id}");
        // One that isn't stored yet is looked for again after the next picture arrives.
        let Ok(Some(version)) = db.asset_version(id) else { return Ok(false) };
        let held = self.have.get(&key);
        if held == Some(&version) { return Ok(false); }
        let Ok(Some((mime, size, mut source))) = db.asset_reader(id) else { return Ok(false) };
        // One that doesn't fit is tried again when the relay next says how much does. A newer one takes the older one's place.
        if size > MAX_COPY || held.is_none() && size > self.room { return Ok(false); }
        let head = json!({"asset": id, "type": mime, "tag": version});
        let mut bytes = Vec::with_capacity(size);
        if source.read_to_end(&mut bytes).is_err() { return Ok(false); }
        if self.parts {
            self.part(head, &bytes)?;
        } else {
            let mut frame = vec![0; 4];
            frame.extend_from_slice(head.to_string().as_bytes());
            frame.push(b'\n');
            frame.append(&mut bytes);
            self.put(Copy::Whole(Message::binary(frame)))?;
        }
        if held.is_none() { self.room -= size; }
        self.have.insert(key, version);
        Ok(true)
    }

    /// Has the relay drop the pictures no design shows, and hears which it holds and how much more fits.
    /// Designs that came meanwhile may have taken the place of some.
    fn settle(&mut self, shown: &[&String], complete: bool) -> Result<bool, Over> {
        let settlement = NEXT_SETTLEMENT.fetch_add(1, Ordering::Relaxed);
        // Even older relays must never receive a partial list as permission to prune.
        let request = if complete { json!({"shown": shown, "complete": true, "settlement": settlement}) }
            else { json!({"complete": false, "settlement": settlement}) };
        self.put(Copy::Whole(Message::text(request.to_string())))?;
        let end = Instant::now() + ANSWER;
        while Instant::now() < end {
            if !(self.running)() { return Err(Over); }
            match self.answers.recv_timeout(end.saturating_duration_since(Instant::now()).min(Duration::from_millis(250))) {
                Ok(answer) if answer.settlement != settlement => continue,
                Ok(Stored { assets, room, .. }) => {
                    self.have.retain(|key, _| !key.starts_with("asset:"));
                    self.have.extend(assets);
                    self.room = room;
                    return Ok(true);
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return Err(Over),
            }
        }
        Ok(false)
    }

    fn pictures(&mut self, db: &Db, shown: &[&String], complete: bool) -> Result<bool, Over> {
        if !self.settle(shown, complete)? { return Ok(false); }
        // Replace held pictures first. Only the relay knows how many bytes the old ones freed.
        let mut replaced = false;
        let mut new = Vec::new();
        for id in shown {
            if self.have.contains_key(&format!("asset:{id}")) {
                replaced |= self.asset(db, id)?;
            } else {
                new.push(*id);
            }
        }
        if replaced && !new.is_empty() && !self.settle(shown, complete)? { return Ok(false); }
        for id in new { self.asset(db, id)?; }
        Ok(true)
    }
}

/// A thumbnail the cloud has, or is due.
struct Drawn {
    of: (i64, String),
    at: Instant,
}

impl State {
    pub(super) fn mirror(&self, send: SyncSender<Copy>, cancelled: &AtomicBool, wanted: Wanted) {
        let Ok(db) = Db::open_worker(&self.path) else { return };
        let running = || !self.stopped.load(Ordering::Acquire) && !cancelled.load(Ordering::Acquire)
            && lock(&self.browsers).iter().any(|b| b.sync && !b.ended());
        let Wanted { parts, have, receipts, room, answers } = wanted;
        let mut out = Sender { send, parts, have, receipts, room: if parts { room } else { usize::MAX }, answers, running: &running };
        let mut seen = Seen::default();
        while running() {
            let edits = db.edit_generation();
            let Ok(waiting) = self.bring(&db, &mut out, &mut seen) else { return };
            db.wait_for_edit(edits, if waiting { Duration::from_millis(500) } else { Duration::from_secs(2) });
        }
    }

    /// Sends what changed since the last look. True when a thumbnail waits for its design to rest.
    fn bring(&self, db: &Db, out: &mut Sender<'_>, seen: &mut Seen) -> Result<bool, Over> {
        if self.refresh_library(db).is_err() { return Ok(false); }
        let Ok(stamp) = db.asset_stamp() else { return Ok(false) };
        let (turn, list) = {
            let listed = lock(&self.library.0);
            (listed.turn, listed.library.clone())
        };
        if turn != seen.list {
            out.json("/library", tag(&list), &list)?;
            seen.list = turn;
        }
        let mut current = HashMap::new();
        let mut changed = false;
        for head in &list.designs {
            let id = &head.id;
            if let Some(known) = seen.designs.remove(id).filter(|d| d.head == *head && d.stamp == stamp) {
                current.insert(id.clone(), known);
                continue;
            }
            changed = true;
            let design = lock(&self.designs).get(id).cloned().unwrap_or_else(|| Arc::new(Design::new(id)));
            let path = format!("/design/{id}/live");
            if let Err(status) = design.refresh(db) {
                if status == 410 { out.put(missing(&path))?; }
                continue;
            }
            let (turn, document, beside) = {
                let scene = lock(&design.scene);
                let Some((_, document)) = &scene.saved else { continue };
                (scene.turn, document.clone(), scene.beside.clone())
            };
            out.json(&path, tag(&(&document, &beside)), &Snapshot { document: &document, beside: &beside, turn, assets: stamp })?;
            let shows = design_render::images::asset_ids_in(&document);
            let Ok(pictures) = library::pictures(db, &shows) else { continue };
            let mut assets: HashSet<_> = shows.into_iter().collect();
            assets.extend(beside.assets.iter().map(|asset| asset.id.clone()));
            if !out.parts { for asset in &assets { out.asset(db, asset)?; } }
            current.insert(id.clone(), Known { head: head.clone(), stamp, pictures, assets });
        }
        if !out.parts {
            seen.designs = current;
            return Ok(false);
        }
        // What is left of the last look are designs that are gone.
        changed |= !seen.designs.is_empty() || !seen.settled;
        seen.designs = current;
        if changed {
            // Keep the most recent designs first when not every picture will fit.
            let mut unique = HashSet::new();
            let shown: Vec<_> = list.designs.iter().filter_map(|head| seen.designs.get(&head.id))
                .flat_map(|d| &d.assets).filter(|id| unique.insert(*id)).collect();
            // A missing scene or a failed picture lookup leaves its references unknown.
            let complete = seen.designs.len() == list.designs.len();
            seen.settled = out.pictures(db, &shown, complete)? && complete;
        }
        // Designs come first: they are what a page can't do without.
        let mut waiting = false;
        for head in &list.designs {
            let Some(known) = seen.designs.get(&head.id) else { continue };
            let of = (head.revision, known.pictures.clone());
            let path = format!("/design/{}/thumbnail", head.id);
            let tag = library::drawn_tag(&of);
            match seen.thumbnails.get(&head.id) {
                Some(drawn) if drawn.of == of => continue,
                None if out.have.get(&path) == Some(&tag) => {
                    seen.thumbnails.insert(head.id.clone(), Drawn { of, at: Instant::now() });
                    continue;
                }
                last => if design_db::now_ms() - head.updated_at < REST_MS && last.is_none_or(|d| d.at.elapsed() < STALE) {
                    waiting = true;
                    continue;
                },
            }
            // One that can't be drawn is tried again when the design changes, or when a page asks.
            if let Ok(Some(drawn)) = self.drawn(db, &head.id, None) {
                out.part(json!({"copy": path, "tag": drawn.tag()}), &drawn.png)?;
            }
            seen.thumbnails.insert(head.id.clone(), Drawn { of, at: Instant::now() });
        }
        seen.thumbnails.retain(|id, _| seen.designs.contains_key(id));
        Ok(waiting)
    }
}

/// A design as it was last looked at.
struct Known {
    head: design_db::DesignHead,
    stamp: i64,
    /// The pictures it shows, as they were stored.
    pictures: String,
    assets: HashSet<String>,
}

#[derive(Default)]
struct Seen {
    list: u64,
    designs: HashMap<String, Known>,
    /// The relay has been told which pictures are shown.
    settled: bool,
    thumbnails: HashMap<String, Drawn>,
}
