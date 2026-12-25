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
    /// Names what the draft holds, so an answer to one its agent has since continued is refused.
    pub(super) token: String,
    /// The saved canvas `content` was last put onto. The two only ever change together.
    pub(super) base: Text,
    pub(super) content: Text,
    /// The canvas file itself, whatever it is called. `None` where the disk cannot tell.
    source: Option<String>,
    /// Set just before the draft is saved to its canvas. A server that dies between that and
    /// removing the draft must not offer it again.
    pub(super) keeping: bool,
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

    fn path(&self) -> Result<PathBuf> {
        library::document_path(Path::new(&self.project), &self.folder, &self.name, false)
    }
}

/// Tells one file from another through a rename. With the time it was made, since a deleted
/// file's number is given to the next one.
fn identity(path: &Path) -> Option<String> {
    let made = path.metadata().ok()?.created().ok()?.duration_since(UNIX_EPOCH).ok()?;
    #[cfg(unix)]
    let number = std::os::unix::fs::MetadataExt::ino(&path.metadata().ok()?);
    #[cfg(windows)]
    let (_, number) = crate::store::windows_files::identity(path).ok()?;
    Some(format!("{number}-{}", made.as_nanos()))
}

/// One draft's files.
#[derive(Clone)]
pub(super) struct Files {
    dir: PathBuf,
    id: String,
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
    let mut left = Vec::new();
    for entry in fs::read_dir(dir)?.flatten() {
        let file = entry.file_name().to_string_lossy().into_owned();
        let Some(id) = file.strip_suffix(".json") else { continue };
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
        left.push(Left {
            files: Files { dir: dir.to_owned(), id: id.to_owned() },
            note: read(),
            written: entry.metadata().and_then(|meta| meta.modified()).unwrap_or(UNIX_EPOCH),
        });
    }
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
/// It is offered on that canvas alone, never on another that has taken the name.
pub(super) fn find(files: &Files, note: &Note) -> Result<Found> {
    let (base, content) = (files.read_text(&note.base)?, files.read_text(&note.content)?);
    ensure!(
        library::revision(&base) == note.base.revision && library::revision(&content) == note.content.revision,
        "The stored canvas draft is damaged"
    );
    let project = Path::new(&note.project);
    let look = |folder: &str, name: &str| {
        let path = library::document_path(project, folder, name, false).ok()?;
        let saved = fs::read_to_string(&path).ok()?;
        Some(((note.project.clone(), folder.to_owned(), name.to_owned()), identity(&path), saved))
    };
    let here = look(&note.folder, &note.name);
    if note.base.revision == note.content.revision
        || here.as_ref().is_some_and(|(.., saved)| library::revision(saved) == note.content.revision)
    {
        return Ok(Found::Kept);
    }
    let known = |id: &Option<String>| id.is_some() && *id == note.source;
    let parts = ids(&base);
    // A blank canvas is like every other, so only its file can tell it apart.
    let same = |id: &Option<String>, saved: &str| match parts.is_empty() {
        true => known(id) || (note.source.is_none() && saved == base),
        false => !parts.is_disjoint(&ids(saved)),
    };
    let found = match here.filter(|(_, id, saved)| same(id, saved)) {
        Some(found) => Some(found),
        // Renamed or moved by hand, which leaves the file itself the same.
        None => library::inventory(project)?
            .live()
            .filter(|(folder, name)| {
                library::document_path(project, folder, name, false).is_ok_and(|path| known(&identity(&path)))
            })
            .find_map(|(folder, name)| look(&folder, &name).filter(|(_, id, saved)| same(id, saved))),
    };
    let Some((key, id, saved)) = found else { return Ok(Found::Gone) };
    // Saving a canvas replaces its file, so the one noted before the save is no longer there.
    let replaced = if note.source.is_some() { !known(&id) } else { saved != base };
    Ok(if note.keeping && replaced { Found::Kept } else { Found::At(key) })
}

/// The ids of a canvas's layers, tokens and pages. Two canvases share one only as versions of one another.
fn ids(raw: &str) -> HashSet<String> {
    #[derive(Deserialize)]
    struct Item {
        id: String,
    }
    #[derive(Deserialize)]
    struct Ids {
        #[serde(default)]
        elements: Vec<Item>,
        #[serde(default)]
        tokens: Vec<Item>,
        #[serde(default)]
        pages: Vec<Item>,
    }
    let Ok(ids) = serde_json::from_str::<Ids>(raw) else { return HashSet::new() };
    let all = ids.elements.into_iter().chain(ids.tokens).chain(ids.pages);
    all.map(|item| item.id).filter(|id| id != FIRST_PAGE).collect()
}
