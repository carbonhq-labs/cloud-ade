//! Files that come from and go to the person's computer. The desktop has dialogs and paths; a
//! browser has uploads and downloads, whose contents arrive later.

use rune::{El, FileDialogError, FileDialogOptions, FileHandle, Tx};
use design_server::export::Rendered;

use crate::App;
use crate::export::Notes;

#[cfg(not(target_arch = "wasm32"))]
mod place {
    use super::*;

    pub fn pick(tx: &mut Tx, options: FileDialogOptions, then: impl FnOnce(&mut App, Picked, &mut Tx) + Send + 'static) {
        tx.open_files(options, move |s: &mut App, result, tx| {
            then(s, result.map(|paths| paths.map(|paths| paths.into_iter().map(FileHandle::from_path).collect())), tx);
        });
    }

    pub fn on_drop<T: Send + 'static>(
        el: El, begin: impl Fn(&mut App, usize, Option<[f32; 2]>, &mut Tx) -> T + Send + Sync + 'static,
        then: impl Fn(&mut App, T, Vec<FileHandle>, &mut Tx) + Send + Sync + 'static,
    ) -> El {
        el.on_drop_files(move |s: &mut App, paths, tx| {
            let at = tx.drop_point().map(|p| [p.x, p.y]);
            let begun = begin(s, paths.len(), at, tx);
            then(s, begun, paths.iter().map(FileHandle::from_path).collect(), tx);
        })
    }

    pub fn pick_into<T: Send + 'static>(
        tx: &mut Tx, options: FileDialogOptions, begin: impl FnOnce(&mut App, Result<usize, FileDialogError>, &mut Tx) -> Option<T> + Send + 'static,
        then: impl FnOnce(&mut App, T, Vec<FileHandle>, &mut Tx) + Send + 'static,
    ) {
        pick(tx, options, move |s, result, tx| match result {
            Ok(Some(files)) => if let Some(begun) = begin(s, Ok(files.len()), tx) { then(s, begun, files, tx); },
            Ok(None) => {}
            Err(e) => { begin(s, Err(e), tx); }
        });
    }

    pub fn save(s: &mut App, tx: &mut Tx, name: String, bytes: Vec<u8>, notes: Notes) {
        let Some(design) = s.editor().map(|ed| ed.design.id.clone()) else { return };
        let options = FileDialogOptions { title: tr!("Export").into(), file_name: Some(name), ..Default::default() };
        s.save_dialog_open = true;
        tx.save_file(options, move |s: &mut App, result, tx| {
            s.save_dialog_open = false;
            tx.wake_after(std::time::Duration::ZERO);
            let message = match result {
                Ok(Some(path)) => Some(match std::fs::write(&path, &bytes) {
                    Ok(()) => notice!("Exported {{0}}.", path.file_name().unwrap_or(path.as_os_str()).to_string_lossy()),
                    Err(e) => notice!("Could not write {{0}} ({{1}}).", path.display(), e),
                }),
                Ok(None) => None,
                Err(err) => Some(notice!("The save dialog could not open ({{0}}).", err)),
            };
            if let Some(e) = s.editor_by_id_mut(&design) && let Some(message) = message {
                e.export_notice(Some(message), notes);
            }
        });
    }

    pub fn save_all(s: &mut App, tx: &mut Tx, made: Made) {
        let Some(design) = s.editor().map(|ed| ed.design.id.clone()) else { return };
        let notes = made.notes;
        let files = made.files;
        let options = FileDialogOptions { title: tr!("Export layer to folder").into(), ..Default::default() };
        s.save_dialog_open = true;
        tx.open_folder(options, move |s: &mut App, result, tx| {
            s.save_dialog_open = false;
            tx.wake_after(std::time::Duration::ZERO);
            let message = match result {
                Ok(Some(dir)) => {
                    let failed: Vec<String> = files.iter()
                        .filter_map(|(name, bytes)| write(&dir, name, bytes).err().map(|e| format!("{name} ({e})")))
                        .collect();
                    Some(if failed.is_empty() {
                        notice!("Exported {{0}} to {{1}}.", files.iter().map(|(n, _)| n.as_str()).collect::<Vec<_>>().join(", "), dir.display())
                    } else {
                        notice!("Could not write {{0}} in {{1}}. Check the folder is writable.", failed.join(", "), dir.display())
                    })
                }
                Ok(None) => None,
                Err(err) => Some(notice!("The folder dialog could not open ({{0}}). Nothing was exported.", err)),
            };
            if let Some(e) = s.editor_by_id_mut(&design) && let Some(message) = message {
                e.export_notice(Some(message), notes);
            }
        });
    }

    fn write(dir: &std::path::Path, name: &str, bytes: &[u8]) -> std::io::Result<()> {
        use std::io::Write;

        let target = dir.join(name);
        let temporary = dir.join(format!(".{}.tmp", design_model::new_id("export")));
        let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&temporary)?;
        let result = file.write_all(bytes);
        drop(file);
        let result = result.and_then(|()| std::fs::rename(&temporary, target));
        if result.is_err() {
            let _ = std::fs::remove_file(temporary);
        }
        result
    }
}

#[cfg(target_arch = "wasm32")]
mod place {
    use std::sync::Arc;

    use super::*;

    /// As large as the Figma files the desktop opens.
    const MAX_FILE: u64 = 512 * 1024 * 1024;

