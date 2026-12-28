//! Local design files share the same picker, background queue and undo boundary.
use super::{App, Decoded, Destination, FileHandle, Format, Prepared, Report, Source, Target, Transaction, Tx};

#[derive(Clone, Copy)]
pub(super) enum FileKind {
    Figma,
    Sketch,
    Penpot,
}

impl FileKind {
    pub(super) fn format(self) -> Format {
        match self {
            Self::Figma => Format::Figma,
            Self::Sketch => Format::Sketch,
            Self::Penpot => Format::Penpot,
        }
    }

    fn options(self) -> rune::FileDialogOptions {
        let (title, label, extension) = match self {
            Self::Figma => (tr!("Import Figma Design files"), "Figma Design", "fig"),
            Self::Sketch => (tr!("Import Sketch File"), "Sketch", "sketch"),
            Self::Penpot => (tr!("Import Penpot File"), "Penpot", "penpot"),
        };
        rune::FileDialogOptions { title: title.into(), ..Default::default() }.filter(label, &[extension])
    }

    pub(super) fn read(self, file: &FileHandle) -> Result<Decoded, String> {
        // Use the reader's bounded disk path whenever possible. Browser uploads
        // supply bytes and a name instead.
        if let Some(path) = file.path() {
            return match self {
                Self::Figma => design_figma::from_path(path).map(Decoded::figma),
                Self::Sketch => design_sketch::from_path(path).map(Decoded::Sketch),
                Self::Penpot => design_penpot::from_path(path).map(Decoded::Penpot),
            };
        }
        let name = file.name();
        let bytes = file.read_bytes().map_err(|err| format!("Couldn't open {name} ({err})."))?;
        match self {
            Self::Figma => design_figma::from_named(name, &bytes).map(Decoded::figma),
            Self::Sketch => design_sketch::from_named(name, &bytes).map(Decoded::Sketch),
            Self::Penpot => design_penpot::from_named(name, &bytes).map(Decoded::Penpot),
        }
    }
}

impl App {
    pub fn choose_figma_files(&mut self, tx: &mut Tx) {
        self.choose_design_files(tx, FileKind::Figma);
    }

    pub fn choose_sketch_files(&mut self, tx: &mut Tx) {
        self.choose_design_files(tx, FileKind::Sketch);
    }

    pub fn choose_penpot_files(&mut self, tx: &mut Tx) {
        self.choose_design_files(tx, FileKind::Penpot);
    }

    fn choose_design_files(&mut self, tx: &mut Tx, kind: FileKind) {
        if self.import_blocked() { return; }
        let target = self.editor().map(Target::of);
        crate::files::pick(tx, kind.options(), move |s: &mut App, result, _| match result {
            Ok(Some(files)) if !files.is_empty() => {
                s.start_import_at(Source::Files(kind, files), Destination::Pages, target)
            }
            Ok(_) => {}
            Err(err) => s.import_error(format!("Couldn't open the file dialog ({err}).")),
        });
    }

    pub fn open_figma_files(&mut self, files: Vec<FileHandle>) {
        if !files.is_empty() {
            self.start_import(Source::Files(FileKind::Figma, files), Destination::Pages);
        }
    }
}

impl From<design_sketch::ImportPlan> for Prepared<'static> {
    fn from(plan: design_sketch::ImportPlan) -> Self {
        Self {
            tx: Transaction::new("Import from Sketch", plan.operations),
            roots: plan.roots,
            report: Report {
                summary: tr!("Imported {{0}} Sketch layers.", plan.layer_count),
                details: plan.warnings,
                ..Default::default()
            },
            assets: Vec::new(),
        }
    }
}

