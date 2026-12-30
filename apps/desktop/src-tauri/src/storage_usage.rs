//! Only unpublished transfers and the closed parse log can enter a cleanup preview.
use crate::{store, Fail};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::File,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use uuid::Uuid;

const FAILURES: &str = "parse_failures.jsonl";
const SERVER: &str = "server.log";
const LOG_LIMIT: u64 = 10 << 20;
const MAX_PENDING: usize = 64;
const STAGING: &str = "upload-staging";

// The server owns this home. Serialize publication and cleanup, never the network transfer.
static CHANGES: Mutex<()> = Mutex::new(());

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StorageUsage {
    session_logs: u64,
    attachments: u64,
    recordings: u64,
    diagnostics: u64,
    temporary: u64,
    largest: Vec<Session>,
    incomplete: bool,
    cleanup: Preview,
}

#[derive(Serialize)]
struct Session {
    id: String,
    title: String,
    bytes: u64,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Preview {
    token: String,
    log_bytes: u64,
    uploads: usize,
    upload_bytes: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Title {
    session_id: String,
    #[serde(default)]
    title: String,
}

pub(crate) async fn storage_usage() -> Result<StorageUsage, Fail> {
    let home = store::get_home_app_dir().await?;
    Ok(tokio::task::spawn_blocking(move || measure(&home))
        .await
        .context("Storage scan failed")??)
}

pub(crate) async fn cleanup_storage(
    preview: String,
    confirmed: bool,
) -> Result<StorageUsage, Fail> {
    let home = store::get_home_app_dir().await?;
    Ok(tokio::task::spawn_blocking(move || {
        clean(&home, &preview, confirmed)?;
        measure(&home)
    })
    .await
    .context("Storage cleanup failed")??)
}

fn measure(home: &Path) -> Result<StorageUsage> {
    let root = Dir::open(home)?;
    let mut usage = StorageUsage::default();
    let mut sizes = BTreeMap::<String, u64>::new();
    let mut titles = BTreeMap::new();
    if let Some(logs) = root.find("sessions", &mut usage.incomplete) {
        logs.visit(&mut usage.incomplete, |name, entry| {
            if let Entry::File(bytes) = entry {
                if let Some(id) = name.strip_suffix(".jsonl") {
                    usage.session_logs += bytes;
                    sizes.insert(id.to_owned(), bytes);
                } else if name == "index.json" {
                    let file = logs.file(name, Access::Read)?;
                    for row in serde_json::from_reader::<_, Vec<Title>>(io::BufReader::new(file))? {
                        titles.insert(row.session_id, row.title);
                    }
                }
            }
            Ok(())
        });
    }
    let mut count = |path: &str, by_session: bool| {
        let mut total = 0;
        if let Some(dir) = root.find(path, &mut usage.incomplete) {
            let mut partial = false;
            dir.visit(&mut usage.incomplete, |name, entry| {
                let bytes = match entry {
                    Entry::File(n) => n,
                    Entry::Directory => dir.child(name, false)?.size(0, &mut partial),
                };
                total += bytes;
                if by_session {
                    if let Some(session) = sizes.get_mut(name) {
                        *session += bytes;
                    }
                }
                Ok(())
            });
            usage.incomplete |= partial;
        }
        total
    };
    usage.attachments = count("attachments", true) + count("board/attachments", false);
    usage.recordings = count("recordings", false)
        + count("browser/recordings", true)
        + count("browser-dev/recordings", true);
    usage.temporary = count("expo-go", false) + count(STAGING, false);
    if let Some(browser) = root.find("browser", &mut usage.incomplete) {
        let mut partial = false;
        browser.visit(&mut usage.incomplete, |name, entry| {
            if matches!(entry, Entry::Directory)
                && (name == "default" || name.starts_with("profile-"))
            {
                let profile = browser.child(name, false)?;
                for cache in ["Cache", "Code Cache", "GPUCache"] {
                    if let Some(dir) = profile.find(cache, &mut partial) {
                        usage.temporary += dir.size(0, &mut partial);
                    }
                }
            }
            Ok(())
        });
        usage.incomplete |= partial;
    }
    for name in [FAILURES, SERVER] {
        match root.file(name, Access::Read) {
            Ok(file) => usage.diagnostics += file.metadata()?.len(),
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(_) => usage.incomplete = true,
        }
    }
    usage.largest = sizes
        .into_iter()
        .map(|(id, bytes)| Session {
            title: titles.remove(&id).unwrap_or_default(),
            id,
            bytes,
        })
        .collect();
    usage
        .largest
        .sort_by_key(|row| std::cmp::Reverse(row.bytes));
    usage.largest.truncate(5);
    let _guard = CHANGES.lock().unwrap();
    usage.cleanup = candidates(&root, &mut usage.incomplete)?.0;
    Ok(usage)
}

struct Candidate {
    name: String,
    file: File,
    dir: Option<Dir>,
}

/// Hold exclusive locks through confirmation so an upload or diagnostic writer wins or waits.
fn candidates(root: &Dir, incomplete: &mut bool) -> Result<(Preview, Vec<Candidate>)> {
    let mut files = vec![];
    match root.file(FAILURES, Access::Clean) {
        Ok(file) if file.metadata()?.len() > 0 && file.try_lock().is_ok() => {
            files.push(Candidate {
                name: FAILURES.into(),
                file,
                dir: None,
            });
        }
        Err(e) if e.kind() != io::ErrorKind::NotFound => *incomplete = true,
        _ => {}
    }
    if let Some(dir) = root.find(STAGING, incomplete) {
        dir.visit(incomplete, |name, entry| {
            if matches!(entry, Entry::File(_)) && is_partial(name) {
                let file = dir.file(name, Access::Clean)?;
                if file.try_lock().is_ok() {
                    files.push(Candidate {
                        name: name.into(),
                        file,
                        dir: Some(dir.clone_dir()?),
                    });
                }
            }
            Ok(())
        });
    }
    files.sort_by(|a, b| a.name.cmp(&b.name));
    let mut hash = Sha256::new();
    let mut preview = Preview::default();
    for candidate in &files {
        let file = &candidate.file;
        let meta = file.metadata()?;
        if candidate.dir.is_some() {
            preview.uploads += 1;
            preview.upload_bytes += meta.len();
        } else {
            preview.log_bytes = meta.len();
        }
        let stamp = (store::file_identity(file)?, meta.len(), meta.modified()?);
        hash.update(format!("{} {stamp:?}", candidate.name));
    }
    if !files.is_empty() {
        preview.token = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    }
    Ok((preview, files))
}

fn clean(home: &Path, token: &str, confirmed: bool) -> Result<()> {
    ensure!(
        confirmed && !token.is_empty(),
        "Review and confirm cleanup first."
    );
    let _guard = CHANGES.lock().unwrap();
    let root = Dir::open(home)?;
    let mut incomplete = false;
    let (preview, files) = candidates(&root, &mut incomplete)?;
    ensure!(
        preview.token == token,
        "Files changed. Review the new cleanup estimate."
    );
    for candidate in files {
        let dir = candidate.dir.as_ref().unwrap_or(&root);
        dir.remove(&candidate.name, &candidate.file)
            .context("Couldn’t remove every file. Refresh to see what remains.")?;
    }
    Ok(())
}

pub(crate) fn append_failure(home: &Path, line: &str) -> Result<()> {
    let _guard = CHANGES.lock().unwrap();
    let file = Dir::open(home)?.file(FAILURES, Access::Append)?;
    file.try_lock()?;
    // Keep complete records. Only a confirmed cleanup makes room once this log fills.
    if file.metadata()?.len().saturating_add(line.len() as u64) <= LOG_LIMIT {
        (&file).write_all(line.as_bytes())?;
    }
    Ok(())
}

#[cfg(any(feature = "desktop", test))]
pub(crate) fn limit_server_log(home: &Path) {
    if let Ok(file) = Dir::open(home).and_then(|dir| dir.file(SERVER, Access::Write)) {
        if file.metadata().is_ok_and(|m| m.len() > LOG_LIMIT) {
            let _ = file.set_len(0);
        }
    }
}

fn is_partial(name: &str) -> bool {
    name.strip_suffix(".part")
        .and_then(|stem| Uuid::parse_str(stem).ok())
        .is_some_and(|id| id.get_version_num() == 4 && name == format!("{id}.part"))
}

pub(crate) struct Upload {
    root: Dir,
    staging: Dir,
    name: String,
    held: File,
}

impl Upload {
    /// A crash leaves a locked transfer's private name behind, never its published name.
    pub(crate) fn start(home: &Path) -> Result<(Self, File)> {
        let _guard = CHANGES.lock().unwrap();
        let root = Dir::open(home)?;
        let staging = root.child(STAGING, true)?;
        let mut count = 0;
        let mut incomplete = false;
        staging.visit(&mut incomplete, |name, _| {
            count += usize::from(is_partial(name));
            Ok(())
        });
        ensure!(
            !incomplete && count < MAX_PENDING,
            "Clear interrupted uploads in Settings."
        );
        let name = format!("{}.part", Uuid::new_v4());
        let held = staging.file(&name, Access::Create)?;
        held.try_lock()?;
        let file = held.try_clone()?;
        Ok((
            Self {
                root,
                staging,
                name,
                held,
            },
            file,
        ))
    }

    pub(crate) fn finish(mut self, home: &Path, name: &str) -> Result<PathBuf> {
        ensure!(
            Path::new(name).file_name().and_then(|s| s.to_str()) == Some(name),
            "Invalid upload name"
        );
        let _guard = CHANGES.lock().unwrap();
        let id = Uuid::now_v7().to_string();
        let target = self
            .root
            .child("attachments", true)?
            .child("uploads", true)?
            .child(&id, true)?;
        self.staging
            .publish(&self.name, &self.held, &target, name)?;
        self.name.clear();
        Ok(home.join("attachments/uploads").join(id).join(name))
    }
}

impl Drop for Upload {
    fn drop(&mut self) {
        if !self.name.is_empty() {
            let _ = self.staging.remove(&self.name, &self.held);
        }
    }
}

enum Entry {
    Directory,
    File(u64),
}

#[derive(PartialEq)]
enum Access {
    Read,
    #[cfg(any(feature = "desktop", test))]
    Write,
    Append,
    Create,
    Clean,
}

impl Dir {
    /// Paths here are fixed Carbon subdirectories. Never resolve a nested path in one step.
    fn find(&self, path: &str, incomplete: &mut bool) -> Option<Self> {
        let result = self.clone_dir().and_then(|root| {
            path.split('/')
                .try_fold(root, |parent, name| parent.child(name, false))
        });
        match result {
            Ok(dir) => Some(dir),
            Err(error) => {
                *incomplete |= error.kind() != io::ErrorKind::NotFound;
                None
            }
        }
    }

    fn size(&self, depth: usize, incomplete: &mut bool) -> u64 {
        if depth > 64 {
            *incomplete = true;
            return 0;
        }
        let mut total = 0;
        let mut failed = false;
        self.visit(incomplete, |name, entry| {
            total += match entry {
                Entry::File(n) => n,
                Entry::Directory => self.child(name, false)?.size(depth + 1, &mut failed),
            };
            Ok(())
        });
        *incomplete |= failed;
        total
    }

    fn visit(&self, incomplete: &mut bool, mut visitor: impl FnMut(&str, Entry) -> Result<()>) {
        let result = self.entries(|name, entry| {
            if visitor(name, entry).is_err() {
                *incomplete = true;
            }
        });
        *incomplete |= result.is_err();
    }
}

#[cfg(unix)]
struct Dir(File);

#[cfg(unix)]
impl Dir {
    fn open(path: &Path) -> io::Result<Self> {
        use rustix::fs::{open, Mode, OFlags};
        // The configured home can be an alias. Only its children must stay beneath it.
        let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
        Ok(Self(open(path.canonicalize()?, flags, Mode::empty())?.into()))
    }

    fn clone_dir(&self) -> io::Result<Self> {
        self.0.try_clone().map(Self)
    }

    fn child(&self, name: &str, create: bool) -> io::Result<Self> {
        use rustix::fs::{mkdirat, openat, Mode, OFlags};
        if create {
            match mkdirat(&self.0, name, Mode::RWXU) {
                Ok(()) | Err(rustix::io::Errno::EXIST) => {}
                Err(e) => return Err(e.into()),
            }
        }
        let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
        Ok(Self(openat(&self.0, name, flags, Mode::empty())?.into()))
    }

    fn entries(&self, mut visit: impl FnMut(&str, Entry)) -> io::Result<()> {
        use rustix::fs::{statat, AtFlags, Dir, FileType};
        for entry in Dir::read_from(&self.0)? {
            let entry = entry?;
            let name = entry.file_name();
            if matches!(name.to_bytes(), b"." | b"..") {
                continue;
            }
            let stat = match statat(&self.0, name, AtFlags::SYMLINK_NOFOLLOW) {
                Ok(stat) => stat,
                Err(rustix::io::Errno::NOENT) => continue,
                Err(e) => return Err(e.into()),
            };
            let name = name.to_str().map_err(io::Error::other)?;
            match FileType::from_raw_mode(stat.st_mode) {
                FileType::RegularFile => visit(name, Entry::File(stat.st_size as u64)),
                FileType::Directory => visit(name, Entry::Directory),
                _ => {}
            }
        }
        Ok(())
    }

    fn file(&self, name: &str, access: Access) -> io::Result<File> {
        use rustix::fs::{openat, Mode, OFlags};
        use std::os::unix::fs::MetadataExt;
        let flags = match access {
            Access::Read | Access::Clean => OFlags::RDONLY,
            #[cfg(any(feature = "desktop", test))]
            Access::Write => OFlags::WRONLY,
            Access::Append => OFlags::WRONLY | OFlags::CREATE | OFlags::APPEND,
            Access::Create => OFlags::RDWR | OFlags::CREATE | OFlags::EXCL,
        };
        let file = File::from(openat(
            &self.0,
            name,
            flags | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::NONBLOCK,
            Mode::RUSR | Mode::WUSR,
        )?);
        let meta = file.metadata()?;
        if !meta.is_file() || (access != Access::Read && meta.nlink() != 1) {
            return Err(io::Error::other("Expected a private regular file"));
        }
        Ok(file)
    }

    fn verify(&self, name: &str, file: &File) -> io::Result<()> {
        if store::file_identity(file)? != store::file_identity(&self.file(name, Access::Clean)?)? {
            return Err(io::Error::other("File changed during cleanup"));
        }
        Ok(())
    }

    fn publish(&self, source: &str, file: &File, target: &Dir, name: &str) -> io::Result<()> {
        use rustix::fs::{renameat_with, RenameFlags};
        self.verify(source, file)?;
        Ok(renameat_with(
            &self.0,
            source,
            &target.0,
            name,
            RenameFlags::NOREPLACE,
        )?)
    }

    fn remove(&self, name: &str, file: &File) -> io::Result<()> {
        self.verify(name, file)?;
        Ok(rustix::fs::unlinkat(
            &self.0,
            name,
            rustix::fs::AtFlags::empty(),
        )?)
    }
}

#[cfg(windows)]
struct Dir(crate::atoms::windows_fs::Directory);

#[cfg(windows)]
impl Dir {
    fn open(path: &Path) -> io::Result<Self> {
        crate::atoms::windows_fs::Directory::open(&path.canonicalize()?, false).map(Self)
    }

    fn clone_dir(&self) -> io::Result<Self> {
        self.0.try_clone().map(Self)
    }

    fn child(&self, name: &str, create: bool) -> io::Result<Self> {
        self.0.child(name, create).map(Self)
    }

    fn entries(&self, mut visit: impl FnMut(&str, Entry)) -> io::Result<()> {
        for entry in std::fs::read_dir(self.0.path())? {
            let entry = entry?;
            let name = entry.file_name();
            let name = name
                .to_str()
                .context("Invalid file name")
                .map_err(io::Error::other)?;
            let meta = entry.metadata()?;
            if !store::is_link(&meta) && crate::atoms::windows_fs::valid_name(name) {
                if meta.is_dir() {
                    visit(name, Entry::Directory);
                } else if meta.is_file() {
                    visit(name, Entry::File(meta.len()));
                }
            }
        }
        Ok(())
    }

    fn file(&self, name: &str, access: Access) -> io::Result<File> {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::{
            Foundation::{GENERIC_READ, GENERIC_WRITE},
            Storage::FileSystem::DELETE,
        };
        let mut options = std::fs::OpenOptions::new();
        match access {
            Access::Read => options.read(true),
            #[cfg(any(feature = "desktop", test))]
            Access::Write => options.write(true),
            Access::Append => options.read(true).append(true).create(true),
            Access::Create => options
                .create_new(true)
                .write(true)
                .access_mode(GENERIC_READ | GENERIC_WRITE | DELETE),
            Access::Clean => options.read(true).access_mode(GENERIC_READ | DELETE),
        };
        let file = crate::atoms::windows_fs::open_file(&self.0, name, &mut options)?;
        if access != Access::Read && !store::windows_files::single_link(&file)? {
            return Err(io::Error::other("Expected a private regular file"));
        }
        Ok(file)
    }

    fn publish(&self, source: &str, file: &File, target: &Dir, name: &str) -> io::Result<()> {
        if store::file_identity(file)? != store::file_identity(&self.file(source, Access::Clean)?)?
        {
            return Err(io::Error::other("Upload changed"));
        }
        store::rename_exclusive(&self.0.file_path(source)?, &target.0.file_path(name)?)
    }

    fn remove(&self, _: &str, file: &File) -> io::Result<()> {
        store::windows_files::delete_open(file)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct Home(PathBuf);

    impl Home {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("storage-{}", Uuid::new_v4()));
            fs::create_dir(&path).unwrap();
            Self(path.canonicalize().unwrap())
        }

        fn put(&self, name: &str, bytes: &[u8]) -> PathBuf {
            let path = self.0.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, bytes).unwrap();
            path
        }

        fn scan(&self) -> StorageUsage {
            measure(&self.0).unwrap()
        }
    }

