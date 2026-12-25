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
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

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

/// Only a missing file means the first profile. Going back to that one over a
/// file that can't be read could bring back what a clear took away, so a
/// damaged one is set aside for a profile of its own, and none is deleted.
fn read(root: &Path) -> std::io::Result<Profiles> {
    let bytes = match std::fs::read(root.join(FILE)) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Profiles { current: FIRST.into(), retired: Vec::new() }),
        Err(e) => return Err(e),
    };
    match serde_json::from_slice::<Profiles>(&bytes).ok().filter(|p| ours(&p.current)) {
        Some(mut found) => {
            found.retired.retain(|name| ours(name) && *name != found.current);
            Ok(found)
        }
        None => {
            eprintln!("cef: {FILE} is damaged, so the browser starts on a new profile");
            std::fs::copy(root.join(FILE), root.join(format!("{FILE}.damaged")))?;
            let fresh = Profiles { current: fresh(), retired: Vec::new() };
            write(root, &fresh)?;
            Ok(fresh)
        }
    }
}

fn fresh() -> String {
    format!("profile-{}", uuid::Uuid::new_v4())
}

/// The profile while the file can't be read, one for as long as Carbon runs.
static SPARE: LazyLock<String> = LazyLock::new(fresh);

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
    root.join(read(&root).map_or_else(|_| SPARE.clone(), |p| p.current))
}

/// Retires the current profile and names a new one. The old directory is
/// removed by `purge`, once its tabs have closed.
pub fn rotate() -> Result<(), String> {
    let _held = LOCK.lock().unwrap();
    rotate_in(&browser_dir()).map_err(|e| format!("could not clear browsing data: {e}"))
}

