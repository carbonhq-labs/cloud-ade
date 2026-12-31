use super::{
    home, make_link, managed_skill, original, partner, remove_link, Harness, GLOBAL_ROOTS,
    WRITE_LOCK,
};
use crate::{
    store::{is_link, rename_exclusive},
    Fail,
};
use anyhow::{anyhow, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{hash_map::DefaultHasher, BTreeMap, HashMap};
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime};

const MAX_BYTES: usize = 32 << 20;
const MAX_FILES: usize = 8192;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub(crate) enum Request {
    List,
    Read { key: String, version: String },
    Apply(Change),
    ApplyMany {
        changes: Vec<Change>,
        /// Asks for the refused changes by key rather than a stop at the first. Opt-in,
        /// since a caller that ignores the answer records a skill that never landed.
        #[serde(default)]
        partial: bool,
    },
}

#[derive(Deserialize)]
pub(crate) struct Change {
    key: String,
    previous: Option<String>,
    value: Option<Bundle>,
}

#[derive(Deserialize, Serialize)]
struct Bundle {
    version: String,
    data: String,
}

#[derive(Deserialize, Serialize)]
struct File {
    path: String,
    executable: bool,
    data: String,
}

fn component(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && !name.ends_with([' ', '.'])
        && !name.contains(['/', '\\', ':', '\0'])
        && name.len() <= 255
}

fn allowed(name: &str) -> bool {
    component(name)
        && !matches!(
            name,
            "node_modules" | "__pycache__" | "id_rsa" | "id_ed25519"
        )
        && !name.ends_with(".pem")
        && !name.ends_with(".key")
}

#[cfg(unix)]
fn executable(meta: &fs::Metadata) -> bool {
    use std::os::unix::fs::PermissionsExt;
    meta.permissions().mode() & 0o111 != 0
}

#[cfg(not(unix))]
fn executable(_: &fs::Metadata) -> bool {
    false
}

#[derive(Default)]
struct Folder {
    files: Vec<File>,
    bytes: usize,
    excluded: Vec<PathBuf>,
}

impl Folder {
    fn collect(&mut self, dir: &Path, prefix: &str) -> Result<()> {
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| anyhow!("Invalid file name"))?;
            let meta = entry.path().symlink_metadata()?;
            if !allowed(&name) || is_link(&meta) || !(meta.is_dir() || meta.is_file()) {
                self.excluded.push(Path::new(prefix).join(&name));
                continue;
            }
            let path = format!("{prefix}{name}");
            ensure!(
                path.len() <= 1024 && path.matches('/').count() < 32,
                "Skill path too long"
            );
            if meta.is_dir() {
                self.collect(&entry.path(), &format!("{path}/"))?;
                continue;
            }
            let mut data = Vec::new();
            fs::File::open(entry.path())?
                .take((MAX_BYTES - self.bytes + 1) as u64)
                .read_to_end(&mut data)?;
            self.bytes += data.len();
            ensure!(
                self.bytes <= MAX_BYTES && self.files.len() < MAX_FILES,
                "Skill exceeds sync limits"
            );
            self.files.push(File {
                path,
                executable: executable(&meta),
                data: STANDARD.encode(data),
            });
        }
        Ok(())
    }
}