    impl Drop for Home {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    #[test]
    fn measures_only_owned_categories_and_ranks_without_reading_transcripts() {
        let home = Home::new();
        home.put(
            "sessions/index.json",
            br#"[{"sessionId":"a","title":"A title"}]"#,
        );
        home.put("sessions/a.jsonl", b"log");
        home.put("sessions/b.jsonl", b"longer");
        home.put("attachments/a/generated/pic", b"image");
        home.put("attachments/pages/x", b"page");
        home.put("attachments/uploads/id/data", b"csv");
        home.put("board/attachments/file", b"123");
        home.put("recordings/audio.wav", b"audio");
        home.put("browser/recordings/a/demo.mp4", b"mp4");
        home.put("browser/default/Cache/data", b"cache");
        home.put("browser/profile-main/Code Cache/js/x", b"code");
        home.put("browser/profile-main/History", b"private");
        home.put("pi-sessions/b.jsonl", b"private");
        home.put("worktrees/x/server.log", b"private");
        home.put(SERVER, b"active");
        let usage = home.scan();
        assert!(!usage.incomplete);
        assert_eq!(
            (usage.session_logs, usage.attachments, usage.recordings),
            (9, 15, 8)
        );
        assert_eq!((usage.diagnostics, usage.temporary), (6, 9));
        assert_eq!(usage.largest.len(), 2);
        assert_eq!(usage.largest[0].title, "A title");
        assert_eq!(usage.largest[0].bytes, 11);
        assert_eq!(usage.largest[1].id, "b");
        assert!(usage.cleanup.token.is_empty());
    }

