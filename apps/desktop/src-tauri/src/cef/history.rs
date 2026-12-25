//! Each session's browser history: the pages its tabs landed on, newest
//! first, for the empty state's recent list and the URL bar's suggestions.
//!
//! **Kept in a directory of the session's own** (`sessions/<id>`), apart from
//! the profile every session shares, so settling or deleting the session takes
//! it and leaves the logins. **Carbon's record, not
//! Chromium's**: Chromium keeps one in the profile's `History`, but that is
//! SQLite held under an exclusive lock while the profile is open, so reading
//! it would cost a new dependency and a file copy per read.
//!
//! **The session's tab strip lives beside it** (`carbon-tabs.json`), written by
//! the same thread, so a quit — an update's relaunch included — reopens on
//! the tabs it left rather than on an empty pane.

use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub(super) const FILE: &str = "carbon-history.json";
const CAP: usize = 200;
pub(super) const STRIP_FILE: &str = "carbon-tabs.json";

/// A session's tabs as they stood, in strip order.
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Strip {
    pub tabs: Vec<SavedTab>,
    /// Index into `tabs`.
    #[serde(default)]
    pub active: Option<usize>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct SavedTab {
    pub url: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub favicon: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Visit {
    pub url: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub favicon: String,
    pub visits: u32,
    /// Unix milliseconds.
    pub last: u64,
}

static HISTORY: Mutex<Option<HashMap<String, Vec<Visit>>>> = Mutex::new(None);
/// Sessions whose list changed since the writer last ran.
static DIRTY: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
static WRITER: OnceLock<mpsc::Sender<()>> = OnceLock::new();
/// Strips waiting for the writer, the newest per session.
static STRIPS: Mutex<BTreeMap<String, Strip>> = Mutex::new(BTreeMap::new());
static FLUSHING: Mutex<()> = Mutex::new(());
/// How long the writer gathers changes before it writes, so a page cycling
/// its title costs one write a second rather than one per title.
const WRITE_AFTER: Duration = Duration::from_secs(1);

fn dir(session: &str) -> PathBuf {
    super::browser_dir().join(super::automation::SESSIONS).join(session)
}

fn path(session: &str) -> PathBuf {
    dir(session).join(FILE)
}

fn write(path: PathBuf, bytes: Vec<u8>) {
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(path, bytes);
}

/// Moves a session's files from its old profile to where they are kept now.
/// Both are there where an older Carbon ran again after the first move: the
/// visits of each count, and the tabs that were left last. None stays in
/// `old`, whose directory may have to: the next launch would bring back what
/// was cleared since. Answers false where one did.
pub(super) fn adopt(old: &Path, new: &Path) -> bool {
    let (visits, strip) = (
        take::<Vec<Visit>>(&old.join(FILE), &new.join(FILE), |mine, theirs, _| joined(mine, theirs)),
        take::<Strip>(&old.join(STRIP_FILE), &new.join(STRIP_FILE), |mine, theirs, newer| if newer { theirs } else { mine }),
    );
    visits.and(strip).is_ok()
}

/// Moves one file, made one with what is there by `both`, which is told
/// whether the second was written last. A damaged one is set aside, and never
/// takes the place of one that can be read.
fn take<T: Serialize + DeserializeOwned>(from: &Path, to: &Path, both: impl FnOnce(T, T, bool) -> T) -> std::io::Result<()> {
    // None where there is no file, and an error where it can't be told.
    let kept = |path: &Path| match std::fs::read(path) {
        Ok(bytes) => Ok(Some(serde_json::from_slice::<T>(&bytes).ok())),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    };
    let Some(theirs) = kept(from)? else { return Ok(()) };
    if let Some(dir) = to.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let Some(theirs) = theirs else { return std::fs::rename(from, damaged(to)) };
    match kept(to)? {
        Some(Some(mine)) => {
            let newer = std::fs::metadata(from)?.modified()? > std::fs::metadata(to)?.modified()?;
            let temp = to.with_extension("tmp");
            std::fs::write(&temp, serde_json::to_vec(&both(mine, theirs, newer))?)?;
            std::fs::rename(temp, to)?;
            return std::fs::remove_file(from);
        }
        Some(None) => std::fs::rename(to, damaged(to))?,
        None => {}
    }
    std::fs::rename(from, to)
}

fn damaged(path: &Path) -> PathBuf {
    path.with_extension("damaged")
}

/// Two histories of one session as one, the newest visit first.
fn joined(mut mine: Vec<Visit>, theirs: Vec<Visit>) -> Vec<Visit> {
    for theirs in theirs {
        match mine.iter_mut().find(|v| v.url == theirs.url) {
            Some(v) => {
                let visits = v.visits.max(theirs.visits);
                if theirs.last > v.last {
                    *v = theirs;
                }
                v.visits = visits;
            }
            None => mine.push(theirs),
        }
    }
    mine.sort_by_key(|v| std::cmp::Reverse(v.last));
    mine.truncate(CAP);
    mine
}

fn read(session: &str) -> Vec<Visit> {
    std::fs::read(path(session)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn with<R>(session: &str, f: impl FnOnce(&mut Vec<Visit>) -> R) -> R {
    let mut guard = HISTORY.lock().unwrap();
    let list = guard.get_or_insert_with(HashMap::new).entry(session.to_string()).or_insert_with(|| read(session));
    f(list)
}

/// Marks the list for the writer, which is a thread of its own: these are
/// called from CEF's display handlers on the main thread, where a disk
/// write is a pause in the whole window. The quit writes whatever is still
/// waiting (`flush`).
fn save(session: &str) {
    DIRTY.lock().unwrap().insert(session.to_string());
    ping();
}

fn ping() {
    let tx = WRITER.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<()>();
        let _ = std::thread::Builder::new().name("browser-history".into()).spawn(move || {
            while rx.recv().is_ok() {
                std::thread::sleep(WRITE_AFTER);
                while rx.try_recv().is_ok() {}
                flush();
            }
        });
        tx
    });
    let _ = tx.send(());
}

/// An empty strip removes the file rather than writing one, or the last tab
/// closing after a settle would bring the session's directory back. Also run at quit, or a tab opened in the last second would not come back.
pub fn flush() {
    // Held over the writes too, so the quit's flush waits for one the writer
    // thread already took off the queue rather than finding it empty.
    let _held = FLUSHING.lock().unwrap();
    let strips = std::mem::take(&mut *STRIPS.lock().unwrap());
    for (session, strip) in strips {
        let file = dir(&session).join(STRIP_FILE);
        if strip.tabs.is_empty() {
            let _ = std::fs::remove_file(file);
        } else if let Ok(bytes) = serde_json::to_vec(&strip) {
            write(file, bytes);
        }
    }
    let dirty = std::mem::take(&mut *DIRTY.lock().unwrap());
    for session in dirty {
        let list = HISTORY.lock().unwrap().as_ref().and_then(|m| m.get(&session).cloned());
        if let Some(bytes) = list.and_then(|l| serde_json::to_vec(&l).ok()) {
            write(path(&session), bytes);
        }
    }
}

/// A main frame committed `url`. Only web pages count: `about:blank`, a
/// `data:` page or DevTools is nowhere the reader would go back to.
pub fn visit(session: &str, url: &str) {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return;
    }
    let last = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    with(session, |list| {
        record(list, url, last);
        save(session);
    });
}

fn record(list: &mut Vec<Visit>, url: &str, last: u64) {
    let entry = match list.iter().position(|v| v.url == url) {
        Some(i) => {
            let mut v = list.remove(i);
            v.visits += 1;
            v.last = last;
            v
        }
        None => Visit { url: url.into(), title: String::new(), favicon: String::new(), visits: 1, last },
    };
    list.insert(0, entry);
    list.truncate(CAP);
}

/// The page at `url` reported its title or icon. Written only where it moved,
/// since a page animating its title would otherwise rewrite the file per frame.
pub fn describe(session: &str, url: &str, title: Option<&str>, favicon: Option<&str>) {
    with(session, |list| {
        let Some(v) = list.iter_mut().find(|v| v.url == url) else { return };
        let mut moved = false;
        if let Some(t) = title.filter(|t| !t.is_empty() && *t != v.title) {
            v.title = t.into();
            moved = true;
        }
        if let Some(f) = favicon.filter(|f| !f.is_empty() && *f != v.favicon) {
            v.favicon = f.into();
            moved = true;
        }
        if moved {
            save(session);
        }
    });
}

/// Read from memory where the session has a list there, else from disk
/// without keeping it: a read landing between `forget` and the profile's
/// removal would otherwise hold the old list for the session's next life.
pub fn list(session: &str) -> Vec<Visit> {
    let cached = HISTORY.lock().unwrap().as_ref().and_then(|m| m.get(session).cloned());
    cached.unwrap_or_else(|| read(session))
}

/// Drops the in-memory copy, any write pending for it and the files, for a
/// session being settled, or an unsettled one would be handed the history it
/// was settled with. The server removes the files too; this one runs under
/// the writer's lock, so a write already under way cannot land after it.
pub fn forget(session: &str) {
    let _held = FLUSHING.lock().unwrap();
    DIRTY.lock().unwrap().remove(session);
    STRIPS.lock().unwrap().remove(session);
    if let Some(map) = HISTORY.lock().unwrap().as_mut() {
        map.remove(session);
    }
    if uuid::Uuid::parse_str(session).is_ok() {
        let _ = std::fs::remove_dir_all(dir(session));
    }
}

/// Empties every session's history, keeping their open tabs, for "Clear
/// browsing data". An error names a file still there, after the rest went.
pub fn clear() -> std::io::Result<()> {
    let _held = FLUSHING.lock().unwrap();
    DIRTY.lock().unwrap().clear();
    *HISTORY.lock().unwrap() = None;
    let root = super::browser_dir();
    // Also what `adopt` has yet to move out of a session's old profile.
    let sessions = root.join(super::automation::SESSIONS);
    clear_in(&sessions).and(left_behind_links(&sessions)).and(clear_in(&root))
}

/// Whether this is a directory and no link to one.
pub(super) fn own_dir(entry: &std::fs::DirEntry) -> bool {
    entry.file_type().is_ok_and(|kind| kind.is_dir())
}

/// A session's folder that is a link is read through and never cleared through,
/// so its history is still there and the reader has to hear of it.
fn left_behind_links(sessions: &Path) -> std::io::Result<()> {
    for entry in std::fs::read_dir(sessions).into_iter().flatten().flatten() {
        if entry.file_type().is_ok_and(|kind| !kind.is_symlink()) {
            continue;
        }
        let path = entry.path();
        for file in [path.join(FILE), damaged(&path.join(FILE))] {
            // Not being able to look is no sign of nothing there.
            let there = file.try_exists().or_else(|e| if e.kind() == ErrorKind::NotADirectory { Ok(false) } else { Err(e) })?;
            if there {
                return Err(std::io::Error::other(format!("{} is a link to another folder", path.display())));
            }
        }
    }
    Ok(())
}

fn clear_in(sessions: &Path) -> std::io::Result<()> {
    let missing_is_fine = |e: std::io::Error| if e.kind() == ErrorKind::NotFound { Ok(()) } else { Err(e) };
    let entries = match std::fs::read_dir(sessions) {
        Ok(entries) => entries,
        Err(e) => return missing_is_fine(e),
    };
    let mut cleared = Ok(());
    // Not through a link: what it leads to is not Carbon's.
    for entry in entries.filter(|e| e.as_ref().map_or(true, own_dir)) {
        let gone = |path: PathBuf| std::fs::remove_file(path).or_else(missing_is_fine);
        let removed = entry.map(|e| e.path().join(FILE)).and_then(|file| gone(damaged(&file)).and(gone(file)));
        cleared = cleared.and(removed);
    }
    cleared
}

/// Queues a session's strip for the writer.
pub fn save_strip(session: &str, strip: Strip) {
    STRIPS.lock().unwrap().insert(session.to_string(), strip);
    ping();
}

/// The strip a session had when it was last written.
pub fn read_strip(session: &str) -> Option<Strip> {
    let bytes = std::fs::read(dir(session).join(STRIP_FILE)).ok()?;
    serde_json::from_slice(&bytes).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_revisit_moves_to_the_front_and_counts() {
        let mut list = Vec::new();
        record(&mut list, "https://a.test/", 1);
        record(&mut list, "https://b.test/", 2);
        record(&mut list, "https://a.test/", 3);
        assert_eq!(list.iter().map(|v| v.url.as_str()).collect::<Vec<_>>(), ["https://a.test/", "https://b.test/"]);
        assert_eq!((list[0].visits, list[0].last), (2, 3));
    }

    #[test]
    fn a_clear_removes_what_it_can_and_reports_the_rest() {
        let sessions = std::env::temp_dir().join(format!("carbon-history-{}", uuid::Uuid::new_v4()));
        assert!(clear_in(&sessions).is_ok(), "nothing kept yet");
        for id in ["a", "b", "strip-only"] {
            std::fs::create_dir_all(sessions.join(id)).unwrap();
        }
        std::fs::write(sessions.join("b").join(FILE), "[]").unwrap();
        std::fs::write(damaged(&sessions.join("a").join(FILE)), "[{").unwrap();
        std::fs::write(sessions.join("strip-only").join(STRIP_FILE), "{}").unwrap();
        std::fs::write(sessions.join("a file beside them"), "").unwrap();
        let elsewhere = std::env::temp_dir().join(format!("carbon-elsewhere-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&elsewhere).unwrap();
        std::fs::write(elsewhere.join(FILE), "[]").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&elsewhere, sessions.join("link")).unwrap();
        assert!(clear_in(&sessions).is_ok());
        assert!(!damaged(&sessions.join("a").join(FILE)).exists());
        assert!(elsewhere.join(FILE).exists(), "not through a link");
        #[cfg(unix)]
        assert!(left_behind_links(&sessions).unwrap_err().to_string().contains("is a link"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let allow = |mode| std::fs::set_permissions(&elsewhere, std::fs::Permissions::from_mode(mode)).unwrap();
            allow(0o000);
            let unseen = left_behind_links(&sessions);
            allow(0o755);
            assert!(unseen.is_err(), "a folder it cannot look in may hold some");
            std::os::unix::fs::symlink(sessions.join("a file beside them"), sessions.join("link to a file")).unwrap();
            std::os::unix::fs::symlink(sessions.join("nowhere"), sessions.join("link to nothing")).unwrap();
        }
        std::fs::remove_file(elsewhere.join(FILE)).unwrap();
        assert!(left_behind_links(&sessions).is_ok());
        std::fs::remove_dir_all(elsewhere).unwrap();
        assert!(!sessions.join("b").join(FILE).exists());
        assert!(sessions.join("strip-only").join(STRIP_FILE).exists());

        // A directory in the file's place cannot be removed as one.
        std::fs::create_dir_all(sessions.join("a").join(FILE)).unwrap();
        std::fs::write(sessions.join("b").join(FILE), "[]").unwrap();
        assert!(clear_in(&sessions).is_err());
        assert!(!sessions.join("b").join(FILE).exists());
        std::fs::remove_dir_all(sessions).unwrap();
    }

    #[test]
    fn the_list_is_capped() {
        let mut list = Vec::new();
        for i in 0..CAP + 5 {
            record(&mut list, &format!("https://{i}.test/"), i as u64);
        }
        assert_eq!(list.len(), CAP);
        assert_eq!(list[0].url, format!("https://{}.test/", CAP + 4));
    }
}
