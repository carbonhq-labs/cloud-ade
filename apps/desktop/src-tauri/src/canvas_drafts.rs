//! Canvas drafts on disk, so one outlives the server and none sits in memory (#193).
//!
//! Each draft is a note, `<id>.json`, naming two texts beside it: the canvas it was made on and
//! the draft itself. Texts are never rewritten, so replacing the note is what replaces a draft.

use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use super::{library, CanvasKey};

const VERSION: u32 = 1;
/// How long a draft that could not be offered stays on disk. Switching branches takes a canvas
/// away and brings it back, and its draft should still be there.
const UNCLAIMED: Duration = Duration::from_secs(30 * 24 * 60 * 60);
/// Every blank canvas has this page, so it says nothing about which canvas one is.
const FIRST_PAGE: &str = "page-1";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Text {
    file: String,
    pub(super) revision: String,
    pub(super) bytes: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct Note {
    version: u32,
    project: String,
    folder: String,
    name: String,
    pub(super) owner: String,
    /// Names the draft as the reader saw it, so an answer to one its agent has since continued is refused.
    pub(super) token: String,
    /// The saved canvas `content` was last put onto. The two only ever change together.
    pub(super) base: Text,
    pub(super) content: Text,
    /// The canvas file itself, whatever it is called. `None` where the disk cannot tell.
    source: Option<String>,
    /// The save of the canvas last begun beside the draft. Its file is the canvas once that went through.
    #[serde(default)]
    next: Option<Saved>,
    /// Set where `next` saves the draft itself. A server that dies before removing the draft must
    /// not offer it again.
    pub(super) keeping: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Saved {
    file: Option<String>,
    revision: String,
}

impl Note {
    pub(super) fn new(key: &CanvasKey, owner: &str, base: Text, content: Text) -> Self {
        let mut note = Note {
            version: VERSION,
            project: String::new(),
            folder: String::new(),
            name: String::new(),
            owner: owner.to_owned(),
            token: uuid::Uuid::new_v4().to_string(),
            base,
            content,
            source: None,
            next: None,
            keeping: false,
        };
        note.place(key);
        note
    }

    pub(super) fn place(&mut self, key: &CanvasKey) {
        (self.project, self.folder, self.name) = key.clone();
        self.look();
    }

    /// Take down which file the canvas is now. Every save of it makes a new one.
    pub(super) fn look(&mut self) {
        self.source = self.path().ok().and_then(|path| identity(&path));
    }

    /// Take down the file about to replace the canvas, said under the lock it is saved with. An edit
    /// that follows a Keep changes nothing here: the draft is kept, whatever the canvas becomes.
    pub(super) fn saving(&mut self, file: &Path, revision: &str, keep: bool) {
        if self.keeping && !keep {
            return;
        }
        self.look();
        self.next = Some(Saved { file: identity(file), revision: revision.to_owned() });
        self.keeping = keep;
    }

    /// Hold on to a save under way when the draft is replaced beside it.
    pub(super) fn follow(&mut self, before: &Note) {
        self.next.clone_from(&before.next);
    }

    /// As another start finds it: on `key`, with whatever was under way over.
    pub(super) fn settle(&mut self, key: &CanvasKey) {
        self.place(key);
        (self.next, self.keeping) = (None, false);
    }

    fn path(&self) -> Result<PathBuf> {
        library::document_path(Path::new(&self.project), &self.folder, &self.name, false)
    }
}

/// Tells one file from another through a rename.
fn identity(path: &Path) -> Option<String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let meta = path.metadata().ok()?;
        // With the time it was made, since a deleted file's number is given to the next one.
        let made = meta.created().ok()?.duration_since(UNIX_EPOCH).ok()?;
        Some(format!("{}-{}", meta.ino(), made.as_nanos()))
    }
    // Windows counts the uses of a number inside it, and can give a file the time of the one it replaces.
    #[cfg(windows)]
    crate::store::windows_files::identity(path).ok().map(|(_, number)| number.to_string())
}

/// One draft's files.
#[derive(Clone)]
pub(super) struct Files {
    pub(super) dir: PathBuf,
    pub(super) id: String,
}

impl Files {
    pub(super) fn new(dir: PathBuf) -> Self {
        Files { dir, id: uuid::Uuid::new_v4().to_string() }
    }

    fn note_path(&self) -> PathBuf {
        self.dir.join(format!("{}.json", self.id))
    }

    pub(super) fn write_text(&self, text: &str) -> Result<Text> {
        let file = format!("{}.{}", self.id, uuid::Uuid::new_v4());
        crate::store::write_private_atomic(&self.dir.join(&file), text.as_bytes())
            .context("Could not store the canvas draft")?;
        Ok(Text { file, revision: library::revision(text), bytes: text.len() as u64 })
    }