    #[test]
    fn cleanup_requires_an_unchanged_preview_and_excludes_locked_or_published_files() {
        let home = Home::new();
        let log = home.put(FAILURES, b"failure");
        let abandoned = home.put(&format!("{STAGING}/{}.part", Uuid::new_v4()), b"partial");
        let unknown = home.put("upload-staging/upload.part", b"keep");
        let durable = home.put(
            &format!("attachments/uploads/id/{}.part", Uuid::new_v4()),
            b"keep",
        );
        let server = home.put(SERVER, b"keep");
        let session = home.put("sessions/id.jsonl", b"keep");
        let (upload, mut writer) = Upload::start(&home.0).unwrap();
        writer.write_all(b"active").unwrap();
        let preview = home.scan().cleanup;
        assert_eq!(
            (preview.log_bytes, preview.uploads, preview.upload_bytes),
            (7, 1, 7)
        );
        assert!(clean(&home.0, &preview.token, false).is_err());
        assert!(clean(&home.0, "../sessions/id.jsonl", true).is_err());
        assert!(log.exists() && abandoned.exists());
        fs::rename(&log, home.0.join("old")).unwrap();
        home.put(FAILURES, b"changed");
        assert!(clean(&home.0, &preview.token, true).is_err());
        assert!(log.exists() && abandoned.exists());
        let next = home.scan().cleanup;
        clean(&home.0, &next.token, true).unwrap();
        assert!(!abandoned.exists() && !log.exists());
        assert!(home.scan().cleanup.token.is_empty());
        for path in [unknown, durable, server, session] {
            assert_eq!(fs::read(path).unwrap(), b"keep");
        }
        let published = upload.finish(&home.0, "data.csv").unwrap();
        drop(writer);
        assert_eq!(fs::read(published).unwrap(), b"active");
        assert!(home.scan().cleanup.token.is_empty());
    }

