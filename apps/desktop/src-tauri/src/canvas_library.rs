use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::fs::{self, File};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

use anyhow::{bail, ensure, Context, Result};
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;

use crate::store::rename_exclusive;

const EXT: &str = ".canvas.json";
/// A new canvas, in the form the editor saves.
pub(crate) const BLANK: &str = include_str!("../../../canvas/crates/carbon-canvas/blank.canvas.json");
const ARCHIVE: &str = ".archive";
static WRITES: Mutex<()> = Mutex::const_new(());

#[derive(Default, Serialize)]
pub(crate) struct Library {
    folders: Vec<String>,
    canvases: Vec<Entry>,
}

impl Library {
    /// Each canvas not archived, as its folder and name.
    pub(crate) fn live(self) -> impl Iterator<Item = (String, String)> {
        self.canvases.into_iter().filter(|c| !c.archived).map(|c| (c.folder, c.name))
    }

    /// Search the chosen folder and its descendants using the names shown in the library.
    pub(crate) fn matching(mut self, archived: bool, folder: &str, query: &str) -> Self {
        let needle = query.to_lowercase();
        let prefix = format!("{folder}/");
        let within = |path: &str| folder.is_empty() || path == folder || path.starts_with(&prefix);
        self.canvases.retain(|entry| {
            entry.archived == archived
                && within(&entry.folder)
                && format!("{} {}", entry.folder, entry.name)
                    .to_lowercase()
                    .contains(&needle)
        });
        self.folders.retain(|path| {
            !archived && within(path) && path != folder && path.to_lowercase().contains(&needle)
        });
        self
    }
}

#[derive(Serialize)]
struct Entry {
    folder: String,
    name: String,
    modified: u64,
    archived: bool,
}

#[derive(Serialize)]
pub(crate) struct CanvasPath {
    pub(crate) folder: String,
    pub(crate) name: String,
}

