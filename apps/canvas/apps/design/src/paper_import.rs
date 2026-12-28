//! Layers from public Paper files and the clipboard. A worker fetches their pictures
//! so the layers and the pictures land in one undo step.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, TryRecvError};
use std::time::Duration;
use rune::time::Instant;

use rune::Tx;

use crate::figma_import::Target;
use crate::{App, Screen};

/// Pictures fetched at once.
const FETCHERS: usize = 8;
/// After this long no further picture is started, and the layers land with what there is.
const PATIENCE: Duration = Duration::from_secs(20);

pub struct Picture {
    pub src: String,
    pub media: &'static str,
    pub bytes: Vec<u8>,
}

pub struct Job {
    target: Target,
    html: String,
    parent: Option<String>,
    receiver: Receiver<Vec<Picture>>,
}

fn media(bytes: &[u8]) -> Option<&'static str> {
    design_figma::image_media(bytes)
        .or_else(|| std::str::from_utf8(bytes).is_ok_and(design_icons::svg::looks_like_svg).then_some("image/svg+xml"))
}

fn fetch(sources: &[String], get: impl Fn(&str) -> Option<Vec<u8>> + Sync) -> Vec<Picture> {
    let (next, started) = (AtomicUsize::new(0), Instant::now());
    let fetcher = || {
        let mut found = Vec::new();
        while started.elapsed() < PATIENCE && let Some(src) = sources.get(next.fetch_add(1, Ordering::Relaxed)) {
            if let Some(bytes) = get(src) && let Some(media) = media(&bytes) {
                found.push(Picture { src: src.clone(), media, bytes });
            }
        }
        found
    };
    std::thread::scope(|scope| {
        let fetchers: Vec<_> = (0..FETCHERS.min(sources.len())).map(|_| scope.spawn(fetcher)).collect();
        fetchers.into_iter().filter_map(|f| f.join().ok()).flatten().collect()
    })
}

/// A file can reference far more pictures than a clipboard selection. Keep the
/// worker's memory bounded even if every image approaches the per-image limit.
#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn file_pictures(sources: &[String]) -> Vec<Picture> {
    use std::io::Read;
    use design_render::images::{MAX_REMOTE_BYTES, public_agent};

    if sources.is_empty() { return Vec::new(); }
    let agent = public_agent();
    let remaining = AtomicUsize::new(256 * 1024 * 1024);
    fetch(sources, |src| {
        if remaining.load(Ordering::Relaxed) == 0 { return None; }
        let mut bytes = Vec::new();
        agent.get(src).call().ok()?.into_reader().take(MAX_REMOTE_BYTES).read_to_end(&mut bytes).ok()?;
        if bytes.len() as u64 >= MAX_REMOTE_BYTES { return None; }
        remaining.try_update(Ordering::Relaxed, Ordering::Relaxed, |left| left.checked_sub(bytes.len())).ok()?;
        Some(bytes)
    })
}

/// Project files can be opened in another library without this machine's
/// guest source list. Keep only embedded pictures and assets saved by this import.
#[cfg(not(target_arch = "wasm32"))]
struct LocalPictures<'a> {
    saved: std::collections::BTreeMap<&'a str, String>,
    omitted: bool,
}