fn rotate_in(root: &Path) -> std::io::Result<()> {
    let mut profiles = read(root)?;
    let old = std::mem::replace(&mut profiles.current, fresh());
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
        let Ok(profiles) = read(root) else { return };
        profiles.retired
    };
    for name in &retired {
        let _ = std::fs::remove_dir_all(root.join(name));
    }
    if last && !retired.is_empty() {
        let _held = LOCK.lock().unwrap();
        // Read again, since a clear may have retired another meanwhile.
        let Ok(mut profiles) = read(root) else { return };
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
    for entry in entries.flatten().filter(history::own_dir) {
        let name = entry.file_name().to_string_lossy().into_owned();
        let old = entry.path();
        // Views with a browser of their own, the Board's among them, are not
        // named by a uuid; what Carbon kept in the profile gives those away.
        if uuid::Uuid::parse_str(&name).is_err() && ![history::FILE, history::STRIP_FILE].iter().any(|f| old.join(f).exists()) {
            continue;
        }
        let new = root.join(automation::SESSIONS).join(&name);
        let moved = history::adopt(&old, &new);
        // One that would not move is the only copy, so the next launch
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
        let first = read(&root).unwrap().current;
        assert_eq!(first, FIRST);
        for name in [first.as_str(), "profile-other", "recordings"] {
            std::fs::create_dir_all(root.join(name)).unwrap();
        }
        rotate_in(&root).unwrap();
        let next = read(&root).unwrap();
        assert_ne!(next.current, first);
        assert_eq!(next.retired, [first.clone()]);

        std::fs::create_dir_all(root.join(&next.current)).unwrap();
        purge_in(&root, false);
        assert!(!root.join(&first).exists());
        // A tab closing late wrote it back; the launch still knows to look.
        std::fs::create_dir_all(root.join(&first)).unwrap();
        purge_in(&root, true);
        assert!(!root.join(&first).exists());
        assert_eq!(read(&root).unwrap(), Profiles { current: next.current.clone(), retired: vec![] });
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
        assert_eq!(read(&root).unwrap().retired, Vec::<String>::new());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_damaged_file_never_brings_back_the_first_profile() {
        let root = root();
        std::fs::create_dir_all(root.join(FIRST)).unwrap();
        for damaged in [r#"{"current":"../../elsewhere"}"#, r#"{"current":"prof"#, ""] {
            std::fs::write(root.join(FILE), damaged).unwrap();
            let now = read(&root).unwrap().current;
            assert!(ours(&now) && now != FIRST);
            assert_eq!(read(&root).unwrap().current, now, "the same from then on");
            assert_eq!(std::fs::read_to_string(root.join(format!("{FILE}.damaged"))).unwrap(), damaged);
        }
        purge_in(&root, true);
        assert!(root.join(FIRST).exists());

        // There and not to be read: nothing is decided, and nothing cleared.
        std::fs::remove_file(root.join(FILE)).unwrap();
        std::fs::create_dir(root.join(FILE)).unwrap();
        assert!(read(&root).is_err() && rotate_in(&root).is_err());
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
            std::fs::write(root.join(id).join(history::STRIP_FILE), r#"{"tabs":[]}"#).unwrap();
            std::fs::write(root.join(id).join("Preferences"), "{}").unwrap();
        }
        std::fs::write(root.join(&headless).join("Local State"), "{}").unwrap();
        let starting = root.join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir_all(&starting).unwrap();
        std::fs::create_dir_all(root.join("recordings")).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(root.join("elsewhere"), root.join(uuid::Uuid::new_v4().to_string())).unwrap();
        std::fs::create_dir_all(root.join("elsewhere/inside")).unwrap();
        std::fs::write(root.join("elsewhere/Preferences"), "{}").unwrap();
        migrate_in(&root);
        assert!(root.join("elsewhere/Preferences").exists());
        #[cfg(unix)]
        assert_eq!(std::fs::read_dir(&root).unwrap().flatten().filter(|e| e.file_type().unwrap().is_symlink()).count(), 1, "a link is left alone");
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
    fn two_copies_of_a_history_become_one() {
        let root = root();
        let id = uuid::Uuid::new_v4().to_string();
        let (old, new) = (root.join(&id), root.join(automation::SESSIONS).join(&id));
        let write = |dir: &Path, file: &str, text: &str| {
            std::fs::create_dir_all(dir).unwrap();
            std::fs::write(dir.join(file), text).unwrap();
        };
        write(&new, history::FILE, r#"[{"url":"https://a.test/","title":"A","visits":2,"last":5},{"url":"https://b.test/","visits":1,"last":3}]"#);
        write(&new, history::STRIP_FILE, r#"{"tabs":[{"url":"https://b.test/"}]}"#);
        // An older Carbon was run again, and went on with its own.
        std::thread::sleep(std::time::Duration::from_millis(20));
        write(&old, history::FILE, r#"[{"url":"https://c.test/","visits":1,"last":9},{"url":"https://a.test/","title":"A now","visits":4,"last":8}]"#);
        write(&old, history::STRIP_FILE, r#"{"tabs":[{"url":"https://c.test/"}]}"#);
        write(&old, "Preferences", "{}");
        migrate_in(&root);
        let visits: Vec<history::Visit> = serde_json::from_slice(&std::fs::read(new.join(history::FILE)).unwrap()).unwrap();
        let seen: Vec<_> = visits.iter().map(|v| (v.url.as_str(), v.title.as_str(), v.visits, v.last)).collect();
        assert_eq!(seen, [("https://c.test/", "", 1, 9), ("https://a.test/", "A now", 4, 8), ("https://b.test/", "", 1, 3)]);
        assert!(std::fs::read_to_string(new.join(history::STRIP_FILE)).unwrap().contains("c.test"), "the tabs left last");
        assert!(!old.exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn what_was_cleared_does_not_come_back_at_the_next_launch() {
        let root = root();
        let id = uuid::Uuid::new_v4().to_string();
        let (old, new) = (root.join(&id), root.join(automation::SESSIONS).join(&id));
        for (dir, site) in [(&old, "a"), (&new, "b")] {
            std::fs::create_dir_all(dir).unwrap();
            std::fs::write(dir.join(history::FILE), format!(r#"[{{"url":"https://{site}.test/","visits":1,"last":1}}]"#)).unwrap();
            std::fs::write(dir.join(history::STRIP_FILE), format!(r#"{{"tabs":[{{"url":"https://{site}.test/"}}]}}"#)).unwrap();
        }
        // Shared with the headless browser, so the directory itself stays.
        std::fs::write(old.join("Local State"), "{}").unwrap();
        migrate_in(&root);
        let visits: Vec<history::Visit> = serde_json::from_slice(&std::fs::read(new.join(history::FILE)).unwrap()).unwrap();
        assert_eq!(visits.len(), 2);
        assert!(!old.join(history::FILE).exists() && !old.join(history::STRIP_FILE).exists());
        std::fs::remove_file(new.join(history::FILE)).unwrap();
        migrate_in(&root);
        assert!(old.exists() && !new.join(history::FILE).exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_damaged_copy_never_replaces_one_that_can_be_read() {
        let (visit, strip) = (r#"[{"url":"https://a.test/","visits":1,"last":1}]"#, r#"{"tabs":[{"url":"https://a.test/"}]}"#);
        for old_is_damaged in [true, false] {
            let root = root();
            let id = uuid::Uuid::new_v4().to_string();
            let (old, new) = (root.join(&id), root.join(automation::SESSIONS).join(&id));
            let write = |dir: &Path, broken: bool| {
                std::fs::create_dir_all(dir).unwrap();
                for (file, text) in [(history::FILE, visit), (history::STRIP_FILE, strip)] {
                    std::fs::write(dir.join(file), if broken { &text[..9] } else { text }).unwrap();
                }
            };
            // The damaged one is written last.
            let (sound, broken) = if old_is_damaged { (&new, &old) } else { (&old, &new) };
            write(sound, false);
            std::thread::sleep(std::time::Duration::from_millis(20));
            write(broken, true);
            std::fs::write(old.join("Preferences"), "{}").unwrap();
            migrate_in(&root);
            assert_eq!(std::fs::read_to_string(new.join(history::FILE)).unwrap(), visit);
            assert_eq!(std::fs::read_to_string(new.join(history::STRIP_FILE)).unwrap(), strip);
            assert_eq!(std::fs::read_to_string(new.join("carbon-history.damaged")).unwrap(), visit[..9]);
            assert!(!old.exists());
            std::fs::remove_dir_all(root).unwrap();
        }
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