    #[test]
    fn caps_logs_and_staging_and_releases_cancelled_transfers() {
        let home = Home::new();
        append_failure(&home.0, "line\n").unwrap();
        let log = home.0.join(FAILURES);
        assert_eq!(fs::read(&log).unwrap(), b"line\n");
        File::options()
            .write(true)
            .open(&log)
            .unwrap()
            .set_len(LOG_LIMIT - 1)
            .unwrap();
        append_failure(&home.0, "more\n").unwrap();
        assert_eq!(fs::metadata(log).unwrap().len(), LOG_LIMIT - 1);
        let server = home.put(SERVER, b"");
        File::options()
            .write(true)
            .open(&server)
            .unwrap()
            .set_len(LOG_LIMIT + 1)
            .unwrap();
        limit_server_log(&home.0);
        assert_eq!(fs::metadata(server).unwrap().len(), 0);
        drop(Upload::start(&home.0).unwrap());
        assert_eq!(fs::read_dir(home.0.join(STAGING)).unwrap().count(), 0);
        for _ in 0..MAX_PENDING {
            home.put(&format!("{STAGING}/{}.part", Uuid::new_v4()), b"x");
        }
        assert!(Upload::start(&home.0).is_err());
        let preview = home.scan().cleanup;
        assert_eq!(preview.uploads, MAX_PENDING);
        clean(&home.0, &preview.token, true).unwrap();
        assert!(Upload::start(&home.0).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn skips_links_at_every_level_and_rejects_directory_substitution() {
        use std::os::unix::fs::symlink;
        let home = Home::new();
        let outside = Home::new();
        let name = format!("{}.part", Uuid::new_v4());
        let file = outside.put(&name, b"secret");
        symlink(&outside.0, home.0.join("attachments")).unwrap();
        symlink(&outside.0, home.0.join("browser")).unwrap();
        symlink(&file, home.0.join(SERVER)).unwrap();
        fs::hard_link(&file, home.0.join(FAILURES)).unwrap();
        home.put(&format!("{STAGING}/{name}"), b"delete");
        symlink(
            &file,
            home.0
                .join(STAGING)
                .join(format!("{}.part", Uuid::new_v4())),
        )
        .unwrap();
        let usage = home.scan();
        assert_eq!(usage.attachments, 0);
        assert_eq!(usage.cleanup.log_bytes, 0);
        assert_eq!(usage.cleanup.uploads, 1);
        assert!(append_failure(&home.0, "bad").is_err());
        let (upload, _) = Upload::start(&home.0).unwrap();
        assert!(upload.finish(&home.0, "test").is_err());
        fs::rename(home.0.join(STAGING), home.0.join("moved")).unwrap();
        symlink(&outside.0, home.0.join(STAGING)).unwrap();
        assert!(clean(&home.0, &usage.cleanup.token, true).is_err());
        assert_eq!(fs::read(file).unwrap(), b"secret");
        assert!(Upload::start(&home.0).is_err());
        assert_eq!(home.scan().cleanup.uploads, 0);
    }

    #[cfg(unix)]
    #[test]
    fn storage_accepts_an_aliased_home_under_a_search_only_parent() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let base = Home::new();
        let parent = base.0.join("private");
        let target = parent.join("data");
        fs::create_dir_all(&target).unwrap();
        let alias = base.0.join("alias");
        symlink(&target, &alias).unwrap();
        fs::set_permissions(&parent, fs::Permissions::from_mode(0o311)).unwrap();
        let (upload, mut writer) = Upload::start(&alias).unwrap();
        writer.write_all(b"ok").unwrap();
        let path = upload.finish(&alias, "test").unwrap();
        append_failure(&alias, "error").unwrap();
        let usage = measure(&alias).unwrap();
        fs::set_permissions(&parent, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(fs::read(path).unwrap(), b"ok");
        assert_eq!((usage.attachments, usage.diagnostics), (2, 5));
    }
}