#[cfg(not(target_arch = "wasm32"))]
impl LocalPictures<'_> {
    fn picture(&mut self, src: &str) -> Option<String> {
        let src = src.trim();
        if let Some(local) = self.saved.get(src) { return Some(local.clone()); }
        if src.starts_with("data:image/") { return Some(src.to_owned()); }
        self.omitted |= !src.is_empty();
        None
    }

    fn attributes(&mut self, element: &mut design_model::ElementNode) {
        use serde_json::Value;
        element.attributes.retain(|key, value| {
            match key.to_ascii_lowercase().as_str() {
                "href" | "xlink:href" if value.trim().starts_with('#') => true,
                "href" if element.tag == "a" && ["https://", "http://", "mailto:"].iter().any(|prefix| value.starts_with(prefix)) => true,
                "src" | "href" | "xlink:href" | "poster" => {
                    let Some(local) = self.picture(value) else { return false };
                    *value = local;
                    true
                }
                // Paper's image fills use src. Never let a second source override it.
                "srcset" => { self.omitted = true; false }
                "data-shader-params" => {
                    let Ok(Value::Object(mut params)) = serde_json::from_str(value) else { return false };
                    if let Some(image) = params.remove("image") {
                        if let Some(local) = image.as_str().and_then(|src| self.picture(src)) {
                            params.insert("image".into(), Value::String(local));
                        }
                        *value = Value::Object(params).to_string();
                    }
                    true
                }
                "fill" | "stroke" | "filter" | "mask" | "clip-path" => self.css(key, value),
                _ => true,
            }
        });
    }

    fn declarations(&mut self, styles: &mut design_model::Props) {
        // Restrict a standalone color binding to the color slot. A variable
        // from the destination library must never supply an image instead.
        if let Some(value) = styles.get("background")
            && Self::color_binding(value)
            && let Some(color) = styles.remove("background")
        {
            styles.entry("background-color".into()).or_insert(color);
        }
        styles.retain(|key, value| self.css(key, value));
    }

    fn color_binding(value: &str) -> bool {
        use design_css::tokens::{function, split_once_top, split_ws};
        if !value.starts_with("var(--") || split_ws(value).len() != 1 { return false; }
        let Some((_, body)) = function(value) else { return false };
        match split_once_top(body, ',') {
            None => !body.contains(['(', ')']),
            Some((_, fallback)) => design_css::color::parse_color(fallback).is_some(),
        }
    }

    fn css(&mut self, key: &str, value: &mut String) -> bool {
        if key.starts_with("--") && (value.contains("asset:") || value.contains("/api/asset/") || value.contains("://")) {
            self.omitted = true;
            return false;
        }
        if !value.contains('(') { return true; }
        let image = matches!(key, "background" | "background-image" | "mask" | "mask-image" | "-webkit-mask" | "-webkit-mask-image");
        let lower = value.to_ascii_lowercase();
        if !(lower.contains("url") || lower.contains("image") || lower.contains("src") || image && lower.contains("var(")) {
            return true;
        }
        // Preserve the layer count so size and position lists still line up.
        let layers = design_css::tokens::split_top(value, ',').into_iter().map(|layer| {
            self.layer(key, layer, image).unwrap_or_else(|| {
                self.omitted = true;
                "none".into()
            })
        }).collect::<Vec<_>>();
        *value = layers.join(", ");
        true
    }

    fn layer(&mut self, key: &str, layer: &str, image: bool) -> Option<String> {
        use design_css::tokens::{function, split_ws};
        let lower = layer.to_ascii_lowercase();
        let mut urls = 0;
        for (i, _) in lower.match_indices('(') {
            let prefix = lower[..i].trim_end();
            // These functions also accept bare strings as picture sources.
            // Design cannot render the candidates or select a resolution.
            if prefix.ends_with("image-set") || prefix.ends_with("image") || prefix.ends_with("src") {
                return None;
            }
            if prefix.ends_with("url") { urls += 1; }
        }
        if urls == 0 && !(image && lower.contains("var(")) { return Some(layer.to_owned()); }

        // Rewrite only the image token of a shorthand. Whitespace in quoted
        // URLs, gradients and color functions is internal to their token.
        let mut parts = Vec::new();
        for token in split_ws(layer) {
            match function(token) {
                Some((name, body)) if name == "url" => {
                    let src = body.trim().trim_matches(['"', '\'']).trim();
                    if src.contains(['(', ')', '"', '\'']) { return None; }
                    urls -= 1;
                    if src.starts_with('#') && !key.starts_with("background") {
                        parts.push(token.to_owned());
                    } else {
                        parts.push(format!("url('{}')", self.picture(src)?));
                    }
                }
                // Variables within color functions are color inputs. A bare
                // variable in an image slot could name an unrelated asset.
                Some((name, _)) if name.ends_with("gradient") || matches!(name.as_str(),
                    "color-mix" | "color" | "rgb" | "rgba" | "hsl" | "hsla" | "oklab" | "oklch"
                ) => parts.push(token.to_owned()),
                _ if image && token.to_ascii_lowercase().contains("var(") => return None,
                _ => parts.push(token.to_owned()),
            }
        }
        // Reject unparsed or nested URLs, including a space before '('.
        (urls == 0).then(|| parts.join(" "))
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn prepare(mut plan: design_paper::file::Plan, pictures: &[Picture]) -> crate::figma_import::Prepared<'_> {
    use design_db::ImportAsset;
    use design_model::{Node, Operation, Transaction};
    use crate::figma_import::{Prepared, Report};

    let mut assets = Vec::new();
    let mut sources = std::collections::BTreeMap::new();
    for Picture { src, media, bytes } in pictures {
        let name = src.rsplit('/').next().unwrap_or(src);
        let asset = ImportAsset::new(format!("Paper {name}"), media, bytes);
        sources.insert(src.as_str(), format!("/api/asset/{}", asset.id()));
        assets.push(asset);
    }
    let mut local = LocalPictures { saved: sources, omitted: plan.pictures.len() > assets.len() };
    for op in &mut plan.operations {
        match op {
            Operation::NodeInsert { node: Node::Element(e) } => {
                local.attributes(e);
                local.declarations(&mut e.styles);
            }
            Operation::RuleInsert { rule, .. } => local.declarations(&mut rule.declarations),
            _ => {}
        }
    }
    if local.omitted {
        plan.warnings.push("Design left out pictures it couldn’t save locally. Add them from your computer to keep them in the design.".into());
    }
    let summary = match (plan.layer_count, plan.page_count) {
        (1, 1) => "Imported 1 Paper layer.".to_owned(),
        (n, 1) => format!("Imported {n} Paper layers."),
        (1, pages) => format!("Imported 1 Paper layer across {pages} pages."),
        (n, pages) => format!("Imported {n} Paper layers across {pages} pages."),
    };
    let report = Report { summary, details: plan.warnings, ..Default::default() };
    Prepared { tx: Transaction::new("Import from Paper", plan.operations), roots: plan.roots, report, assets }
}

