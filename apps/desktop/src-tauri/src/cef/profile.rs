//! The one Chromium profile every session's tabs share, so a sign-in made in
//! one session holds in all of them and outlives each.
//!
//! **Clearing browsing data moves to a new profile rather than emptying this
//! one.** CEF can delete cookies but has no call for the rest of what keeps a
//! site signed in: local storage, IndexedDB, service workers, cache. The old
//! directory is named in `retired` before anything else happens, so a crash or
//! a file Chromium still holds leaves it to be removed at the next launch.

use super::{automation, browser_dir, history};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const FILE: &str = "carbon-profile.json";
const FIRST: &str = "profile-main";

/// Held over each read and write of `FILE`, which the clear and its delayed
/// purge both rewrite.
static LOCK: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize, Debug, PartialEq)]
struct Profiles {
    current: String,
    #[serde(default)]
    retired: Vec<String>,
}

/// A name from the file is joined to a path that is later deleted, so only
/// the shapes written here are taken.
fn ours(name: &str) -> bool {
    name.strip_prefix("profile-").is_some_and(|rest| rest == "main" || uuid::Uuid::parse_str(rest).is_ok())
}

fn read(root: &Path) -> Profiles {
    let mut found = std::fs::read(root.join(FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Profiles>(&bytes).ok())
        .filter(|p| ours(&p.current))
        .unwrap_or(Profiles { current: FIRST.into(), retired: Vec::new() });
    found.retired.retain(|name| ours(name) && *name != found.current);
    found
}

fn write(root: &Path, profiles: &Profiles) -> std::io::Result<()> {
    std::fs::create_dir_all(root)?;
    let temp = root.join(format!("{FILE}.tmp"));
    std::fs::write(&temp, serde_json::to_vec(profiles)?)?;
    std::fs::rename(temp, root.join(FILE))
}

/// The shared profile's directory: a direct child of `root_cache_path`, not
/// deeper, or Chromium refuses it ("Cannot create profile at path") and the
/// tab silently lands in the default profile.
pub fn dir() -> PathBuf {
    let _held = LOCK.lock().unwrap();
    let root = browser_dir();
    root.join(read(&root).current)
}

/// Retires the current profile and names a new one. The old directory is
/// removed by `purge`, once its tabs have closed.
pub fn rotate() -> Result<(), String> {
    let _held = LOCK.lock().unwrap();
    rotate_in(&browser_dir()).map_err(|e| format!("could not clear browsing data: {e}"))
}

fn rotate_in(root: &Path) -> std::io::Result<()> {
    let mut profiles = read(root);
    let old = std::mem::replace(&mut profiles.current, format!("profile-{}", uuid::Uuid::new_v4()));
    profiles.retired.push(old);
    write(root, &profiles)
}

/// Removes every retired profile. `last` is the launch's call, made before
/// Chromium runs, and only that one forgets the names: while the app is up a
/// closing tab can still write its directory back.
///
/// The removal runs with the lock released: it can be hundreds of megabytes,
/// and a tab opening on the main thread takes that lock.
pub fn purge(last: bool) {
    purge_in(&browser_dir(), last);
}

fn purge_in(root: &Path, last: bool) {
    let retired = {
        let _held = LOCK.lock().unwrap();
        read(root).retired
    };
    for name in &retired {
        let _ = std::fs::remove_dir_all(root.join(name));
    }
    if last && !retired.is_empty() {
        let _held = LOCK.lock().unwrap();
        // Read again, since a clear may have retired another meanwhile.
        let mut profiles = read(root);
        profiles.retired.retain(|name| !retired.contains(name) || root.join(name).exists());
        let _ = write(root, &profiles);
    }
}

/// Moves each session's tabs and history out of the profile it had to itself
/// before sessions shared one, then removes that profile. Before Chromium
/// starts, which is the only time nothing holds them.
pub fn migrate() {
    migrate_in(&browser_dir());
}

fn migrate_in(root: &Path) {
    let Ok(entries) = std::fs::read_dir(root) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let old = entry.path();
        // Views with a browser of their own, the Board's among them, are not
        // named by a uuid; what Carbon kept in the profile gives those away.
        if uuid::Uuid::parse_str(&name).is_err() && ![history::FILE, history::STRIP_FILE].iter().any(|f| old.join(f).exists()) {
            continue;
        }
        let new = root.join(automation::SESSIONS).join(&name);
        let mut moved = true;
        for file in [history::FILE, history::STRIP_FILE] {
            if old.join(file).exists() && !new.join(file).exists() {
                moved &= std::fs::create_dir_all(&new).and_then(|()| std::fs::rename(old.join(file), new.join(file))).is_ok();
            }
        }
        // A file that would not move is the only copy, so the next launch
        // tries again. `Preferences` sits at the top of a profile and
        // `Local State` at the top of a whole user-data directory, which is
        // the headless browser's: the server may be running on it, or have
        // made it a moment ago and written neither.
        if moved && old.join("Preferences").exists() && !old.join("Local State").exists() {
            automation::discard(old);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn root() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("carbon-profile-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_clear_moves_on_and_removes_only_what_it_retired() {
        let root = root();
        let first = read(&root).current;
        assert_eq!(first, FIRST);
        for name in [first.as_str(), "profile-other", "recordings"] {
            std::fs::create_dir_all(root.join(name)).unwrap();
        }
        rotate_in(&root).unwrap();
        let next = read(&root);
        assert_ne!(next.current, first);
        assert_eq!(next.retired, [first.clone()]);

        std::fs::create_dir_all(root.join(&next.current)).unwrap();
        purge_in(&root, false);
        assert!(!root.join(&first).exists());
        // A tab closing late wrote it back; the launch still knows to look.
        std::fs::create_dir_all(root.join(&first)).unwrap();
        purge_in(&root, true);
        assert!(!root.join(&first).exists());
        assert_eq!(read(&root), Profiles { current: next.current.clone(), retired: vec![] });
        for kept in [next.current.as_str(), "profile-other", "recordings"] {
            assert!(root.join(kept).exists(), "{kept}");
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_name_that_is_a_path_is_never_deleted() {
        let root = root();
        std::fs::create_dir_all(root.join("recordings")).unwrap();
        std::fs::write(
            root.join(FILE),
            r#"{"current":"profile-main","retired":["../x","recordings","profile-../x","profile-main",""]}"#,
        )
        .unwrap();
        assert_eq!(read(&root).retired, Vec::<String>::new());
        std::fs::write(root.join(FILE), r#"{"current":"../../elsewhere"}"#).unwrap();
        assert_eq!(read(&root).current, FIRST);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_session_keeps_its_tabs_and_history_when_its_profile_goes() {
        let root = root();
        let (cef, headless) = (uuid::Uuid::new_v4().to_string(), uuid::Uuid::new_v4().to_string());
        let named = "board-workspace".to_string();
        for id in [&cef, &headless, &named] {
            std::fs::create_dir_all(root.join(id)).unwrap();
            std::fs::write(root.join(id).join(history::FILE), "[]").unwrap();
            std::fs::write(root.join(id).join(history::STRIP_FILE), "{}").unwrap();
            std::fs::write(root.join(id).join("Preferences"), "{}").unwrap();
        }
        std::fs::write(root.join(&headless).join("Local State"), "{}").unwrap();
        let starting = root.join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir_all(&starting).unwrap();
        std::fs::create_dir_all(root.join("recordings")).unwrap();
        migrate_in(&root);
        for id in [&cef, &headless, &named] {
            let kept = root.join(automation::SESSIONS).join(id);
            assert!(kept.join(history::FILE).exists() && kept.join(history::STRIP_FILE).exists());
        }
        assert!(!root.join(&cef).exists() && !root.join(&named).exists());
        assert!(root.join(&headless).exists(), "the headless browser's own directory stays");
        assert!(starting.exists(), "a headless browser that has written nothing yet");
        assert!(root.join("recordings").exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_profile_whose_files_would_not_move_is_kept() {
        let root = root();
        let id = uuid::Uuid::new_v4().to_string();
        std::fs::create_dir_all(root.join(&id)).unwrap();
        for file in [history::FILE, "Preferences"] {
            std::fs::write(root.join(&id).join(file), "[]").unwrap();
        }
        // A file where the directory should go, so nothing can be made in it.
        std::fs::write(root.join(automation::SESSIONS), "").unwrap();
        migrate_in(&root);
        assert!(root.join(&id).join(history::FILE).exists());

        std::fs::remove_file(root.join(automation::SESSIONS)).unwrap();
        migrate_in(&root);
        assert!(root.join(automation::SESSIONS).join(&id).join(history::FILE).exists());
        assert!(!root.join(&id).exists());
        std::fs::remove_dir_all(root).unwrap();
    }
}