fn digest(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// How long a version is believed on its files' stamps alone. NTFS leaves a folder's
/// listing as it was when a file in it is edited through another hard link, and
/// opening the file by this path is what brings it up to date.
const REREAD: Duration = Duration::from_secs(10 * 60);

struct Known {
    stamp: u64,
    version: String,
    expires: Instant,
}

/// Each skill's version beside the stamps of the files it was read from. Every
/// connected server asks for all of them twice a minute.
static VERSIONS: LazyLock<Mutex<HashMap<PathBuf, Known>>> = LazyLock::new(Default::default);

/// Hashes the names and stamps of every file a [`Folder`] would read, opening none.
/// Answers when the newest of them was written.
fn stamps(dir: &Path, into: &mut DefaultHasher) -> Result<SystemTime> {
    let mut newest = SystemTime::UNIX_EPOCH;
    let mut entries = fs::read_dir(dir)?.collect::<std::io::Result<Vec<_>>>()?;
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        // Read off the listing on Windows, where asking the path opens every file.
        let meta = entry.metadata()?;
        let name = entry.file_name();
        (&name, meta.is_dir(), is_link(&meta)).hash(into);
        if !name.to_str().is_some_and(allowed) || is_link(&meta) {
            continue;
        }
        if meta.is_dir() {
            newest = newest.max(stamps(&entry.path(), into)?);
            continue;
        }
        let modified = meta.modified()?;
        newest = newest.max(modified);
        (meta.len(), modified, executable(&meta)).hash(into);
        // Moves on an edit that puts the old modified time back.
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            (meta.ino(), meta.ctime(), meta.ctime_nsec()).hash(into);
        }
    }
    Ok(newest)
}

/// [`snapshot`]'s version alone, from memory while no file of the skill has moved.
fn version(path: &Path) -> Result<Option<String>> {
    // Taken before the read, so a file changed between the two costs another read.
    let mut hasher = DefaultHasher::new();
    let stamp = match path.symlink_metadata() {
        Ok(meta) if meta.is_dir() && !is_link(&meta) => stamps(path, &mut hasher).ok().map(|newest| (hasher.finish(), newest)),
        _ => None,
    };
    if let (Some((stamp, _)), Some(known)) = (stamp, VERSIONS.lock().unwrap().get(path)) {
        if known.stamp == stamp && Instant::now() < known.expires {
            return Ok(Some(known.version.clone()));
        }
    }
    let version = snapshot(path)?.map(|s| s.version);
    // Two edits in one tick of the clock share a stamp, so a skill just written is read again.
    let settled = |newest: SystemTime| newest.elapsed().is_ok_and(|age| age > Duration::from_secs(2));
    if let (Some((stamp, _)), Some(version)) = (stamp.filter(|(_, newest)| settled(*newest)), &version) {
        VERSIONS.lock().unwrap().insert(path.to_owned(), Known { stamp, version: version.clone(), expires: Instant::now() + REREAD });
    }
    Ok(version)
}

struct Snapshot {
    version: String,
    bytes: Vec<u8>,
    excluded: Vec<PathBuf>,
}

fn snapshot(path: &Path) -> Result<Option<Snapshot>> {
    let meta = match path.symlink_metadata() {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        result => result?,
    };
    if is_link(&meta) {
        ensure!(
            original(path).is_some_and(|p| p.file_name() == path.file_name()),
            "Unmanaged link"
        );
        return Ok(Some(Snapshot {
            version: "link".into(),
            bytes: vec![],
            excluded: Vec::new(),
        }));
    }
    ensure!(meta.is_dir(), "Occupied skill path");
    let mut folder = Folder::default();
    folder.collect(path, "")?;
    ensure!(
        folder.files.iter().any(|f| f.path == "SKILL.md"),
        "Missing SKILL.md"
    );
    folder.files.sort_by(|a, b| a.path.cmp(&b.path));
    let bytes = serde_json::to_vec(&folder.files)?;
    Ok(Some(Snapshot {
        version: digest(&bytes),
        bytes,
        excluded: folder.excluded,
    }))
}

impl Bundle {
    fn pack(snapshot: Snapshot) -> Result<Self> {
        let data = STANDARD.encode(zstd::encode_all(snapshot.bytes.as_slice(), 1)?);
        ensure!(data.len() <= 15 << 20, "Compressed skill exceeds 15 MiB");
        Ok(Self {
            version: snapshot.version,
            data,
        })
    }