impl App {
    /// Pastes layers copied in Paper, once their pictures are here.
    pub fn paste_paper(&mut self, html: String, tx: &mut Tx) {
        let Some(editor) = self.editor() else { return };
        let sources = design_paper::from_clipboard(&html, &editor.doc.variables(), None).map(|import| import.pictures).unwrap_or_default();
        let parent = editor.paste_parent();
        let (target, count) = (Target::of(editor), sources.len());
        let (sender, receiver) = mpsc::sync_channel(1);
        let fetching = count > 0 && std::thread::Builder::new().name("design-paper-pictures".into()).spawn(move || {
            design_render::workers::background_thread();
            let _ = sender.send(fetch(&sources, design_render::images::download));
        }).is_ok();
        if !fetching {
            self.with_editor(|e, db| { e.paste_paper(db, &html, parent, &[]); });
            return;
        }
        self.paper_imports.push(Job { target, html, parent, receiver });
        self.with_editor(|e, _| e.status = Some(format!("Getting {count} picture{} from Paper…", if count == 1 { "" } else { "s" })));
        tx.wake_after(Duration::from_millis(80));
    }

    pub fn poll_paper_imports(&mut self, tx: &mut Tx) -> bool {
        let mut changed = false;
        for job in std::mem::take(&mut self.paper_imports) {
            let busy = matches!(&self.screen, Screen::Editor(e) if job.target.is(e) && !e.gesture.is_idle());
            let pictures = match if busy { Err(TryRecvError::Empty) } else { job.receiver.try_recv() } {
                Err(TryRecvError::Empty) => {
                    self.paper_imports.push(job);
                    tx.wake_after(Duration::from_millis(80));
                    continue;
                }
                Err(TryRecvError::Disconnected) => Vec::new(),
                Ok(pictures) => pictures,
            };
            changed = true;
            let editor = match &mut self.screen {
                Screen::Editor(e) if job.target.is(e) => Some(e.as_mut()),
                _ => self.background.iter_mut().find(|e| job.target.is(e)).map(Box::as_mut),
            };
            match (&self.db, editor) {
                (Ok(db), Some(e)) => { e.paste_paper(db, &job.html, job.parent, &pictures); }
                _ => self.with_editor(|e, _| e.status = Some("The design you pasted Paper layers into was closed. Reopen it and paste again.".into())),
            }
        }
        changed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = include_str!("../../../crates/design-paper/fixtures/sample.html");
    const PIXEL: &[u8] = b"\x89PNG\r\n\x1a\nrest";

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn a_file_saves_one_picture_for_shared_fills_images_and_shaders() {
        use design_model::html::Target;
        let src = "https://app.paper.design/file-assets/Test/Photo.png";
        let doc = design_model::Document::empty("test", "Before", 0.);
        let html = format!(r#"<div data-name="{src}" style="background-image:url('{src}')">
            <img src="{src}"><div data-shader="water" data-shader-params='{{"image":"{src}"}}'></div>{src}</div>"#);
        let tree = doc.import_html(&html, Target::Append { parent: None }).unwrap();
        let plan = design_paper::file::Plan {
            operations: tree.operations, roots: tree.roots, warnings: vec![],
            pictures: vec![src.into(), "https://app.paper.design/file-assets/Test/Missing.png".into()],
            page_count: 1, layer_count: tree.node_count,
        };
        let pictures = [Picture { src: src.into(), media: "image/png", bytes: PIXEL.to_vec() }];
        let prepared = prepare(plan, &pictures);
        assert_eq!(prepared.assets.len(), 1);
        assert_eq!(prepared.report.details.len(), 1);
        let after = doc.apply(&prepared.tx).unwrap().document;
        let html = after.portable_node_html(&prepared.roots[0]);
        assert_eq!(html.matches(prepared.assets[0].id()).count(), 3, "{html}");
        assert_eq!(html.matches(src).count(), 2, "text and layer names are unchanged");
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn background_shorthands_keep_local_pictures_and_color_bindings() {
        let src = "https://app.paper.design/file-assets/Test/Photo.png";
        let mut local = LocalPictures { saved: [(src, "/api/asset/local".into())].into(), omitted: false };
        let mut styles = design_model::Props::from([
            ("background".into(), format!("url('{src}') center / cover no-repeat #123456")),
        ]);
        local.declarations(&mut styles);
        assert_eq!(styles["background"], "url('/api/asset/local') center / cover no-repeat #123456");
        for color in ["var(--ink, #ffffff)", "color-mix(in oklab, var(--ink) 50%, transparent)"] {
            let mut styles = design_model::Props::from([("background".into(), color.into())]);
            local.declarations(&mut styles);
            assert_eq!(styles.values().next().unwrap(), color);
        }
        assert!(!local.omitted);
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn string_image_sources_are_omitted_and_reported_even_without_collected_pictures() {
        use design_model::html::Target;
        let doc = design_model::Document::empty("test", "Before", 0.);
        for image in ["image-set('https://example.com/photo.png' 1x)", "-webkit-image-set('asset:other' 2x)", "image('photo.png')"] {
            let html = format!(r#"<div style="background-image:{image},linear-gradient(red,blue)"></div>"#);
            let tree = doc.import_html(&html, Target::Append { parent: None }).unwrap();
            let prepared = prepare(design_paper::file::Plan {
                operations: tree.operations, roots: tree.roots, warnings: vec![],
                pictures: vec![], page_count: 1, layer_count: tree.node_count,
            }, &[]);
            assert!(prepared.report.details.iter().any(|d| d.contains("left out")), "{image}");
            let saved = doc.apply(&prepared.tx).unwrap().document;
            let element = saved.element(&prepared.roots[0]).unwrap();
            assert_eq!(element.styles["background-image"], "none, linear-gradient(red,blue)");
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn public_paper_pictures_are_local_to_the_import_in_a_fresh_project_library() {
        use design_db::{Applied, Db, repository::projects::Scope};
        use design_model::{assets, html::Target};

        let project = tempfile::tempdir().unwrap();
        let db = Db::in_memory().unwrap();
        db.open_project(project.path()).unwrap();
        let design = db.create_in_project("Paper", Some(project.path())).unwrap().id;
        let old = db.create_asset(None, "library.png", "image/png", b"unrelated").unwrap();
        let (_, before) = db.current_design(&design).unwrap();
        let src = "https://app.paper.design/file-assets/Test/Photo.png";
        let lost = "https://app.paper.design/file-assets/Test/Missing.png";
        let html = format!(r##"<style>:root{{--poster:url(asset:{old});--ink:#123456}}</style>
            <div style="background-image:url('{src}'),url('{lost}'),linear-gradient(red,blue);color:var(--ink)">
            <img src="{lost}" srcset="asset:{old} 2x"><img src="/api/asset/{old}">
            <img src="file:///tmp/private.png"><img src="data:image/png;base64,AAAA">
            <div style="background:url(var(--poster));mask-image:URL (asset:{old})"></div>
            <svg><image href="http://127.0.0.1/image"/><use xlink:href="#shape"/></svg>
            <div data-shader="water" data-shader-params='{{"image":"asset:{old}","speed":2}}'></div>
            </div>"##);
        let tree = before.import_html(&html, Target::Append { parent: None }).unwrap();
        let plan = design_paper::file::Plan {
            operations: tree.operations, roots: tree.roots, warnings: vec![],
            pictures: vec![src.into(), lost.into()], page_count: 1, layer_count: tree.node_count,
        };
        let pictures = [Picture { src: src.into(), media: "image/png", bytes: PIXEL.to_vec() }];
        let prepared = prepare(plan, &pictures);
        let local = prepared.assets[0].id();
        assert!(prepared.report.details.iter().any(|d| d.contains("left out")));
        let result = db.apply_public_import(&design, (0, &before), &prepared.tx, &prepared.assets, &mut |_, _| {}).unwrap();
        assert!(matches!(result, Applied::Applied { .. }));
        assert!(!db.sync_projects(Scope::Everything).unwrap());

        let other = Db::in_memory().unwrap();
        other.open_project(project.path()).unwrap();
        let saved = other.get(&design).unwrap().document;
        assert!(assets::outside(&saved).is_empty(), "{:?}", assets::outside(&saved));
        assert_eq!(assets::references(&saved).into_iter().collect::<Vec<_>>(), [local]);
        assert_eq!(other.asset_bytes(local).unwrap().unwrap().1, PIXEL);
        assert!(other.asset_bytes(&old).unwrap().is_none());
        let json = saved.to_json();
        for removed in [&old, lost, "file:///tmp/private.png", "127.0.0.1", "url(var(--poster))"] {
            assert!(!json.contains(removed), "{removed}");
        }
        for kept in ["linear-gradient(red,blue)", "var(--ink)", "#shape", "data:image/png;base64,AAAA", "speed"] {
            assert!(json.contains(kept), "{kept}");
        }
    }

    #[test]
    fn every_picture_is_asked_for_once_and_only_pictures_are_kept() {
        let sources: Vec<String> = (0..40).map(|i| format!("p{i}")).collect();
        let asked = AtomicUsize::new(0);
        let mut found = fetch(&sources, |src| {
            asked.fetch_add(1, Ordering::Relaxed);
            match src {
                "p0" => None,
                "p1" => Some(b"<html>Not found</html>".to_vec()),
                "p2" => Some(b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>".to_vec()),
                _ => Some(PIXEL.to_vec()),
            }
        });
        found.sort_by(|a, b| a.src.cmp(&b.src));
        assert_eq!((asked.into_inner(), found.len()), (40, 38));
        assert_eq!(found.iter().filter(|p| p.media == "image/svg+xml").map(|p| p.src.as_str()).collect::<Vec<_>>(), ["p2"]);
        assert!(fetch(&[], |_| None).is_empty());
    }

    #[test]
    fn layers_pasted_on_page_one_land_there_after_the_selection_moves() {
        let mut app = App::init_at(":memory:".into(), true);
        app.create();
        app.with_editor(|ed, db| {
            assert!(ed.paste_html(db, "<div><p>Elsewhere</p></div>"));
            let elsewhere = ed.selected.clone().expect("selected");
            let roots = ed.doc.roots.len();
            assert!(ed.paste_paper(db, SAMPLE, None, &[]));
            assert!(ed.doc.roots.len() > roots, "on the page, not in the selected layer");
            assert!(ed.doc.index().children(&elsewhere).len() == 1);
        });
    }

    #[test]
    fn layers_wait_for_their_pictures_and_land_with_them_in_one_undo_step() {
        let mut app = App::init_at(":memory:".into(), true);
        app.create();
        let mut rt = rune::Runtime::new(app, crate::view, (1100.0, 760.0), rune::Env::default());
        let before = rt.state.editor().expect("editor").doc.clone();
        let src = design_paper::from_clipboard(SAMPLE, &Default::default(), None).expect("layers").pictures.remove(0);
        let (sender, receiver) = mpsc::sync_channel(1);
        let target = Target::of(rt.state.editor().expect("editor"));
        rt.state.paper_imports.push(Job { target, html: SAMPLE.into(), parent: None, receiver });
        rt.update(|app, tx| assert!(!app.poll_paper_imports(tx) && app.paper_imports.len() == 1));
        assert_eq!(rt.state.editor().expect("editor").doc.nodes.len(), before.nodes.len());

        sender.send(vec![Picture { src: src.clone(), media: "image/png", bytes: PIXEL.to_vec() }]).expect("send");
        rt.update(|app, tx| assert!(app.poll_paper_imports(tx) && app.paper_imports.is_empty()));
        rt.state.with_editor(|ed, db| {
            let html = ed.doc.portable_node_html(ed.selected.as_deref().expect("pasted"));
            assert!(html.contains("/api/asset/") && !html.contains(&src), "{html}");
            assert_eq!(ed.assets.len(), 1);
            ed.undo(db);
            assert_eq!(ed.doc.nodes, before.nodes);
        });
    }
}