    pub(super) fn read_text(&self, text: &Text) -> Result<String> {
        let read = fs::read_to_string(self.dir.join(&text.file)).context("Could not read the stored canvas draft")?;
        ensure!(read.len() as u64 == text.bytes, "The stored canvas draft is incomplete");
        Ok(read)
    }

    pub(super) fn write_note(&self, note: &Note) -> Result<()> {
        crate::store::write_private_atomic(&self.note_path(), &serde_json::to_vec(note)?)
            .context("Could not store the canvas draft")?;
        self.sync();
        Ok(())
    }

    /// The draft is gone once this returns. Its texts mean nothing without the note.
    pub(super) fn remove_note(&self) -> Result<()> {
        match fs::remove_file(self.note_path()) {
            Err(err) if err.kind() != std::io::ErrorKind::NotFound => {
                Err(err).context("Could not remove the stored canvas draft")
            }
            _ => {
                self.sync();
                Ok(())
            }
        }
    }

    pub(super) fn remove_text(&self, text: &Text) {
        let _ = fs::remove_file(self.dir.join(&text.file));
    }

    /// A power cut can otherwise undo the rename or the removal.
    fn sync(&self) {
        #[cfg(unix)]
        let _ = fs::File::open(&self.dir).and_then(|dir| dir.sync_all());
    }
}

/// A note a server left behind, and when it was last written.
pub(super) struct Left {
    pub(super) files: Files,
    pub(super) note: Result<Note>,
    written: SystemTime,
}

impl Left {
    /// The draft whose note `entry` is, if it is one.
    fn read(dir: &Path, entry: &fs::DirEntry) -> Option<Left> {
        let file = entry.file_name().to_string_lossy().into_owned();
        let id = file.strip_suffix(".json")?;
        let read = || -> Result<Note> {
            let raw = fs::read(entry.path())?;
            #[derive(Deserialize)]
            struct Version {
                version: u32,
            }
            let Version { version } = serde_json::from_slice(&raw)?;
            ensure!(version == VERSION, "written by another version of Carbon");
            Ok(serde_json::from_slice(&raw)?)
        };
        Some(Left {
            files: Files { dir: dir.to_owned(), id: id.to_owned() },
            note: read(),
            written: entry.metadata().and_then(|meta| meta.modified()).unwrap_or(UNIX_EPOCH),
        })
    }

    /// Clear it away, once it has waited long enough for its canvas to come back.
    pub(super) fn expire(&self) {
        if self.written.elapsed().is_ok_and(|age| age > UNCLAIMED) {
            self.remove();
        }
    }

    pub(super) fn remove(&self) {
        if self.files.remove_note().is_ok() {
            sweep(&self.files.dir, &HashSet::new(), |id| id == self.files.id);
        }
    }
}

/// Every draft left on disk, newest first, clearing away files no note names. Only while nothing
/// is drafting, since a draft's texts are written before its note.
pub(super) fn left_in(dir: &Path) -> Result<Vec<Left>> {
    let mut left: Vec<_> = fs::read_dir(dir)?.flatten().filter_map(|entry| Left::read(dir, &entry)).collect();
    let named: HashSet<_> = left
        .iter()
        .filter_map(|left| left.note.as_ref().ok())
        .flat_map(|note| [note.base.file.clone(), note.content.file.clone()])
        .collect();
    // What an unreadable note names is not known, so all of its files stay with it.
    let unread: HashSet<_> = left.iter().filter(|left| left.note.is_err()).map(|left| left.files.id.clone()).collect();
    sweep(dir, &named, |id| !unread.contains(id));
    left.sort_by_key(|left| std::cmp::Reverse(left.written));
    Ok(left)
}

