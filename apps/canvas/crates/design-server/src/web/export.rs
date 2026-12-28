//! Files a page asks for. It can't read its own GPU back, so the desktop draws them.
use crate::export::{Format, Rendered, Request as Wanted};

use super::edit::busy;
use super::*;

const MAX_REQUEST: usize = 4096;
/// Requests being read or drawn.
const EXPORTS: usize = 4;
static EXPORTING: AtomicUsize = AtomicUsize::new(0);

#[derive(serde::Deserialize)]
struct Region {
    page: design_model::PageId,
    rect: [f32; 4],
}

/// Drawing takes the owner's GPU, so pages wait for each other.
pub(super) static DRAWING: Mutex<()> = Mutex::new(());

/// Thumbnails for the cloud take the same turn and are quick, so a file waits a little for its own.
fn turn() -> Option<MutexGuard<'static, ()>> {
    let end = Instant::now() + Duration::from_secs(10);
    loop {
        match DRAWING.try_lock() {
            Ok(turn) => return Some(turn),
            Err(std::sync::TryLockError::Poisoned(e)) => return Some(e.into_inner()),
            Err(std::sync::TryLockError::WouldBlock) if Instant::now() < end => std::thread::sleep(Duration::from_millis(20)),
            Err(std::sync::TryLockError::WouldBlock) => return None,
        }
    }
}

/// See [`State::images`].
pub(super) fn images_of(path: &std::path::Path) -> design_render::Images {
    let path = path.to_owned();
    let assets: design_render::AssetSource = Arc::new(move |id| Db::read_asset_at(&path, id).ok().flatten().map(|(_, bytes)| bytes));
    let agent = image::public_agent();
    design_render::Images::web_through(assets, move |src| image::download(&agent, src).map(|bytes| bytes.to_vec()))
}

impl State {
    pub(super) fn export(self: &Arc<Self>, browser: Arc<Browser>, id: &str, req: Request) {
        let id = id.to_owned();
        self.apart(Slot::take(&EXPORTING, EXPORTS), req, move |state, req| state.file(&browser, &id, req));
    }

    /// Draws the part of a page an Ask note marks, without the editor's own outlines.
    pub(super) fn region(self: &Arc<Self>, browser: Arc<Browser>, id: &str, req: Request) {
        let id = id.to_owned();
        self.apart(Slot::take(&EXPORTING, EXPORTS), req, move |state, req| state.crop(&browser, &id, req));
    }

    fn crop(&self, browser: &Browser, id: &str, req: &mut Request) -> Result<Reply, Reply> {
        let wanted: Region = serde_json::from_slice(&body(req, MAX_REQUEST)?).map_err(|_| error(400))?;
        if wanted.rect.iter().any(|v| !v.is_finite()) || wanted.rect[2] <= 0.0 || wanted.rect[3] <= 0.0 { return Err(error(400)); }
        let _drawing = turn().ok_or_else(busy)?;
        let db = Db::open_worker(&self.path).map_err(|_| error(503))?;
        let (_, doc) = db.live_document(id).map_err(|e| error(unread(&e)))?;
        let made = design_render::capture::capture_region(doc, &wanted.page, wanted.rect, &[], &self.images(), 2.0)
            .map_err(|e| refused(409, &e.to_string()))?;
        if browser.ended() { return Err(error(403)); }
        Ok(reply(200, made.format.mime(), made.bytes))
    }

    /// The pictures a design shows. A page chooses the addresses, so they load only from public
    /// ones and never reach the owner's own network or files.
    pub(super) fn images(&self) -> design_render::Images { images_of(&self.path) }

    fn file(&self, browser: &Browser, id: &str, req: &mut Request) -> Result<Reply, Reply> {
        let body = body(req, MAX_REQUEST)?;
        let wanted: Wanted = serde_json::from_slice(&body).map_err(|_| error(400))?;
        if !(0.1..=4.0).contains(&wanted.scale) { return Err(error(400)); }
        if wanted.svg.is_some() && wanted.format != Format::Svg { return Err(error(400)); }
        let _drawing = turn().ok_or_else(busy)?;
        let db = Db::open_worker(&self.path).map_err(|_| error(503))?;
        let (_, doc) = db.live_document(id).map_err(|e| error(unread(&e)))?;
        // A selection is a nonempty list of layers, never a page plus layers.
        if let Some(svg) = &wanted.svg && !svg.additional_roots.is_empty()
            && (wanted.root.as_deref().is_none_or(|id| doc.is_page_node(id)) || svg.additional_roots.iter().any(|id| doc.is_page_node(id)))
        {
            return Err(error(400));
        }
        let images = self.images();
        let (made, failed) = design_render::Images::failing(|| wanted.run(&db, &doc, &images));
        let made = match made {
            Ok(made) => made,
            Err(e) => {
                let mut err = refused(409, &e);
                if wanted.svg.is_some() && let Some(h) = crate::header("X-Design-Svg", "1") { err.add_header(h); }
                return Err(err);
            }
        };
        let (mime, bytes) = match made {
            Rendered::Bytes(bytes) => ("application/octet-stream", bytes),
            // Older editors download raw SVG and don't know about notes.
            Rendered::Svg(file) if wanted.svg.is_none() => ("application/octet-stream", file.svg.into_bytes()),
            Rendered::Svg(file) => ("application/json", serde_json::to_vec(&file).map_err(|_| error(500))?),
        };
        if browser.ended() { return Err(error(403)); }
        let mut file = reply(200, mime, bytes);
        if failed && let Some(h) = crate::header("X-Design-Images", "missing") { file.add_header(h); }
        Ok(file)
    }
}