    fn unpack(&self, dir: &Path) -> Result<()> {
        let compressed = STANDARD.decode(&self.data)?;
        let mut bytes = vec![];
        let mut decoder = zstd::Decoder::new(compressed.as_slice())?;
        decoder.window_log_max(26)?;
        decoder.take(56 << 20).read_to_end(&mut bytes)?;
        ensure!(
            digest(&bytes) == self.version,
            "Skill changed during transfer"
        );
        let files: Vec<File> = serde_json::from_slice(&bytes)?;
        ensure!(
            files.len() <= MAX_FILES && files.iter().any(|f| f.path == "SKILL.md"),
            "Invalid skill"
        );
        let mut size = 0;
        for file in files {
            ensure!(
                file.path.len() <= 1024 && file.path.split('/').all(allowed),
                "Unsafe skill path"
            );
            let path = dir.join(file.path);
            fs::create_dir_all(path.parent().unwrap())?;
            let bytes = STANDARD.decode(file.data)?;
            size += bytes.len();
            ensure!(size <= MAX_BYTES, "Skill too large");
            let mut out = fs::File::create_new(path)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                out.set_permissions(fs::Permissions::from_mode(if file.executable {
                    0o700
                } else {
                    0o600
                }))?;
            }
            out.write_all(&bytes)?;
        }
        Ok(())
    }
}

/// Only swap a complete folder, and keep the original until the new name is in place.
fn apply(path: &Path, previous: Option<&str>, value: Option<Bundle>) -> Result<()> {
    let root = path.parent().unwrap();
    let scratch = root.join(format!(".sync-{}", uuid::Uuid::now_v7()));
    fs::create_dir_all(root)?;
    fs::create_dir(&scratch)?;
    let staged = scratch.join("new");
    let backup = scratch.join("old");
    let mut moved = Vec::new();
    let result = (|| -> Result<()> {
        if let Some(bundle) = &value {
            if bundle.version != "link" {
                fs::create_dir(&staged)?;
                bundle.unpack(&staged)?;
            }
        }
        let current = snapshot(path)?;
        ensure!(
            current.as_ref().map(|s| s.version.as_str()) == previous,
            "Skill changed during sync"
        );
        if current.is_some() {
            rename_exclusive(path, &backup)?;
        }
        let install = match value {
            Some(bundle) if bundle.version == "link" => partner(root)
                .context("No partner folder")
                .and_then(|other| {
                    let target = other.join(path.file_name().unwrap());
                    ensure!(
                        target.join("SKILL.md").is_file() && !is_link(&target.symlink_metadata()?),
                        "Missing shared skill"
                    );
                    make_link(path, &target)
                }),
            Some(_) => (|| -> Result<()> {
                if let Some(old) = &current {
                    for rel in &old.excluded {
                        let dest = staged.join(rel);
                        fs::create_dir_all(dest.parent().unwrap())?;
                        rename_exclusive(&backup.join(rel), &dest)?;
                        moved.push(rel.clone());
                    }
                }
                Ok(rename_exclusive(&staged, path)?)
            })(),
            None => Ok(()),
        };
        if let Err(error) = install {
            while let Some(rel) = moved.last() {
                rename_exclusive(&staged.join(rel), &backup.join(rel))
                    .with_context(|| format!("Local files saved at {}", scratch.display()))?;
                moved.pop();
            }
            if current.is_some() {
                rename_exclusive(&backup, path)
                    .with_context(|| format!("Original saved at {}", backup.display()))?;
            }
            return Err(error);
        }
        if let Some(old) = current {
            if old.version == "link" {
                remove_link(&backup)?;
            } else if !old.excluded.is_empty() && moved.is_empty() {
                rename_exclusive(
                    &backup,
                    &root.join(format!(".backup-{}", uuid::Uuid::now_v7())),
                )?;
            } else {
                fs::remove_dir_all(&backup)?;
            }
        }
        Ok(())
    })();
    if moved.is_empty() {
        let _ = fs::remove_dir_all(staged);
    }
    let _ = fs::remove_dir(scratch);
    result
}

struct Roots {
    home: PathBuf,
}