/// Remove texts and half-written files of the drafts `of` picks, except those in `named`.
fn sweep(dir: &Path, named: &HashSet<String>, of: impl Fn(&str) -> bool) {
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let file = entry.file_name().to_string_lossy().into_owned();
        let id = file.split('.').next().unwrap_or_default();
        if !file.ends_with(".json") && !named.contains(&file) && of(id) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

pub(super) enum Found {
    /// The canvas the draft belongs to, under the name it has now.
    At(CanvasKey),
    /// The canvas already holds the draft.
    Kept,
    Gone,
}

/// Look for a stored draft's canvas, which anything can have happened to while no server ran.
/// It is offered on that canvas alone, never on a copy or on another that has taken the name.
pub(super) fn find(files: &Files, note: &Note) -> Result<Found> {
    let (base, content) = (files.read_text(&note.base)?, files.read_text(&note.content)?);
    ensure!(
        library::revision(&base) == note.base.revision && library::revision(&content) == note.content.revision,
        "The stored canvas draft is damaged"
    );
    if note.base.revision == note.content.revision {
        return Ok(Found::Kept);
    }
    let project = Path::new(&note.project);
    // Names come from the listing: a disk that ignores case answers to the old spelling too.
    let places: Vec<_> = library::inventory(project)?
        .places()
        .map(|(folder, name, archived)| {
            let id = library::document_path(project, &folder, &name, archived).ok().and_then(|path| identity(&path));
            (folder, name, archived, id)
        })
        .collect();
    let next = note.next.as_ref();
    let noted = [note.source.as_ref(), next.and_then(|next| next.file.as_ref())];
    let read = |folder: &str, name: &str| {
        let saved = fs::read_to_string(library::document_path(project, folder, name, false)?)?;
        let revision = library::revision(&saved);
        anyhow::Ok((saved, revision))
    };
    let parts = ids(&base);
    let mut found = None;
    if let Some((folder, name, archived, id)) = places.iter().find(|(.., id)| id.is_some() && noted.contains(&id.as_ref())) {
        if *archived {
            return Ok(Found::Gone);
        }
        let (saved, revision) = read(folder, name)?;
        // Another canvas can be copied over this one, which writes into the same file.
        let ours = revision == note.base.revision || next.is_some_and(|next| next.revision == revision);
        if ours || parts.is_empty() || !parts.is_disjoint(&ids(&saved)) {
            found = Some((folder, name, id, revision));
        }
    }
    // Git and most editors save a canvas as a new file, so what it holds has to tell. A blank one
    // is like every other, and goes by its name only on a disk that cannot tell files apart.
    if found.is_none() {
        let there = note.path().ok().and_then(|path| identity(&path));
        let here = places
            .iter()
            .filter(|(.., archived, _)| !archived)
            .filter(|(folder, name, _, id)| (folder, name) == (&note.folder, &note.name) || (id.is_some() && *id == there))
            .min_by_key(|(folder, name, ..)| (folder, name) != (&note.folder, &note.name));
        if let Some((folder, name, _, id)) = here {
            let (saved, revision) = read(folder, name)?;
            let holds = ids(&saved);
            let last = next.is_some_and(|next| next.revision == revision) || (id.is_none() && revision == note.base.revision);
            if !parts.is_disjoint(&holds) || (last && (id.is_none() || !holds.is_empty())) {
                found = Some((folder, name, id, revision));
            }
        }
    }
    let Some((folder, name, id, revision)) = found else { return Ok(Found::Gone) };
    // Still the file from before the save, so the draft never reached it.
    let unsaved = if id.is_some() { *id == note.source } else { revision == note.base.revision };
    if revision == note.content.revision || (note.keeping && !unsaved) {
        return Ok(Found::Kept);
    }
    Ok(Found::At((note.project.clone(), folder.clone(), name.clone())))
}

/// Clear away drafts of `key` that were never offered, now that a newer one is answered.
/// `live` are the drafts this server holds.
pub(super) fn forget_older(dir: &Path, key: &CanvasKey, live: &HashSet<String>) -> Result<()> {
    for entry in fs::read_dir(dir)?.flatten() {
        let Some(left) = Left::read(dir, &entry).filter(|left| !live.contains(&left.files.id)) else { continue };
        let Ok(note) = &left.note else { continue };
        if note.project == key.0 && matches!(find(&left.files, note), Ok(Found::At(at)) if at == *key) {
            left.remove();
        }
    }
    Ok(())
}

/// The ids of what a canvas holds. Two canvases share one only as versions of one another.
fn ids(raw: &str) -> HashSet<String> {
    #[derive(Deserialize)]
    struct Item {
        id: String,
    }
    #[derive(Deserialize)]
    struct Page {
        id: String,
        #[serde(default)]
        comments: Vec<Item>,
        #[serde(default)]
        strokes: Vec<Item>,
    }
    #[derive(Deserialize)]
    struct Ids {
        #[serde(default)]
        elements: Vec<Item>,
        #[serde(default)]
        tokens: Vec<Item>,
        #[serde(default)]
        pages: Vec<Page>,
    }
    let Ok(ids) = serde_json::from_str::<Ids>(raw) else { return HashSet::new() };
    let pages = ids.pages.into_iter().flat_map(|page| [Item { id: page.id }].into_iter().chain(page.comments).chain(page.strokes));
    let all = ids.elements.into_iter().chain(ids.tokens).chain(pages);
    all.map(|item| item.id).filter(|id| id != FIRST_PAGE).collect()
}