impl From<design_penpot::ImportPlan> for Prepared<'static> {
    fn from(plan: design_penpot::ImportPlan) -> Self {
        Self {
            tx: Transaction::new("Import from Penpot", plan.operations),
            roots: plan.roots,
            report: Report {
                summary: tr!("Imported {{0}} Penpot layers.", plan.layer_count),
                details: plan.warnings,
                ..Default::default()
            },
            assets: Vec::new(),
        }
    }
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;
    use rune::Runtime;
    use std::path::PathBuf;

    fn pick(app: App, item: &str, extension: &str, paths: Option<Vec<PathBuf>>) -> Runtime<App> {
        let mut rt = Runtime::new(app, crate::view, (960., 620.), rune::Env::default());
        rt.frame(0.);
        if rt.state.editor().is_some() {
            rt.update(|app, tx| app.choose_sketch_files(tx));
        } else {
            rt.click("home/import");
            rt.frame(0.016);
            rt.click(item);
            rt.frame(0.032);
            if extension == "fig" {
                assert!(rt.find("figma/url").is_some() && rt.find("figma/token").is_some());
                rt.click("figma/choose-file");
                rt.frame(0.048);
            }
        }
        let (_, options) = rt.file_dialog().expect("file chooser");
        assert_eq!(options.filters[0].1, [extension]);
        assert!(rt.state.menu.is_none() && rt.state.figma_import.link_dialog.is_none());
        rt.resolve_file_dialog_files(paths).expect("choose files");
        rt.frame(0.064);
        super::super::tests::finish_design_import(&mut rt, 10);
        rt
    }

    fn sketch() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../crates/design-sketch/fixtures/sample.sketch")
    }

    #[test]
    fn cancelling_or_choosing_an_invalid_file_keeps_the_library_empty() {
        for (item, extension) in [("menu/item/0/figma", "fig"), ("menu/item/2/sketch", "sketch"), ("menu/item/3/penpot", "penpot")] {
            let dir = tempfile::tempdir().expect("library");
            let path = dir.path().join(format!("broken.{extension}"));
            std::fs::write(&path, "bad archive").unwrap();
            for choice in [None, Some(vec![path])] {
                let cancelled = choice.is_none();
                let app = App::init_at(dir.path().join("design.db"), true);
                let rt = pick(app, item, extension, choice);
                let crate::Screen::Home(home) = &rt.state.screen else { panic!("expected Home") };
                assert_eq!(home.error.is_none(), cancelled);
                assert!(rt.state.db.as_ref().unwrap().list(design_db::Listing::Active).unwrap().is_empty());
            }
        }
    }

    #[test]
    fn sketch_files_import_into_a_design_and_report_warnings() {
        let dir = tempfile::tempdir().expect("library");
        let app = App::init_at(dir.path().join("design.db"), true);
        let rt = pick(app, "menu/item/2/sketch", "sketch", Some(vec![sketch()]));
        let editor = rt.state.editor().expect("imported design");
        assert!(editor.doc.nodes.len() >= 8, "expected the card frame, shapes and text");
        assert_eq!(editor.doc.pages()[0].name, "Screens");
        let report = editor.figma_report.as_ref().expect("report");
        assert!(report.details.iter().any(|warning| warning.contains("gradient fill omitted")));
    }

    #[test]
    fn multiple_sketch_files_keep_every_warning_and_show_the_new_page() {
        let dir = tempfile::tempdir().expect("library");
        let mut app = App::init_at(dir.path().join("design.db"), true);
        app.create();
        let rt = pick(app, "menu/item/2/sketch", "sketch", Some(vec![sketch(), sketch()]));
        let editor = rt.state.editor().expect("editor");
        let pages = editor.doc.pages();
        assert_eq!(pages.len(), 2);
        assert!(pages[1].id.is_some());
        assert_eq!(editor.page, pages[1].id, "the imported page should be shown");
        let report = editor.figma_report.as_ref().expect("report");
        assert_eq!(report.details.iter().filter(|w| w.contains("gradient fill omitted")).count(), 2);
        assert!(report.summary.contains("Sketch"));
    }

    fn empty_penpot(dir: &std::path::Path) -> PathBuf {
        use std::io::Write;
        let path = dir.join("Empty.penpot");
        let mut zip = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
        for (entry, json) in [
            ("manifest.json", r#"{"type":"penpot/export-files","version":1,"files":[{"id":"file","name":"Empty"}]}"#),
            ("files/file/pages/page.json", r#"{"name":"Blank","index":0}"#),
        ] {
            zip.start_file(entry, zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(json.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
        path
    }

    fn penpot_card() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../crates/design-penpot/tests/fixtures/penpot-library-card.penpot")
    }

    #[test]
    fn failed_import_archives_only_the_new_blank_design() {
        let dir = tempfile::tempdir().unwrap();
        let app = App::init_at(dir.path().join("design.db"), true);
        let prior = app.db.as_ref().unwrap().create("Empty").unwrap();
        let rt = pick(app, "menu/item/3/penpot", "penpot", Some(vec![empty_penpot(dir.path())]));
        let crate::Screen::Home(home) = &rt.state.screen else { panic!("expected Home") };
        assert!(home.error.as_deref().is_some_and(|e| e.contains("No editable Penpot layers")), "{:?}", home.error);
        assert!(rt.state.tab_order.is_empty());
        assert_eq!(home.designs.len(), 1);
        assert_eq!(home.designs[0].id, prior.id);
        let db = rt.state.db.as_ref().unwrap();
        let active = db.list(design_db::Listing::Active).unwrap();
        assert_eq!(active.len(), 1);
        assert_eq!(active[0].id, prior.id);
        let archived = db.list(design_db::Listing::Archived).unwrap();
        assert_eq!(archived.len(), 1);
        assert_eq!(archived[0].name, "Empty");
    }

    #[test]
    fn failed_import_in_a_batch_keeps_the_successful_file_open_in_either_order() {
        for empty_first in [true, false] {
            let dir = tempfile::tempdir().unwrap();
            let app = App::init_at(dir.path().join("design.db"), true);
            let mut paths = vec![empty_penpot(dir.path()), penpot_card()];
            if !empty_first { paths.reverse(); }
            let rt = pick(app, "menu/item/3/penpot", "penpot", Some(paths));
            let editor = rt.state.editor().expect("imported card");
            assert!(!editor.doc.nodes.is_empty());
            let db = rt.state.db.as_ref().unwrap();
            let active = db.list(design_db::Listing::Active).unwrap();
            assert_eq!(active.len(), 1);
            assert_eq!(active[0].id, editor.design.id);
            assert_eq!(active[0].revision, 1);
            assert_eq!(db.list(design_db::Listing::Archived).unwrap().len(), usize::from(empty_first));
        }
    }

    #[test]
    fn penpot_from_home_saves_editable_layers_in_one_undo_step() {
        let dir = tempfile::tempdir().expect("library");
        let app = App::init_at(dir.path().join("design.db"), true);
        let path = penpot_card();
        let mut rt = pick(app, "menu/item/3/penpot", "penpot", Some(vec![path]));
        let editor = rt.state.editor().expect("new design");
        let saved = rt.state.db.as_ref().unwrap().get(&editor.design.id).unwrap();
        assert_eq!(saved.summary.revision, 1);
        let names = saved.document.nodes.values().filter_map(design_model::Node::as_element)
            .filter_map(|e| e.attributes.get(design_model::NAME_ATTRIBUTE)).collect::<Vec<_>>();
        for layer in ["Card", "Accent", "Dot", "Title"] {
            assert!(names.iter().any(|name| name.as_str() == layer), "missing {layer}");
        }
        assert_eq!(saved.document.nodes, editor.doc.nodes);
        rt.state.with_editor(|editor, db| {
            editor.undo(db);
            assert!(editor.doc.nodes.is_empty());
            editor.redo(db);
            assert_eq!(editor.doc.nodes, saved.document.nodes);
        });
    }
}