impl Roots {
    fn directory(&self, rel: &str) -> Result<PathBuf> {
        let mut path = self.home.clone();
        ensure!(
            GLOBAL_ROOTS.iter().any(|(root, _, _)| *root == rel),
            "Unknown skill root"
        );
        for part in rel.split('/') {
            path.push(part);
            match path.symlink_metadata() {
                Ok(meta) => ensure!(meta.is_dir() && !is_link(&meta), "Linked skill root"),
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => (),
                Err(err) => return Err(err.into()),
            }
        }
        Ok(path)
    }

    fn resolve(&self, key: &str) -> Result<PathBuf> {
        let rest = key.strip_prefix("personal/").context("Invalid scope")?;
        let (rel, name) = rest.rsplit_once('/').context("Invalid skill")?;
        ensure!(component(name), "Invalid skill name");
        let path = self.directory(rel)?.join(name);
        ensure!(!managed_skill(&self.home, &path), "Managed skill");
        Ok(path)
    }

    /// A link to a skill that syncs from a folder every reader of `path`'s own folder
    /// reads too, so leaving it out loses nothing.
    fn covered(&self, path: &Path) -> bool {
        let readers = |folder: &Path| {
            let of = |(rel, _, _): &&(&str, &[Harness], bool)| self.home.join(rel) == folder;
            GLOBAL_ROOTS.iter().find(of).map(|(_, readers, _)| *readers)
        };
        let real = |p: &Path| fs::canonicalize(p).ok();
        let Some(own) = path.parent().and_then(readers) else {
            return false;
        };
        path.symlink_metadata().is_ok_and(|meta| is_link(&meta))
            && super::EVERYONE.iter().any(|rel| {
                let folder = self.home.join(rel);
                let shared = folder.join(path.file_name().unwrap_or_default());
                readers(&folder).is_some_and(|all| own.iter().all(|h| all.contains(h)))
                    && shared.symlink_metadata().is_ok_and(|meta| meta.is_dir() && !is_link(&meta))
                    && real(&shared).is_some()
                    && real(&shared) == real(path)
            })
    }

    fn list(&self) -> Result<Value> {
        let mut versions = BTreeMap::new();
        let mut blocked = Vec::new();
        let mut covered = Vec::new();

        for &(rel, _, _) in GLOBAL_ROOTS {
            let Ok(root) = self.directory(rel) else {
                blocked.push(format!("personal/{rel}/"));
                continue;
            };
            let entries = match fs::read_dir(root) {
                Ok(entries) => entries,
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
                Err(_) => {
                    blocked.push(format!("personal/{rel}/"));
                    continue;
                }
            };
            for entry in entries {
                let entry = entry?;
                let path = entry.path();
                let Some(name) = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .filter(|n| component(n))
                else {
                    continue;
                };
                if entry.file_type()?.is_file() || managed_skill(&self.home, &path) {
                    continue;
                }
                let key = format!("personal/{rel}/{name}");
                if !path.join("SKILL.md").try_exists()? {
                    continue;
                }
                match version(&path) {
                    Ok(Some(version)) => {
                        versions.insert(key, version);
                    }
                    _ => {
                        if self.covered(&path) {
                            covered.push(key.clone());
                        }
                        blocked.push(key);
                    }
                }
            }
        }
        Ok(json!({"versions":versions, "blocked":blocked, "covered":covered}))
    }

    fn install(&self, change: Change) -> Result<()> {
        let path = self.resolve(&change.key)?;
        if change.value.as_ref().is_some_and(|v| v.version == "link") {
            let other = partner(path.parent().unwrap()).context("No partner folder")?;
            let rel = super::EVERYONE
                .iter()
                .find(|rel| self.home.join(rel) == other)
                .context("Invalid partner")?;
            self.directory(rel)?;
        }
        apply(&path, change.previous.as_deref(), change.value)
            .with_context(|| format!("Could not sync {}", change.key))
    }