    fn load(s: &App, files: Vec<FileHandle>, then: impl FnOnce(&mut App, Vec<FileHandle>, &mut Tx) + Send + 'static) {
        let Some(page) = &s.page else { return };
        let handle = page.handle.clone();
        wasm_bindgen_futures::spawn_local(async move {
            let (mut read, mut problems) = (Vec::with_capacity(files.len()), Vec::new());
            for file in files {
                if file.size().is_some_and(|size| size > MAX_FILE) {
                    problems.push(format!("{} is larger than 512 MB", file.name()));
                    continue;
                }
                match file.read().await {
                    Ok(bytes) => read.push(FileHandle::from_bytes(file.name(), bytes)),
                    Err(e) => problems.push(format!("{} could not be read ({e})", file.name())),
                }
            }
            crate::web::Change::change(&handle, move |s, tx| {
                if !read.is_empty() { then(s, read, tx); }
                if !problems.is_empty() { s.show_error(format!("{}.", problems.join(". "))); }
            });
        });
    }

    pub fn pick(tx: &mut Tx, options: FileDialogOptions, then: impl FnOnce(&mut App, Picked, &mut Tx) + Send + 'static) {
        tx.pick_files(options, move |s: &mut App, result, tx| match result {
            Ok(Some(files)) => load(s, files, move |s, files, tx| then(s, Ok(Some(files)), tx)),
            other => then(s, other, tx),
        });
    }

    pub fn on_drop<T: Send + 'static>(
        el: El, begin: impl Fn(&mut App, usize, Option<[f32; 2]>, &mut Tx) -> T + Send + Sync + 'static,
        then: impl Fn(&mut App, T, Vec<FileHandle>, &mut Tx) + Send + Sync + 'static,
    ) -> El {
        let then = Arc::new(then);
        el.on_drop_file_handles(move |s: &mut App, files, tx| {
            let (at, then) = (tx.drop_point().map(|p| [p.x, p.y]), then.clone());
            let begun = begin(s, files.len(), at, tx);
            load(s, files.to_vec(), move |s, files, tx| then(s, begun, files, tx));
        })
    }

    pub fn pick_into<T: Send + 'static>(
        tx: &mut Tx, options: FileDialogOptions, begin: impl FnOnce(&mut App, Result<usize, FileDialogError>, &mut Tx) -> Option<T> + Send + 'static,
        then: impl FnOnce(&mut App, T, Vec<FileHandle>, &mut Tx) + Send + 'static,
    ) {
        tx.pick_files(options, move |s: &mut App, result, tx| match result {
            Ok(Some(files)) => if let Some(begun) = begin(s, Ok(files.len()), tx) { load(s, files, move |s, files, tx| then(s, begun, files, tx)); },
            Ok(None) => {}
            Err(e) => { begin(s, Err(e), tx); }
        });
    }

    pub fn save(s: &mut App, _: &mut Tx, name: String, bytes: Vec<u8>, notes: Notes) {
        if let Some(ed) = s.editor_mut() { download(ed, vec![(name, bytes)], notes); }
    }

    pub fn save_all(s: &mut App, _: &mut Tx, made: Made) {
        if let Some(ed) = s.editor_mut() { download(ed, made.files, made.notes); }
    }

    pub fn download(ed: &mut crate::editor::Editor, files: Vec<(String, Vec<u8>)>, notes: Notes) {
        let failed = files.iter().filter(|(name, bytes)| design_web::download(name, bytes).is_err()).count();
        let names = files.iter().map(|(name, _)| name.as_str()).collect::<Vec<_>>().join(", ");
        let message = if failed > 0 {
            Some(notice!("The browser stopped the download of {{0}}. Allow downloads for this page and try again.", names))
        // Carbon asks where to save, so nothing is on disk yet.
        } else if crate::LINKED { None } else { Some(notice!("Downloaded {{0}}.", names)) };
        ed.export_notice(message, notes);
    }
}

use place::on_drop;
#[cfg(target_arch = "wasm32")]
pub use place::download;
pub use place::{pick, pick_into, save, save_all};

/// The chosen files, `None` when the person changed their mind.
pub type Picked = Result<Option<Vec<FileHandle>>, FileDialogError>;

/// Files and warnings from a single export, including all of a layer's presets.
#[derive(Default)]
pub struct Made {
    pub files: Vec<(String, Vec<u8>)>,
    pub notes: Notes,
}

impl Made {
    pub fn push(&mut self, name: String, file: Rendered) {
        let bytes = match file {
            Rendered::Bytes(bytes) => bytes,
            Rendered::Svg(file) => {
                self.notes.svg = true;
                self.notes.lines.extend(file.notes);
                self.notes.lines.sort();
                self.notes.lines.dedup();
                file.svg.into_bytes()
            }
        };
        self.files.push((name, bytes));
    }
}

pub trait DropFiles {
    /// Takes files dropped here. `begin` runs at once, with how many there are and where they
    /// landed in the window. A browser reads them before `then` gets them, and what `begin` gave;
    /// the design can have changed by then.
    fn on_files<T: Send + 'static>(
        self, begin: impl Fn(&mut App, usize, Option<[f32; 2]>, &mut Tx) -> T + Send + Sync + 'static,
        then: impl Fn(&mut App, T, Vec<FileHandle>, &mut Tx) + Send + Sync + 'static,
    ) -> Self;
}

impl DropFiles for El {
    fn on_files<T: Send + 'static>(
        self, begin: impl Fn(&mut App, usize, Option<[f32; 2]>, &mut Tx) -> T + Send + Sync + 'static,
        then: impl Fn(&mut App, T, Vec<FileHandle>, &mut Tx) + Send + Sync + 'static,
    ) -> Self {
        on_drop(self, begin, then)
    }
}

pub fn extension(file: &FileHandle) -> String {
    file.extension().unwrap_or_default().to_ascii_lowercase()
}