#[derive(Serialize)]
pub(crate) struct CanvasMove {
    pub(crate) from: CanvasPath,
    pub(crate) to: CanvasPath,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FolderRemoval {
    parent: String,
    renamed_folders: HashMap<String, String>,
    pub(crate) canvases: Vec<CanvasMove>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Action {
    Create {
        folder: String,
        /// Left out, the canvas gets a random name.
        #[serde(default)]
        name: Option<String>,
    },
    Folder {
        folder: String,
        name: String,
    },
    Move {
        folder: String,
        name: String,
        destination: String,
    },
    Rename {
        folder: String,
        name: String,
        to: String,
    },
    Archive {
        folder: String,
        name: String,
    },
    Restore {
        folder: String,
        name: String,
    },
}

fn check_name(name: &str) -> Result<()> {
    ensure!(
        !name.trim().is_empty()
            && !name.starts_with('.')
            && !name.contains(['/', '\\', ':'])
            && !name.chars().any(char::is_control),
        "Invalid canvas or folder name"
    );
    Ok(())
}

/// Check each directory before descending, including the library root and archive.
fn directory(parent: &Path, name: &str, create: bool) -> Result<PathBuf> {
    let path = parent.join(name);
    if create {
        match fs::create_dir(&path) {
            Ok(()) => (),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => (),
            Err(e) => return Err(e.into()),
        }
    }
    ensure!(
        path.symlink_metadata().is_ok_and(|meta| meta.is_dir() && !crate::store::is_link(&meta)),
        "{} is not a canvas directory",
        path.display()
    );
    Ok(path)
}

fn folder_path(root: &Path, folder: &str, create: bool) -> Result<PathBuf> {
    let mut path = root.to_owned();
    if !folder.is_empty() {
        for part in folder.split('/') {
            check_name(part)?;
            path = directory(&path, part, create)?;
        }
    }
    Ok(path)
}

fn scan(root: &Path, archived: bool, library: &mut Library) -> Result<()> {
    let mut pending = vec![(root.to_owned(), String::new())];
    while let Some((dir, folder)) = pending.pop() {
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let Some(filename) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            if filename.starts_with('.') {
                continue;
            }
            let kind = entry.file_type()?;
            if crate::store::is_link(&entry.path().symlink_metadata()?) { continue; }
            if kind.is_dir() {
                let child = if folder.is_empty() {
                    filename
                } else {
                    format!("{folder}/{filename}")
                };
                if !archived {
                    library.folders.push(child.clone());
                }
                pending.push((entry.path(), child));
            } else if kind.is_file() {
                if let Some(name) = filename.strip_suffix(EXT) {
                    let modified = entry
                        .metadata()?
                        .modified()?
                        .duration_since(std::time::UNIX_EPOCH)
                        .unwrap_or_default()
                        .as_millis() as u64;
                    library.canvases.push(Entry {
                        name: name.to_owned(),
                        folder: folder.clone(),
                        modified,
                        archived,
                    });
                }
            }
        }
    }
    Ok(())
}

pub(crate) fn inventory(project: &Path) -> Result<Library> {
    let mut library = Library::default();
    let root = project.join("canvases");
    if !root.try_exists()? {
        return Ok(library);
    }
    let root = directory(project, "canvases", false)?;
    let _checkout = lock_library(&root)?;
    scan(&root, false, &mut library)?;
    if root.join(ARCHIVE).try_exists()? {
        scan(&directory(&root, ARCHIVE, false)?, true, &mut library)?;
    }
    library.folders.sort();
    Ok(library)
}

/// The name itself where nothing has it, or the first one numbered after it that is free.
pub(crate) fn free_name(wanted: &str, taken: impl Fn(&str) -> bool) -> String {
    let numbered = (2..).map(|number| format!("{wanted} ({number})"));
    std::iter::once(wanted.to_owned()).chain(numbered).find(|name| !taken(name)).expect("the numbers never end")
}

/// A conflicting file from a pull or another window must survive a move.
fn relocate(from: PathBuf, to: PathBuf, name: String) -> Result<String> {
    relocate_as(from, to, &name, name.clone())
}

/// Move a canvas file and give it `new` as its name, refusing to replace another canvas.
fn relocate_as(from: PathBuf, to: PathBuf, name: &str, new: String) -> Result<String> {
    check_name(name)?;
    check_name(&new)?;
    let source = from.join(format!("{name}{EXT}"));
    let dest = to.join(format!("{new}{EXT}"));
    ensure!(
        source.symlink_metadata()?.is_file(),
        "Canvas is not a regular file"
    );
    if source == dest {
        return Ok(new);
    }
    // A case-only rename on a case-insensitive volume names the same file, which NOREPLACE refuses.
    if same_file(&source, &dest) {
        fs::rename(&source, &dest)?;
        return Ok(new);
    }
    if dest.symlink_metadata().is_ok() {
        bail!("A canvas named {new} already exists here");
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        rename_exclusive(&source, &dest)
            .with_context(|| format!("Could not move canvas to {}", dest.display()))?;
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        fs::hard_link(&source, &dest)?;
        if let Err(error) = fs::remove_file(source) {
            fs::remove_file(dest)?;
            return Err(error.into());
        }
    }
    Ok(new)
}

#[cfg(unix)]
fn same_file(a: &Path, b: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    match (a.metadata(), b.metadata()) {
        (Ok(a), Ok(b)) => a.dev() == b.dev() && a.ino() == b.ino(),
        _ => false,
    }
}

#[cfg(windows)]
fn same_file(a: &Path, b: &Path) -> bool {
    match (crate::store::windows_files::identity(a), crate::store::windows_files::identity(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

/// The directory inode survives a document replacement and is shared by servers editing this checkout.
#[cfg(unix)]
fn lock_library(root: &Path) -> Result<File> {
    let file = File::open(root)?;
    file.lock()?;
    Ok(file)
}

#[cfg(windows)]
fn lock_library(root: &Path) -> Result<File> {
    Ok(crate::store::lock_file(&root.join(".carbon-library.lock"))?)
}

fn move_with_suffix(source: &Path, destination: &Path, name: &OsStr) -> Result<OsString> {
    let path = Path::new(name);
    let (mut stem, extension) = if source.symlink_metadata()?.is_dir() {
        (name, None)
    } else if let Some(stem) = name.to_str().and_then(|name| name.strip_suffix(EXT)) {
        (OsStr::new(stem), Some(OsStr::new("canvas.json")))
    } else {
        (path.file_stem().unwrap_or(name), path.extension())
    };
    let mut number = 2;
    loop {
        let mut next = stem.to_os_string();
        next.push(format!(" ({number})"));
        if let Some(extension) = extension {
            next.push(".");
            next.push(extension);
        }
        match rename_exclusive(source, &destination.join(&next)) {
            Ok(()) => return Ok(next),
            Err(error) if error.kind() == ErrorKind::AlreadyExists => number += 1,
            Err(error) if error.kind() == ErrorKind::InvalidFilename => {
                let Some(text) = stem.to_str().filter(|text| !text.is_empty()) else {
                    return Err(error.into());
                };
                stem = OsStr::new(&text[..text.floor_char_boundary(text.len() - 1)]);
            }
            Err(error) => return Err(error.into()),
        }
    }
}

fn lift_folder(project: &Path, folder: &str) -> Result<FolderRemoval> {
    ensure!(!folder.is_empty(), "Choose a canvas folder to remove");
    let root = directory(project, "canvases", false)?;
    let _checkout = lock_library(&root)?;
    let (parent, name) = folder.rsplit_once('/').unwrap_or(("", folder));
    check_name(name)?;
    let destination = folder_path(&root, parent, false)?;
    let source = directory(&destination, name, false)?;
    let mut contents = Library::default();
    scan(&source, false, &mut contents)?;

    let placeholder = source.join(".gitkeep");
    let has_placeholder = placeholder
        .symlink_metadata()
        .is_ok_and(|metadata| metadata.is_file() && metadata.len() == 0);
    let mut entries = fs::read_dir(&source)?.collect::<std::io::Result<Vec<_>>>()?;
    entries.sort_by_key(fs::DirEntry::file_name);

    let mut moved = Vec::new();
    let mut removed_placeholder = false;
    // Keep the source name occupied until moves finish so old canvas paths never name different documents.
    let result = (|| -> Result<()> {
        let mut conflicts = Vec::new();
        for entry in entries {
            let name = entry.file_name();
            if has_placeholder && name == ".gitkeep" {
                continue;
            }
            if parent.is_empty() && name.eq_ignore_ascii_case(ARCHIVE) {
                conflicts.push(name);
                continue;
            }
            match rename_exclusive(&source.join(&name), &destination.join(&name)) {
                Ok(()) => moved.push((name.clone(), name)),
                Err(error) if error.kind() == ErrorKind::AlreadyExists => conflicts.push(name),
                Err(error) => return Err(error.into()),
            }
        }
        for name in conflicts {
            let next = move_with_suffix(&source.join(&name), &destination, &name)?;
            moved.push((name, next));
        }
        if has_placeholder {
            fs::remove_file(&placeholder)?;
            removed_placeholder = true;
        }
        fs::remove_dir(&source)?;
        Ok(())
    })();
    if let Err(error) = result {
        let rollback = (|| -> std::io::Result<()> {
            for (original, current) in moved.iter().rev() {
                rename_exclusive(&destination.join(current), &source.join(original))?;
            }
            if removed_placeholder {
                File::create_new(&placeholder)?;
            }
            Ok(())
        })();
        rollback.with_context(|| {
            format!(
                "Could not roll back the move from {} after an error: {error}",
                source.display()
            )
        })?;
        return Err(error).context("Could not move the folder contents");
    }

    let renamed: HashMap<_, _> = moved
        .into_iter()
        .filter_map(|(from, to)| {
            let from = from.into_string().ok()?;
            let to = to.into_string().ok()?;
            (from != to).then_some((from, to))
        })
        .collect();
    let renamed_folders = contents
        .folders
        .into_iter()
        .filter(|name| !name.contains('/'))
        .filter_map(|name| renamed.get(&name).map(|to| (name, to.clone())))
        .collect();
    let join = |parent: &str, child: &str| match (parent, child) {
        ("", child) => child.to_owned(),
        (parent, "") => parent.to_owned(),
        (parent, child) => format!("{parent}/{child}"),
    };
    let canvases = contents
        .canvases
        .into_iter()
        .map(|entry| {
            let (head, rest) = entry.folder.split_once('/').unwrap_or((&entry.folder, ""));
            let head = renamed.get(head).map_or(head, String::as_str);
            let filename = format!("{}{EXT}", entry.name);
            let name = if entry.folder.is_empty() {
                renamed
                    .get(&filename)
                    .and_then(|name| name.strip_suffix(EXT))
                    .unwrap_or(&entry.name)
            } else {
                &entry.name
            };
            CanvasMove {
                from: CanvasPath {
                    folder: join(folder, &entry.folder),
                    name: entry.name.clone(),
                },
                to: CanvasPath {
                    folder: join(parent, &join(head, rest)),
                    name: name.to_owned(),
                },
            }
        })
        .collect();
    Ok(FolderRemoval {
        parent: parent.to_owned(),
        renamed_folders,
        canvases,
    })
}

fn apply(project: &Path, action: Action) -> Result<String> {
    let root = directory(project, "canvases", true)?;
    let _checkout = lock_library(&root)?;
    match action {
        Action::Create { folder, name } => {
            let dir = folder_path(&root, &folder, false)?;
            let wanted = name.map(|name| name.trim().to_owned());
            if let Some(name) = &wanted {
                check_name(name)?;
            }
            for _ in 0..64 {
                let name = wanted.clone().unwrap_or_else(crate::store::random_three_word_name);
                let path = dir.join(format!("{name}{EXT}"));
                match File::create_new(&path) {
                    Ok(mut file) => {
                        if let Err(err) = file.write_all(BLANK.as_bytes()) {
                            fs::remove_file(path)?;
                            return Err(err.into());
                        }
                        return Ok(name);
                    }
                    Err(e) if e.kind() == ErrorKind::AlreadyExists => {
                        ensure!(wanted.is_none(), "A canvas named {name} already exists here");
                    }
                    Err(e) => return Err(e.into()),
                }
            }
            bail!("Could not find an unused canvas name")
        }
        Action::Folder { folder, name } => {
            check_name(&name)?;
            let dir = folder_path(&root, &folder, false)?.join(&name);
            fs::create_dir(&dir)?;
            // Git cannot share an empty directory on its own.
            if let Err(e) = File::create_new(dir.join(".gitkeep")) {
                fs::remove_dir(dir)?;
                return Err(e.into());
            }
            Ok(name)
        }
        Action::Move {
            folder,
            name,
            destination,
        } => relocate(
            folder_path(&root, &folder, false)?,
            folder_path(&root, &destination, false)?,
            name,
        ),
        Action::Rename { folder, name, to } => {
            let dir = folder_path(&root, &folder, false)?;
            relocate_as(dir.clone(), dir, &name, to.trim().to_owned())
        }
        // One archived before may have had the same name.
        Action::Archive { folder, name } => {
            let archive = folder_path(&directory(&root, ARCHIVE, true)?, &folder, true)?;
            let new = free_name(&name, |name| archive.join(format!("{name}{EXT}")).symlink_metadata().is_ok());
            relocate_as(folder_path(&root, &folder, false)?, archive, &name, new)
        }
        Action::Restore { folder, name } => relocate(
            folder_path(&directory(&root, ARCHIVE, false)?, &folder, false)?,
            folder_path(&root, &folder, true)?,
            name,
        ),
    }
}

pub(crate) async fn attached(path: String) -> Result<PathBuf> {
    ensure!(
        crate::projects::read_projects()
            .await?
            .iter()
            .any(|p| {
                #[cfg(windows)]
                { crate::git::same_path(Path::new(&p.path), Path::new(&path)) }
                #[cfg(not(windows))]
                { p.path == path }
            }),
        "Attach this project to open its canvases"
    );
    let path = PathBuf::from(path);
    ensure!(
        path.symlink_metadata().is_ok_and(|meta| meta.is_dir() && !crate::store::is_link(&meta)),
        "Project directory is unavailable"
    );
    Ok(path)
}

/// A conversation can edit a board in its managed checkout as well as in the attached root.
pub(crate) async fn document_root(path: String) -> Result<PathBuf> {
    if let Some((root, name)) = crate::store::worktree_parts(&path, true) {
        if !name.contains(['/', '\\']) && check_name(name).is_ok() {
            if let Ok(project) = attached(root.to_owned()).await {
                let claude = directory(&project, ".claude", false)?;
                return directory(&directory(&claude, "worktrees", false)?, name, false);
            }
        }
    }
    attached(path).await
}

/// Read directly from the checkout so a pull or branch switch changes the library.
pub(crate) async fn list(project_path: String) -> Result<Library, crate::Fail> {
    let project = document_root(project_path).await?;
    Ok(tokio::task::spawn_blocking(move || inventory(&project))
        .await
        .context("Canvas scan stopped")??)
}

/// Serialize library moves so concurrent windows cannot take the same file twice.
pub(crate) async fn change(project_path: String, action: Action) -> Result<String, crate::Fail> {
    let project = document_root(project_path).await?;
    Ok(tokio::task::spawn_blocking(move || {
        let _guard = WRITES.blocking_lock();
        apply(&project, action)
    })
    .await
    .context("Canvas update stopped")??)
}

/// Lift a folder's contents under the same lock as canvas saves and moves.
pub(crate) async fn remove_folder(
    project_path: String,
    folder: String,
) -> Result<FolderRemoval, crate::Fail> {
    let project = document_root(project_path).await?;
    Ok(tokio::task::spawn_blocking(move || {
        let _guard = WRITES.blocking_lock();
        lift_folder(&project, &folder)
    })
    .await
    .context("Canvas folder removal stopped")??)
}

pub(crate) fn document_path(project: &Path, folder: &str, name: &str, archived: bool) -> Result<PathBuf> {
    check_name(name)?;
    let root = directory(project, "canvases", false)?;
    let root = if archived {
        directory(&root, ARCHIVE, false)?
    } else {
        root
    };
    let path = folder_path(&root, folder, false)?.join(format!("{name}{EXT}"));
    ensure!(path.symlink_metadata().is_ok_and(|found| found.is_file()), "There is no canvas named “{name}” there");
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removing_a_folder_lifts_items_and_renames_only_conflicts() -> Result<()> {
        let project = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let parent = project.join("canvases/Parent");
        let source = parent.join("Remove");
        fs::create_dir_all(source.join("Nested/Drafts"))?;
        fs::create_dir(source.join("Remove"))?;
        fs::create_dir(parent.join("Nested"))?;
        fs::write(parent.join(".gitkeep"), "")?;
        fs::write(source.join(".gitkeep"), "")?;
        fs::write(parent.join("Home.canvas.json"), "existing")?;
        fs::write(source.join("Home.canvas.json"), "moving")?;
        fs::write(
            source.join("Home (2).canvas.json"),
            "keep the original name",
        )?;
        fs::write(source.join("Nested/Drafts/Child.canvas.json"), "nested")?;
        fs::write(
            source.join("Remove/Reuse.canvas.json"),
            "same-named subfolder",
        )?;
        fs::write(source.join("notes.txt"), "keep loose files")?;
        let removal = lift_folder(&project, "Parent/Remove")?;
        assert_eq!(removal.parent, "Parent");
        assert_eq!(
            removal.renamed_folders.get("Nested").map(String::as_str),
            Some("Nested (2)")
        );
        assert_eq!(
            fs::read_to_string(parent.join("Home.canvas.json"))?,
            "existing"
        );
        assert_eq!(
            fs::read_to_string(parent.join("Home (2).canvas.json"))?,
            "keep the original name"
        );
        assert_eq!(
            fs::read_to_string(parent.join("Home (3).canvas.json"))?,
            "moving"
        );
        assert_eq!(
            fs::read_to_string(parent.join("Nested (2)/Drafts/Child.canvas.json"))?,
            "nested"
        );
        assert_eq!(
            fs::read_to_string(parent.join("Remove (2)/Reuse.canvas.json"))?,
            "same-named subfolder"
        );
        assert!(!source.exists());
        assert_eq!(
            fs::read_to_string(parent.join("notes.txt"))?,
            "keep loose files"
        );
        assert!(parent.join(".gitkeep").is_file());
        assert!(removal.canvases.iter().any(|canvas| {
            canvas.from.folder == "Parent/Remove"
                && canvas.from.name == "Home"
                && canvas.to.folder == "Parent"
                && canvas.to.name == "Home (3)"
        }));
        assert!(removal.canvases.iter().any(|canvas| {
            canvas.from.folder == "Parent/Remove/Nested/Drafts"
                && canvas.to.folder == "Parent/Nested (2)/Drafts"
                && canvas.to.name == "Child"
        }));
        fs::remove_dir_all(project)?;
        Ok(())
    }

    #[test]
    fn removing_a_folder_leaves_no_old_canvas_path_behind() -> Result<()> {
        let project = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let root = project.join("canvases");
        fs::create_dir_all(root.join("A/A"))?;
        let original = "original";
        fs::write(root.join("A/X.canvas.json"), original)?;
        fs::write(root.join("A/A/X.canvas.json"), original)?;
        let removal = lift_folder(&project, "A")?;
        assert_eq!(
            removal.renamed_folders.get("A").map(String::as_str),
            Some("A (2)")
        );
        assert!(document_path(&project, "A", "X", false).is_err());
        assert_eq!(fs::read_to_string(root.join("X.canvas.json"))?, original);
        assert_eq!(
            fs::read_to_string(root.join("A (2)/X.canvas.json"))?,
            original
        );
        fs::remove_dir_all(project)?;
        Ok(())
    }

    #[test]
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    fn removing_a_folder_can_number_a_canvas_at_the_filename_limit() -> Result<()> {
        let project = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let root = project.join("canvases");
        let source = root.join("Remove");
        fs::create_dir_all(&source)?;
        let name = "a".repeat(255 - EXT.len());
        let filename = format!("{name}{EXT}");
        fs::write(root.join(&filename), "existing")?;
        fs::write(source.join(&filename), "moving")?;
        let removal = lift_folder(&project, "Remove")?;
        let moved = &removal.canvases[0];
        assert_eq!(moved.from.name, name);
        assert!(moved.to.name.ends_with(" (2)"));
        assert_eq!(fs::read_to_string(root.join(&filename))?, "existing");
        assert_eq!(
            fs::read_to_string(root.join(format!("{}{EXT}", moved.to.name)))?,
            "moving"
        );
        assert!(!source.exists());
        fs::remove_dir_all(project)?;
        Ok(())
    }

    #[test]
    fn removing_a_folder_preserves_the_archive_and_accepts_empty_folders() -> Result<()> {
        let project = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let root = project.join("canvases");
        fs::create_dir_all(root.join(".archive/Empty"))?;
        fs::create_dir(root.join("Empty"))?;
        fs::write(root.join(".archive/Empty/Archived.canvas.json"), "archived")?;
        fs::write(root.join("Empty/.gitkeep"), "")?;
        assert!(lift_folder(&project, "").is_err());
        assert!(lift_folder(&project, ".archive").is_err());
        assert!(lift_folder(&project, "Empty/../.archive").is_err());
        let removal = lift_folder(&project, "Empty")?;
        assert!(removal.canvases.is_empty());
        assert!(!root.join("Empty").exists());
        assert_eq!(
            fs::read_to_string(root.join(".archive/Empty/Archived.canvas.json"))?,
            "archived"
        );
        fs::remove_dir_all(project)?;
        Ok(())
    }

    #[test]
    fn rename_keeps_the_file_and_refuses_a_taken_or_invalid_name() -> Result<()> {
        let project = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&project)?;
        let name = apply(&project, Action::Create { folder: "".into(), name: None })?;
        let other = apply(&project, Action::Create { folder: "".into(), name: None })?;
        let rename = |name: &str, to: &str| Action::Rename {
            folder: "".into(),
            name: name.into(),
            to: to.into(),
        };
        let path = |name: &str| project.join("canvases").join(format!("{name}{EXT}"));
        let named = |name: &str| Action::Create { folder: "".into(), name: Some(name.into()) };
        assert_eq!(apply(&project, named(" Launch poster "))?, "Launch poster");
        assert!(apply(&project, named("Launch poster")).is_err());
        assert!(apply(&project, named("../up")).is_err());
        fs::write(path(&name), "mine")?;
        assert_eq!(apply(&project, rename(&name, "  Home page "))?, "Home page");
        assert!(!path(&name).exists());
        assert_eq!(fs::read_to_string(path("Home page"))?, "mine");
        assert!(apply(&project, rename("Home page", &other)).is_err());
        assert_eq!(fs::read_to_string(path("Home page"))?, "mine");
        for bad in ["", "  ", ".hidden", "a/b", "../up"] {
            assert!(
                apply(&project, rename("Home page", bad)).is_err(),
                "{bad:?}"
            );
        }
        assert_eq!(
            apply(&project, rename("Home page", "home Page"))?,
            "home Page"
        );
        assert!(inventory(&project)?
            .canvases
            .iter()
            .any(|c| c.name == "home Page"));
        assert_eq!(
            apply(&project, rename("home Page", "home Page"))?,
            "home Page"
        );
        fs::remove_dir_all(project)?;
        Ok(())
    }

    #[test]
    fn created_files_survive_move_archive_restore_and_a_fresh_scan() -> Result<()> {
        let project = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&project)?;
        assert!(inventory(&project)?.canvases.is_empty());
        let name = apply(&project, Action::Create { folder: "".into(), name: None })?;
        let bytes = fs::read(project.join("canvases").join(format!("{name}{EXT}")))?;
        assert_eq!(serde_json::from_slice::<serde_json::Value>(&bytes)?["version"], 2);
        let another = apply(&project, Action::Create { folder: "".into(), name: None })?;
        assert_ne!(name, another);
        apply(
            &project,
            Action::Folder {
                folder: "".into(),
                name: "Website".into(),
            },
        )?;
        assert!(project.join("canvases/Website/.gitkeep").is_file());
        apply(
            &project,
            Action::Move {
                folder: "".into(),
                name: name.clone(),
                destination: "Website".into(),
            },
        )?;
        apply(
            &project,
            Action::Archive {
                folder: "Website".into(),
                name: name.clone(),
            },
        )?;
        assert!(inventory(&project)?
            .canvases
            .iter()
            .any(|c| c.name == name && c.archived));
        let live = project.join("canvases/Website").join(format!("{name}{EXT}"));
        fs::write(&live, "a second one")?;
        let second = apply(&project, Action::Archive { folder: "Website".into(), name: name.clone() })?;
        assert_eq!(second, format!("{name} (2)"));
        assert!(!live.exists());
        let restore = || Action::Restore {
            folder: "Website".into(),
            name: name.clone(),
        };
        let original = project
            .join("canvases/Website")
            .join(format!("{name}{EXT}"));
        fs::write(&original, "existing")?;
        assert!(apply(&project, restore()).is_err());
        assert_eq!(fs::read_to_string(&original)?, "existing");
        fs::remove_file(&original)?;
        apply(&project, restore())?;
        assert_eq!(fs::read(original)?, bytes);
        assert!(apply(
            &project,
            Action::Create {
                folder: "../".into(),
                name: None,
            }
        )
        .is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&project, project.join("canvases/alias"))?;
            assert!(apply(
                &project,
                Action::Create {
                    folder: "alias".into(),
                    name: None,
                }
            )
            .is_err());
        }
        fs::remove_dir_all(project)?;
        Ok(())
    }
}
