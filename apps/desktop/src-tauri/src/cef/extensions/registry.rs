//! Which extensions are installed, in `browser/extensions/installed.json`, and
//! their files beside it, a directory a version.
//!
//! Chromium remembers none of this: every launch hands it the list again.

use super::access::Access;
use super::package::{is_id, is_version, Details, BUILDING};
use super::{bridge, fit};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const FILE: &str = "installed.json";
const BRIDGE: &str = "carbon";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Entry {
    pub id: String,
    pub name: String,
    pub description: String,
    pub version: String,
    pub icon: Option<String>,
    pub popup: Option<String>,
    pub options: Option<String>,
    pub access: Access,
    pub enabled: bool,
    /// For a password manager: whether it fills on pages, rather than Carbon.
    /// None until the reader has said.
    #[serde(default)]
    pub fills: Option<bool>,
    /// An update already on disk, taken up at the next launch.
    #[serde(default)]
    pub next: Option<Next>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Next {
    /// The entry as it will be.
    pub entry: Box<Entry>,
    /// False while it asks for more than the reader agreed to.
    pub agreed: bool,
    /// The package's `seal`, which a yes has to name.
    pub seal: String,
}

impl Entry {
    pub fn new(id: &str, details: Details) -> Self {
        let Details { name, version, description, icon, popup, options, access } = details;
        Self { id: id.into(), name, description, version, icon, popup, options, access, enabled: true, fills: None, next: None }
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Installed {
    pub extensions: Vec<Entry>,
    /// Whose data in the profile may still be there, until `forgotten`.
    #[serde(default)]
    removed: Vec<String>,
}

pub struct Registry {
    dir: PathBuf,
    lock: Mutex<()>,
}

impl Registry {
    pub fn at(dir: PathBuf) -> Self {
        Self { dir, lock: Mutex::new(()) }
    }

    pub fn files(&self, id: &str, version: &str) -> PathBuf {
        self.dir.join(id).join(version)
    }

    fn load(&self) -> Result<Installed, String> {
        let bytes = match std::fs::read(self.dir.join(FILE)) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Installed::default()),
            Err(e) => return Err(format!("Could not read the list of extensions: {e}")),
        };
        // An unreadable list is an error, never an empty one: the next write
        // would lose it, and a launch would delete every extension's files.
        let found: Installed = serde_json::from_slice(&bytes).map_err(|e| format!("The list of extensions is damaged: {e}"))?;
        // Both are joined to paths that are later deleted, and what the list
        // leaves out is deleted too, so one bad line spoils it whole.
        let sound = |e: &Entry| is_id(&e.id) && is_version(&e.version);
        let mut seen = HashSet::new();
        let whole = found.extensions.iter().all(|e| sound(e) && seen.insert(&e.id) && e.next.as_ref().is_none_or(|n| n.entry.id == e.id && sound(&n.entry)))
            // On both lists, its data would be deleted from under it.
            && found.removed.iter().all(|id| is_id(id) && !found.extensions.iter().any(|e| e.id == *id));
        if whole { Ok(found) } else { Err("The list of extensions is damaged.".into()) }
    }

    pub fn read(&self) -> Result<Vec<Entry>, String> {
        let _held = self.lock.lock().unwrap();
        Ok(self.load()?.extensions)
    }

    fn save(&self, installed: &Installed) -> Result<(), String> {
        let write = || -> std::io::Result<()> {
            std::fs::create_dir_all(&self.dir)?;
            let temp = self.dir.join(format!("{FILE}.tmp"));
            std::fs::write(&temp, serde_json::to_vec_pretty(installed)?)?;
            std::fs::rename(temp, self.dir.join(FILE))
        };
        write().map_err(|e| format!("Could not save the list of extensions: {e}"))
    }

    fn change<R>(&self, f: impl FnOnce(&mut Installed) -> R) -> Result<R, String> {
        let _held = self.lock.lock().unwrap();
        let mut installed = self.load()?;
        let answer = f(&mut installed);
        self.save(&installed)?;
        Ok(answer)
    }

    pub fn add(&self, entry: Entry) -> Result<(), String> {
        self.change(|all| {
            all.removed.retain(|id| *id != entry.id);
            all.extensions.retain(|e| e.id != entry.id);
            all.extensions.push(entry);
        })
    }

    pub fn update(&self, id: &str, f: impl FnOnce(&mut Entry)) -> Result<(), String> {
        self.change(|all| all.extensions.iter_mut().find(|e| e.id == id).map(f))?.ok_or_else(|| "That extension is gone.".into())
    }

    /// Whether `id` fills passwords on pages. One at most does.
    pub fn fill(&self, id: &str, on: bool) -> Result<(), String> {
        self.change(|all| {
            for entry in &mut all.extensions {
                if entry.id == id {
                    entry.fills = Some(on);
                } else if on && entry.fills == Some(true) {
                    entry.fills = Some(false);
                }
            }
        })
    }

    pub fn remove(&self, id: &str) -> Result<(), String> {
        self.change(|all| {
            all.extensions.retain(|e| e.id != id);
            if !all.removed.iter().any(|gone| gone == id) {
                all.removed.push(id.into());
            }
        })
    }

    /// Removed, with data that may still be there.
    pub fn leaving(&self) -> Result<Vec<String>, String> {
        let _held = self.lock.lock().unwrap();
        Ok(self.load()?.removed)
    }

    /// Nothing of a removed one is left.
    pub fn forgotten(&self, id: &str) -> Result<(), String> {
        self.change(|all| all.removed.retain(|gone| gone != id))
    }

    /// Readies everything for a launch, before Chromium starts: takes up the
    /// updates agreed to and clears away what was removed, from here and from
    /// `profile`. Answers with the directories to load, Carbon's own first.
    pub fn launch(&self, profile: &Path) -> Result<Vec<PathBuf>, String> {
        let _held = self.lock.lock().unwrap();
        let mut installed = self.load()?;
        for entry in &mut installed.extensions {
            let Some(next) = entry.next.take_if(|n| n.agreed) else { continue };
            // Its files may have been lost since; the old ones still run.
            if self.files(&entry.id, &next.entry.version).join("manifest.json").is_file() {
                *entry = Entry { enabled: entry.enabled, fills: entry.fills, next: None, ..*next.entry };
            }
        }
        // All of it, and what fails here, goes once Chromium runs (`clean`).
        for id in &installed.removed {
            let _ = forget(profile, id);
        }
        self.save(&installed)?;
        self.sweep(&installed);

        let own = self.dir.join(BRIDGE);
        bridge::write(&own).map_err(|e| format!("Could not write Carbon’s own extension: {e}"))?;
        let enabled = installed.extensions.iter().filter(|e| e.enabled).map(|e| self.files(&e.id, &e.version));
        // The shim is this build's, whichever build unpacked the rest.
        let ready = enabled.filter(|dir| dir.join("manifest.json").is_file() && fit::write_shim(dir).is_ok());
        Ok(std::iter::once(own).chain(ready).collect())
    }

    /// Deletes the files of extensions and versions no longer listed.
    fn sweep(&self, installed: &Installed) {
        let kept: HashSet<PathBuf> = installed
            .extensions
            .iter()
            .flat_map(|e| std::iter::once(&e.version).chain(e.next.as_ref().map(|n| &n.entry.version)).map(|v| self.files(&e.id, v)))
            .collect();
        for id in std::fs::read_dir(&self.dir).into_iter().flatten().flatten() {
            // Only what is named the way extensions are is anyone's to delete,
            // and never through a link.
            if !named(&id, is_id) {
                continue;
            }
            let version = |name: &str| is_version(name.strip_suffix(BUILDING).unwrap_or(name));
            for old in std::fs::read_dir(id.path()).into_iter().flatten().flatten().filter(|v| named(v, version) && !kept.contains(&v.path())) {
                let _ = std::fs::remove_dir_all(old.path());
            }
            // Refuses while a version is left in it.
            let _ = std::fs::remove_dir(id.path());
        }
    }
}

/// Whether this is a directory, and no link to one, whose name passes.
fn named(entry: &std::fs::DirEntry, passes: impl Fn(&str) -> bool) -> bool {
    entry.file_type().is_ok_and(|kind| kind.is_dir()) && entry.file_name().to_str().is_some_and(passes)
}

/// Deletes what an extension stored in files of its own in `profile`. Not while
/// Chromium runs it. An error names one still there, after the rest went.
pub fn forget(profile: &Path, id: &str) -> std::io::Result<()> {
    let settings = ["Local Extension Settings", "Sync Extension Settings", "Managed Extension Settings"].map(|kind| profile.join(kind).join(id));
    let databases = ["leveldb", "blob"].map(|kind| profile.join("IndexedDB").join(format!("chrome-extension_{id}_0.indexeddb.{kind}")));
    settings.iter().chain(&databases).fold(Ok(()), |done, dir| {
        done.and(match std::fs::remove_dir_all(dir) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    fn entry(id: &str, version: &str) -> Entry {
        Entry {
            id: id.into(),
            name: "x".into(),
            description: String::new(),
            version: version.into(),
            icon: None,
            popup: None,
            options: None,
            access: Access::default(),
            enabled: true,
            fills: None,
            next: None,
        }
    }

    fn put(registry: &Registry, id: &str, version: &str) -> PathBuf {
        let dir = registry.files(id, version);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("manifest.json"), "{}").unwrap();
        dir
    }

    fn registry() -> (PathBuf, Registry) {
        let root = std::env::temp_dir().join(format!("carbon-extensions-{}", uuid::Uuid::new_v4()));
        (root.clone(), Registry::at(root.join("extensions")))
    }

    #[test]
    fn a_launch_loads_what_is_on_and_takes_agreed_updates() {
        let (root, registry) = registry();
        let (one, two, off) = (put(&registry, A, "1"), put(&registry, A, "2"), put(&registry, B, "1"));
        registry.add(entry(A, "1")).unwrap();
        registry.add(Entry { enabled: false, ..entry(B, "1") }).unwrap();
        let own = registry.dir.join(BRIDGE);
        assert_eq!(registry.launch(&root).unwrap(), [own.clone(), one.clone()]);
        assert!(own.join("worker.js").is_file() && off.exists());
        assert!(!two.exists(), "a version nothing names");

        let two = put(&registry, A, "2");
        let next = |agreed| Some(Next { entry: Box::new(entry(A, "2")), agreed, seal: String::new() });
        registry.update(A, |e| e.next = next(false)).unwrap();
        assert_eq!(registry.launch(&root).unwrap(), [own.clone(), one.clone()]);
        assert!(two.exists(), "still waiting for an answer");
        registry.update(A, |e| e.next = next(true)).unwrap();
        assert_eq!(registry.launch(&root).unwrap(), [own.clone(), two.clone()]);
        assert!(!one.exists());

        registry.update(A, |e| e.next = Some(Next { entry: Box::new(entry(A, "3")), agreed: true, seal: String::new() })).unwrap();
        assert_eq!(registry.launch(&root).unwrap(), [own, two], "an update whose files are gone");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn one_extension_at_most_fills_passwords() {
        let (root, registry) = registry();
        registry.add(entry(A, "1")).unwrap();
        registry.add(entry(B, "1")).unwrap();
        let fills = || registry.read().unwrap().iter().map(|e| e.fills).collect::<Vec<_>>();
        registry.fill(A, true).unwrap();
        assert_eq!(fills(), [Some(true), None], "the other was never asked about");
        registry.fill(B, true).unwrap();
        assert_eq!(fills(), [Some(false), Some(true)]);
        registry.fill(B, false).unwrap();
        assert_eq!(fills(), [Some(false), Some(false)]);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_removed_one_takes_its_files_and_data_along() {
        let (root, registry) = registry();
        put(&registry, A, "1");
        registry.add(entry(A, "1")).unwrap();
        let (mine, other) = (root.join("Local Extension Settings").join(A), root.join("Local Extension Settings").join(B));
        for dir in [&mine, &other] {
            std::fs::create_dir_all(dir).unwrap();
        }
        registry.remove(A).unwrap();
        assert!(mine.exists() && registry.read().unwrap().is_empty());
        // Added back before the launch: nothing of it may go.
        registry.add(entry(A, "1")).unwrap();
        registry.launch(&root).unwrap();
        assert!(mine.exists() && registry.files(A, "1").exists());
        registry.remove(A).unwrap();
        registry.launch(&root).unwrap();
        assert!(!mine.exists() && other.exists() && !registry.dir.join(A).exists());
        assert_eq!(registry.leaving().unwrap(), [A], "until Chromium has cleared the rest");
        std::fs::create_dir_all(mine.parent().unwrap()).unwrap();
        std::fs::write(&mine, "in its place, and not to be removed as one").unwrap();
        std::fs::create_dir_all(root.join("IndexedDB").join(format!("chrome-extension_{A}_0.indexeddb.blob"))).unwrap();
        assert!(forget(&root, A).is_err());
        assert!(std::fs::read_dir(root.join("IndexedDB")).unwrap().next().is_none(), "the rest went");
        registry.forgotten(A).unwrap();
        assert!(registry.leaving().unwrap().is_empty());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_damaged_list_loses_nothing() {
        let (root, registry) = registry();
        let files = put(&registry, A, "1");
        std::fs::write(registry.dir.join(FILE), "{ half").unwrap();
        assert!(registry.launch(&root).is_err() && registry.add(entry(B, "1")).is_err());
        assert!(files.exists());
        assert_eq!(std::fs::read_to_string(registry.dir.join(FILE)).unwrap(), "{ half");

        let bad = [
            (vec![entry("../../x", "1")], vec![]),
            (vec![entry(A, "../1")], vec![]),
            (vec![entry(A, "1"), entry(A, "1")], vec![]),
            (vec![entry(A, "1")], vec![A.to_owned()]),
        ];
        for (extensions, removed) in bad {
            let bad = Installed { extensions, removed };
            std::fs::write(registry.dir.join(FILE), serde_json::to_vec(&bad).unwrap()).unwrap();
            assert!(registry.launch(&root).is_err());
        }
        std::fs::write(registry.dir.join(FILE), "{}").unwrap();
        assert!(registry.launch(&root).is_err() && files.exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_launch_deletes_only_what_is_its_own() {
        let (root, registry) = registry();
        put(&registry, A, "1");
        registry.add(entry(A, "1")).unwrap();
        let (elsewhere, notes, half) = (root.join("elsewhere"), registry.dir.join(A).join("notes"), registry.files(A, "2.tmp"));
        for dir in [&elsewhere.join("1"), &notes, &half] {
            std::fs::create_dir_all(dir).unwrap();
        }
        std::os::unix::fs::symlink(&elsewhere, registry.dir.join(B)).unwrap();
        registry.launch(&root).unwrap();
        assert!(elsewhere.join("1").exists() && notes.exists() && !half.exists());
        std::fs::remove_dir_all(root).unwrap();
    }
}