    fn handle(&self, request: Request) -> Result<Value> {
        match request {
            Request::List => self.list(),
            Request::Read { key, version } => {
                let current = snapshot(&self.resolve(&key)?)?.context("Skill disappeared")?;
                ensure!(current.version == version, "Skill changed during sync");
                Ok(serde_json::to_value(Bundle::pack(current)?)?)
            }
            Request::Apply(change) => {
                self.install(change)?;
                Ok(Value::Null)
            }
            Request::ApplyMany { changes, partial } => {
                ensure!(changes.len() <= 256, "Too many changes");
                let mut failed = BTreeMap::new();
                for change in changes {
                    let key = change.key.clone();
                    match self.install(change) {
                        Err(error) if partial => {
                            failed.insert(key, format!("{error:#}"));
                        }
                        result => result?,
                    }
                }
                Ok(if partial { json!({ "failed": failed }) } else { Value::Null })
            }
        }
    }
}

/// A peer supplies logical keys only. Real paths always come from this machine.
pub(crate) async fn run(request: Request) -> Result<Value, Fail> {
    let roots = Roots { home: home()? };
    let guard = WRITE_LOCK.lock().await;
    let across = crate::store::lock_across_processes("agent-skills").await;
    Ok(tokio::task::spawn_blocking(move || {
        let _locks = (guard, across);
        roots.handle(request)
    })
    .await
    .context("Skill sync failed")??)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_remembered_version_is_the_one_reading_the_files_gives() {
        let home = std::env::temp_dir().join(format!("carbon-skill-version-{}", uuid::Uuid::now_v7()));
        let skill = home.join("review");
        fs::create_dir_all(skill.join("scripts")).unwrap();
        // Dated an hour back, since a skill just written is never remembered.
        let start = SystemTime::now() - Duration::from_secs(3600);
        let write = |file: &str, text: &str, at: u64| {
            fs::write(skill.join(file), text).unwrap();
            let file = fs::File::options().write(true).open(skill.join(file)).unwrap();
            file.set_modified(start + Duration::from_secs(at)).unwrap();
        };
        let remember = |version: &str| VERSIONS.lock().unwrap().get_mut(&skill).unwrap().version = version.into();
        let check = |what: &str, before: &str| {
            let now = version(&skill).unwrap().unwrap();
            assert_eq!(now, snapshot(&skill).unwrap().unwrap().version, "{what}");
            assert_ne!(now, before, "{what}");
            remember("from memory");
            assert_eq!(version(&skill).unwrap().unwrap(), "from memory", "{what}, asked again");
            remember(&now);
            now
        };
        write("SKILL.md", "one", 0);
        let v = check("first read", "");
        write("SKILL.md", "two", 1);
        let v = check("same length", &v);
        write("scripts/run.sh", "x", 2);
        let v = check("new nested file", &v);
        #[cfg(unix)]
        let v = {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(skill.join("scripts/run.sh"), fs::Permissions::from_mode(0o755)).unwrap();
            let v = check("made executable", &v);
            write("SKILL.md", "six", 1);
            check("old modified time put back", &v)
        };
        fs::remove_file(skill.join("scripts/run.sh")).unwrap();
        let v = check("file removed", &v);

        let linked = home.join("dotfiles.md");
        fs::hard_link(skill.join("SKILL.md"), &linked).unwrap();
        fs::write(&linked, "ten").unwrap();
        VERSIONS.lock().unwrap().get_mut(&skill).unwrap().expires = Instant::now();
        let now = version(&skill).unwrap().unwrap();
        assert_ne!(now, v, "edited through another hard link");
        assert_eq!(now, snapshot(&skill).unwrap().unwrap().version);

        for text in ["red", "tan", "sky"] {
            fs::write(skill.join("SKILL.md"), text).unwrap();
            let now = version(&skill).unwrap().unwrap();
            assert_eq!(now, snapshot(&skill).unwrap().unwrap().version, "edits in quick succession");
        }
        fs::remove_file(skill.join("SKILL.md")).unwrap();
        assert!(version(&skill).is_err(), "a folder that is no skill any more is not remembered as one");
        fs::remove_dir_all(home).unwrap();
        assert!(version(&skill).unwrap().is_none());
    }
}
