//! The web version's connection to the desktop: the token it was paired with, the requests it
//! makes, and the browser's own picture decoders.
#![cfg(target_arch = "wasm32")]

use std::sync::Arc;

use js_sys::{Promise, Uint8Array};
use rune::Pixels;
use serde::de::DeserializeOwned;
use wasm_bindgen::{JsCast, JsValue, prelude::Closure};
use wasm_bindgen_futures::JsFuture;
use web_sys::{AbortController, Response};

/// The desktop writes at least every four seconds.
const SILENCE_MS: i32 = 12_000;
/// Allow the relay's four-second cloud fallback before retrying a silent connection.
pub const CONNECT_MS: i32 = 6_000;
const MAX_SIDE: f64 = 2048.0;
/// The largest picture kept between visits.
const MAX_KEPT: f64 = 8.0 * 1024.0 * 1024.0;

/// Allo at every size and weight, with its roundness fixed where the interface has it. `index.html` loads the same file.
pub const INTERFACE_FONT: &str = "/font/allo-interface.ttf?v=1.205";

const GUEST: &str = "design-guest";

/// What this browser was given when it was paired.
#[derive(Clone)]
pub struct Access {
    pub token: Arc<str>,
    /// Names this browser among the pages that have a design open.
    pub guest: Arc<str>,
    tab: Arc<str>,
}

pub enum Trouble {
    /// The desktop removed this browser.
    Removed,
    /// What was asked for is deleted.
    Gone,
    /// Asking again won't help.
    Fatal(&'static str),
    Lost,
}

impl From<JsValue> for Trouble {
    fn from(_: JsValue) -> Self {
        Trouble::Lost
    }
}

pub fn window() -> web_sys::Window {
    web_sys::window().expect("Design runs in a page")
}

pub fn reload() {
    let _ = window().location().reload();
}

pub fn stored(key: &str) -> Option<String> {
    window().local_storage().ok()??.get_item(key).ok()?
}

pub fn keep(key: &str, value: &str) {
    if let Ok(Some(store)) = window().local_storage() { let _ = store.set_item(key, value); }
}

/// The page asks for a code before the app starts, so there is a token unless storage was cleared.
pub fn access() -> Option<Access> {
    let token = held("token").filter(|t| t.len() == 43 || t.split_once('.').is_some_and(|(device, key)| {
        device.len() == 64 && device.bytes().all(|b| b.is_ascii_hexdigit()) && key.len() == 43
    }))?;
    let guest = match stored(GUEST).filter(|key| key.len() == 32 && key.bytes().all(|b| b.is_ascii_hexdigit())) {
        Some(key) => key,
        None => {
            let mut key = [0u8; 16];
            window().crypto().ok()?.get_random_values_with_u8_array(&mut key).ok()?;
            let key: String = key.iter().map(|b| format!("{b:02x}")).collect();
            keep(GUEST, &key);
            key
        }
    };
    let tab = page("tab", &JsValue::UNDEFINED).and_then(|v| v.as_string()).unwrap_or_default();
    Some(Access { token: token.into(), guest: guest.into(), tab: tab.into() })
}

/// A text the page was opened with: its token, or the colours Carbon gave it.
pub fn held(name: &str) -> Option<String> {
    let boot = js_sys::Reflect::get(&window(), &"designPage".into()).ok()?;
    js_sys::Reflect::get(&boot, &name.into()).ok()?.as_string()
}

/// Tells the page what is selected, which it passes on to agents and to Carbon.
pub fn select(focus: &str) { page("select", &focus.into()); }

/// Tells the page what Carbon's top bar shows for the editor, as JSON.
pub fn bar(state: &str) { page("bar", &state.into()); }

/// Tells the page where the board lies between the panels, in CSS px: left, top, width, height.
pub fn board(rect: [f32; 4]) {
    page("board", &rect.into_iter().map(JsValue::from).collect::<js_sys::Array>());
}

/// Asks Carbon to lay its Ask overlay over the board, or to take it away.
pub fn ask(on: bool) { page("ask", &on.into()); }

/// Tells the overlay which layers the page draws, as JSON.
pub fn layers(drawn: &str) { page("layers", &drawn.into()); }

/// Tells the overlay where the page lies on the board: left and top in CSS px, then the zoom.
pub fn camera(at: [f32; 3]) {
    page("camera", &at.into_iter().map(JsValue::from).collect::<js_sys::Array>());
}

/// Tells the page what this person shows the others on a shared canvas, as JSON.
pub fn here(shown: &str) { page("here", &shown.into()); }

/// Tells the page which boxes to outline for the others, as JSON.
pub fn outlines(boxes: &str) { page("outlines", &boxes.into()); }

/// Tells the page where the board's camera is for what it draws over it.
pub fn placed(at: [f32; 3]) {
    page("placed", &at.into_iter().map(JsValue::from).collect::<js_sys::Array>());
}

/// Tells the page that this person moved away from whoever they followed.
pub fn follow(on: bool) { page("follow", &on.into()); }

/// Goes back to the page's code screen.
pub fn unpair() {
    if page("unpair", &JsValue::UNDEFINED).is_none() { let _ = window().location().replace("/"); }
}

/// Calls one of the page's own functions (`boot.js`).
fn page(name: &str, argument: &JsValue) -> Option<JsValue> {
    let boot = js_sys::Reflect::get(&window(), &"designPage".into()).ok()?;
    let call: js_sys::Function = js_sys::Reflect::get(&boot, &name.into()).ok()?.dyn_into().ok()?;
    call.call1(&boot, argument).ok()
}

/// The list this browser was last shown, which the page read before the app started.
pub fn kept_library() -> Option<Vec<u8>> {
    let boot = js_sys::Reflect::get(&window(), &"designPage".into()).ok()?;
    js_sys::Reflect::get(&boot, &"library".into()).ok()?.dyn_into::<Uint8Array>().ok().map(|b| b.to_vec())
}

/// What the browser kept under `key` on an earlier visit. All of it goes when the pairing ends.
pub async fn kept(key: &str) -> Option<Vec<u8>> {
    let read = page("read", &key.into())?.dyn_into::<Promise>().ok()?;
    JsFuture::from(read).await.ok()?.dyn_into::<Uint8Array>().ok().map(|b| b.to_vec())
}

pub fn keep_bytes(key: &str, bytes: &[u8]) {
    let Ok(boot) = js_sys::Reflect::get(&window(), &"designPage".into()) else { return };
    let Ok(write) = js_sys::Reflect::get(&boot, &"write".into()).and_then(|f| f.dyn_into::<js_sys::Function>()) else { return };
    let _ = write.call2(&boot, &key.into(), &Uint8Array::from(bytes));
}

/// Lets go of what is kept for designs other than these.
pub fn prune<'a>(designs: impl Iterator<Item = &'a str>) {
    let list = js_sys::Array::new();
    for id in designs { list.push(&id.into()); }
    page("prune", &list);
}

/// The answer to `url` when the page asked for it while the app was starting, and what stops it.
fn early(url: &str) -> Option<(Promise, AbortController)> {
    let asked = page("early", &url.into()).filter(|a| a.is_object())?;
    let part = |name: &str| js_sys::Reflect::get(&asked, &name.into()).ok();
    Some((part("response")?.dyn_into().ok()?, part("stop")?.dyn_into().ok()?))
}

/// Ends this browser's pairing and goes back to the code screen. False when nothing could confirm
/// that it ended, which leaves all as it was unless `only_here` gives up on that.
pub async fn log_out(only_here: bool) -> bool {
    let Some(Ok(done)) = page("logOut", &only_here.into()).map(|p| p.dyn_into::<Promise>()) else { return false };
    JsFuture::from(done).await.is_ok_and(|done| done.is_truthy())
}

/// Drops all that was kept and keeps nothing more, once this browser may not go on.
pub fn end_keeping() { page("end", &JsValue::UNDEFINED); }

/// Uncovers the app, which has something to show.
pub fn ready() { page("ready", &JsValue::UNDEFINED); }

/// Covers the app with why it can't go on.
pub fn fail(reason: &str) { page("fail", &reason.into()); }

/// The next retry, brought forward when the page or network returns.
pub async fn retry(ms: i32) {
    let delay = page("retry", &ms.into()).and_then(|v| v.dyn_into::<Promise>().ok()).unwrap_or_else(|| pause(ms));
    let _ = JsFuture::from(delay).await;
}

pub fn retry_now() { page("retryNow", &JsValue::UNDEFINED); }

pub fn pause(ms: i32) -> Promise {
    Promise::new(&mut |done, _| { let _ = window().set_timeout_with_callback_and_timeout_and_arguments_0(&done, ms); })
}

pub async fn fetch(url: &str, headers: &[(&str, &str)], signal: Option<&web_sys::AbortSignal>) -> Result<Response, JsValue> {
    let init = web_sys::RequestInit::new();
    let list = web_sys::Headers::new()?;
    for (name, value) in headers { list.set(name, value)?; }
    if list.has("Authorization")? { list.set("X-Design-Sync", "1")?; }
    init.set_headers(&list);
    init.set_redirect(web_sys::RequestRedirect::Error);
    if !headers.is_empty() { init.set_cache(web_sys::RequestCache::NoStore); }
    init.set_signal(signal);
    JsFuture::from(window().fetch_with_str_and_init(url, &init)).await?.dyn_into()
}

pub async fn timed<T>(work: impl Future<Output = Result<T, JsValue>>, stop: &AbortController) -> Result<T, JsValue> {
    within(SILENCE_MS, work, stop).await
}

/// Aborts `work` through `stop` when it takes longer than `limit` milliseconds.
async fn within<T>(limit: i32, work: impl Future<Output = Result<T, JsValue>>, stop: &AbortController) -> Result<T, JsValue> {
    let stop = stop.clone();
    let abort = Closure::once(move || stop.abort());
    let timer = window().set_timeout_with_callback_and_timeout_and_arguments_0(abort.as_ref().unchecked_ref(), limit)?;
    let result = work.await;
    window().clear_timeout_with_handle(timer);
    result
}

fn bearer(access: &Access) -> String { format!("Bearer {}", access.token) }

#[derive(Default)]
pub struct StreamInfo {
    pub cloud: bool,
    pub conflict: bool,
    pub edits: Vec<String>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot<T> {
    #[serde(default)]
    pub cloud_edits: Vec<String>,
    #[serde(default)]
    cloud_conflict: bool,
    #[serde(flatten)]
    pub state: T,
}

/// Hands over each batch of messages as it arrives. An empty one says the desktop is still there.
/// Stops when `show` returns false.
async fn read<T: DeserializeOwned>(response: Response, show: &mut impl FnMut(Vec<T>, StreamInfo) -> bool, stop: &AbortController) -> Result<(), Trouble> {
    match response.status() {
        200 => {}
        403 => return Err(Trouble::Removed),
        404 | 410 => return Err(Trouble::Gone),
        _ => return Err(Trouble::Lost),
    }
    let cloud = response.headers().get("X-Design-Sync")?.as_deref() == Some("cloud");
    let mut conflict = response.headers().get("X-Design-Conflict")?.as_deref() == Some("1");
    let reader: web_sys::ReadableStreamDefaultReader = response.body().ok_or(Trouble::Lost)?.get_reader().unchecked_into();
    let mut text: Vec<u8> = Vec::new();
    let mut searched = 0;
    loop {
        let next = timed(JsFuture::from(reader.read()), stop).await?;
        if js_sys::Reflect::get(&next, &"done".into())?.is_truthy() { return Ok(()); }
        text.extend(js_sys::Reflect::get(&next, &"value".into())?.unchecked_into::<Uint8Array>().to_vec());
        // Everything that has arrived is shown in one frame.
        let mut updates = Vec::new();
        let mut edits = Vec::new();
        while let Some(end) = text[searched..].windows(2).position(|w| w == b"\n\n").map(|i| searched + i) {
            if let Some(data) = text[..end].strip_prefix(b"data: ") {
                let invalid = |_| Trouble::Fatal("Design on your computer is a different version. Reload this page.");
                if cloud {
                    let snapshot = serde_json::from_slice::<Snapshot<T>>(data).map_err(invalid)?;
                    conflict |= snapshot.cloud_conflict;
                    edits = snapshot.cloud_edits;
                    updates.push(snapshot.state);
                } else {
                    updates.push(serde_json::from_slice::<T>(data).map_err(invalid)?);
                }
            }
            text.drain(..end + 2);
            searched = 0;
        }
        searched = text.len().saturating_sub(1);
        if !show(updates, StreamInfo { cloud, conflict, edits }) { return Ok(()); }
    }
}

/// Sends `body` to the desktop. Returns the response with all of its bytes, or an error when that
/// takes longer than `limit` milliseconds.
pub async fn post(access: &Access, url: &str, body: &[u8], limit: i32) -> Result<(Response, Vec<u8>), JsValue> {
    let stop = AbortController::new()?;
    let init = web_sys::RequestInit::new();
    let list = web_sys::Headers::new()?;
    list.set("Authorization", &bearer(access))?;
    list.set("X-Design-Sync", "1")?;
    list.set("X-Design-Guest", &access.guest)?;
    init.set_method("POST");
    init.set_headers(&list);
    init.set_redirect(web_sys::RequestRedirect::Error);
    init.set_cache(web_sys::RequestCache::NoStore);
    init.set_signal(Some(&stop.signal()));
    init.set_body(&Uint8Array::from(body));
    within(limit, async {
        let response: Response = JsFuture::from(window().fetch_with_str_and_init(url, &init)).await?.dyn_into()?;
        let bytes = bytes(&response).await?;
        Ok((response, bytes))
    }, &stop).await
}

/// Follows `url` until its stream ends, and says why it did.
pub async fn listen<T: DeserializeOwned>(access: &Access, url: &str, show: impl FnMut(Vec<T>, StreamInfo) -> bool) -> Trouble {
    stream(&[("Authorization", &bearer(access)), ("X-Design-Guest", &access.guest), ("X-Design-Stream", &access.tab)], url, show).await
}

/// Home only needs the first state and must never replace a tab's live subscription.
pub async fn preview<T: DeserializeOwned>(access: &Access, url: &str, show: impl FnMut(Vec<T>, StreamInfo) -> bool) {
    stream(&[("Authorization", &bearer(access)), ("X-Design-Guest", &access.guest), ("X-Design-Stream", "once")], url, show).await;
}

pub async fn listen_public<T: DeserializeOwned>(url: &str, mut show: impl FnMut(Vec<T>) -> bool) -> Trouble {
    stream(&[], url, |updates, _| show(updates)).await
}

async fn stream<T: DeserializeOwned>(headers: &[(&str, &str)], url: &str, mut show: impl FnMut(Vec<T>, StreamInfo) -> bool) -> Trouble {
    let (asked, stop) = match early(url) {
        Some((response, stop)) => (Some(response), stop),
        None => match AbortController::new() {
            Ok(stop) => (None, stop),
            Err(_) => return Trouble::Lost,
        },
    };
    let response = match asked {
        Some(response) => within(CONNECT_MS, async { JsFuture::from(response).await?.dyn_into() }, &stop).await,
        None => within(CONNECT_MS, fetch(url, headers, Some(&stop.signal())), &stop).await,
    };
    let trouble = match response {
        Ok(response) => read(response, &mut show, &stop).await.err().unwrap_or(Trouble::Lost),
        Err(_) => Trouble::Lost,
    };
    stop.abort();
    trouble
}

/// How long an answer may take, with all of its bytes.
const GET_MS: i32 = 90_000;
/// A thumbnail is small, and others wait for its place.
const THUMBNAIL_MS: i32 = 20_000;

/// What the desktop answers to `url`, for the comment picture `name` when there is one.
pub async fn get(access: &Access, url: &str, name: Option<&str>) -> Result<(u16, Vec<u8>), JsValue> {
    let stop = AbortController::new()?;
    within(GET_MS, async {
        let response = fetch(url, &[("Authorization", bearer(access).as_str()), ("X-Design-Image", name.unwrap_or_default())], Some(&stop.signal())).await?;
        Ok((response.status(), bytes(&response).await?))
    }, &stop).await
}

/// The thumbnail of a design, and the revision it shows when that is known. The cloud checks
/// its copy with an available desktop because the pictures may have changed since `revision`.
pub async fn thumbnail(access: &Access, design: &str, revision: i64) -> Result<(u16, Option<i64>, Vec<u8>), JsValue> {
    let url = format!("/design/{design}/thumbnail");
    // Reuse the startup grid's validation, including one still in flight at handover.
    let (asked, stop) = match early(&format!("{url}?revision={revision}")) {
        Some((response, stop)) => (Some(response), stop),
        None => (None, AbortController::new()?),
    };
    within(THUMBNAIL_MS, async {
        let headers = [("Authorization", bearer(access)), ("X-Design-Revision", revision.to_string())];
        let headers = headers.each_ref().map(|(name, value)| (*name, value.as_str()));
        let response = match asked {
            Some(response) => JsFuture::from(response).await?.dyn_into()?,
            None => fetch(&url, &headers, Some(&stop.signal())).await?,
        };
        let shows = response.headers().get("X-Design-Revision")?.and_then(|r| r.parse().ok());
        Ok((response.status(), shows, bytes(&response).await?))
    }, &stop).await
}

/// One of the app's own files, which never changes within a version.
pub async fn file(path: &str) -> Result<Vec<u8>, JsValue> {
    let stop = AbortController::new()?;
    within(GET_MS, async {
        let response = fetch(&format!("{path}?v={}", env!("CARGO_PKG_VERSION")), &[], Some(&stop.signal())).await?;
        if !response.ok() { return Err(JsValue::NULL); }
        bytes(&response).await
    }, &stop).await
}

/// What each function of a shader's program opens with, which Chromium needs. WebKit knows no such
/// attribute and refuses the whole program for it, and it lets shaders do what this asks for anyway.
const DERIVATIVES: &str = "@diagnostic(off, derivative_uniformity)";

/// Whether the page runs in WebKit, which says so in every app and on every system.
fn webkit() -> bool {
    js_sys::Reflect::get(&window().navigator(), &"vendor".into()).ok().and_then(|v| v.as_string()).is_some_and(|v| v.starts_with("Apple"))
}

/// The program of the shader called `name`, as this browser takes it.
pub async fn shader(name: &str) -> Result<String, JsValue> {
    let stop = AbortController::new()?;
    let source: String = timed(async {
        let response = fetch(&format!("/shader/{name}?v={}", env!("CARGO_PKG_VERSION")), &[], Some(&stop.signal())).await?;
        if !response.ok() { return Err(JsValue::NULL); }
        JsFuture::from(response.text()?).await?.as_string().ok_or(JsValue::NULL)
    }, &stop).await?;
    Ok(if webkit() { source.replace(DERIVATIVES, "") } else { source })
}

/// Fetches and decodes a picture. The browser's own decoders do the work, on an image and a
/// canvas that are never part of the page.
/// The browser keeps a local copy of library pictures under `asset`.
pub async fn picture(access: &Access, src: &str, asset: Option<&str>) -> Result<Option<(Pixels, (f32, f32))>, JsValue> {
    load_picture("/image", src, Some(access), asset).await
}

pub async fn kept_picture(asset: &str) -> Option<(Pixels, (f32, f32))> {
    let held = kept(&format!("asset/{asset}")).await?;
    let end = held.iter().position(|b| *b == b'\n')?;
    decode(&held[end + 1..], std::str::from_utf8(&held[..end]).ok()?).await.ok()
}

pub async fn picture_public(url: &str, src: &str) -> Result<Option<(Pixels, (f32, f32))>, JsValue> {
    load_picture(url, src, None, None).await
}

async fn load_picture(url: &str, src: &str, access: Option<&Access>, asset: Option<&str>) -> Result<Option<(Pixels, (f32, f32))>, JsValue> {
    let image = web_sys::HtmlImageElement::new()?;
    let blob = if src.starts_with("data:") {
        image.set_src(src);
        None
    } else {
        let bearer = access.map(bearer);
        let name = String::from(js_sys::encode_uri_component(src));
        let mut headers = vec![("X-Design-Image", name.as_str())];
        if let Some(auth) = &bearer { headers.push(("Authorization", auth.as_str())); }
        let mut delay = 250;
        let response = loop {
            let response = fetch(url, &headers, None).await?;
            if response.status() != 503 { break response; }
            let jitter = (js_sys::Math::random() * f64::from(delay) * 0.25) as i32;
            let _ = JsFuture::from(pause(delay + jitter)).await?;
            delay = (delay * 2).min(8_000);
        };
        if response.status() == 404 && response.headers().has("X-Design-Stale")? { return Ok(None); }
        if !response.ok() { return Err(JsValue::NULL); }
        let blob = JsFuture::from(response.blob()?).await?.unchecked_into::<web_sys::Blob>();
        let vector = blob.type_() == "image/svg+xml";
        if let Some(asset) = asset.filter(|_| blob.size() <= MAX_KEPT) {
            let mut held = format!("{}\n", blob.type_()).into_bytes();
            held.extend(Uint8Array::new(&JsFuture::from(blob.array_buffer()).await?).to_vec());
            keep_bytes(&format!("asset/{asset}"), &held);
        }
        let url = web_sys::Url::create_object_url_with_blob(&blob)?;
        image.set_src(&url);
        Some((url, vector))
    };
    drawn(&image, blob, src.starts_with("data:image/svg")).await.map(Some)
}

/// What a response holds.
pub async fn bytes(response: &Response) -> Result<Vec<u8>, JsValue> {
    Ok(Uint8Array::new(&JsFuture::from(response.array_buffer()?).await?).to_vec())
}

/// Rune's web clipboard carries only text, HTML and PNG. Offer the SVG as an
/// image and as source in one write when the browser supports that combination.
pub async fn copy_svg(svg: &str) -> Result<(), JsValue> {
    let clipboard = window().navigator().clipboard();
    if clipboard.is_undefined() || !js_sys::Reflect::has(&clipboard, &"write".into())? {
        return Err(JsValue::UNDEFINED);
    }
    let forms = js_sys::Object::new();
    let data = js_sys::Array::of1(&Uint8Array::from(svg.as_bytes()));
    for mime in ["image/svg+xml", "text/plain"] {
        let options = web_sys::BlobPropertyBag::new();
        options.set_type(mime);
        let blob = web_sys::Blob::new_with_u8_array_sequence_and_options(&data, &options)?;
        js_sys::Reflect::set(&forms, &mime.into(), &blob)?;
    }
    let item = web_sys::ClipboardItem::new_with_record_from_str_to_blob_promise(&forms)?;
    JsFuture::from(clipboard.write(&js_sys::Array::of1(&item))).await?;
    Ok(())
}

/// Hands a file to the browser's downloads.
pub fn download(name: &str, bytes: &[u8]) -> Result<(), JsValue> {
    let boot = js_sys::Reflect::get(&window(), &"designPage".into())?;
    let save: js_sys::Function = js_sys::Reflect::get(&boot, &"download".into())?.dyn_into()?;
    save.call2(&boot, &name.into(), &Uint8Array::from(bytes)).map(|_| ())
}

/// Time out only when a recovery download stops making progress. Keep each Uint8Array
/// in the browser so attachments never pass through WebAssembly memory.
pub async fn download_from(access: &Access, url: &str, name: &str) -> Result<u16, JsValue> {
    let stop = AbortController::new()?;
    let response = within(GET_MS, fetch(url, &[("Authorization", &bearer(access))], Some(&stop.signal())), &stop).await?;
    if response.status() != 200 { return Ok(response.status()); }
    let reader: web_sys::ReadableStreamDefaultReader = response.body().ok_or(JsValue::NULL)?.get_reader().unchecked_into();
    let parts = js_sys::Array::new();
    loop {
        let next = within(GET_MS, JsFuture::from(reader.read()), &stop).await?;
        if js_sys::Reflect::get(&next, &"done".into())?.is_truthy() { break; }
        parts.push(&js_sys::Reflect::get(&next, &"value".into())?);
    }
    let blob = web_sys::Blob::new_with_u8_array_sequence(&parts)?;
    download_blob(name, &blob)?;
    Ok(200)
}

fn download_blob(name: &str, blob: &web_sys::Blob) -> Result<(), JsValue> {
    let url = web_sys::Url::create_object_url_with_blob(blob)?;
    let link: web_sys::HtmlAnchorElement = window().document().ok_or(JsValue::NULL)?.create_element("a")?.dyn_into()?;
    link.set_href(&url);
    link.set_download(name);
    link.click();
    // The browser reads the file after this returns.
    let done = Closure::once_into_js(move || { let _ = web_sys::Url::revoke_object_url(&url); });
    window().set_timeout_with_callback_and_timeout_and_arguments_0(done.unchecked_ref(), 60_000)?;
    Ok(())
}

/// Decodes a picture the page already has.
pub async fn decode(bytes: &[u8], media_type: &str) -> Result<(Pixels, (f32, f32)), JsValue> {
    let image = web_sys::HtmlImageElement::new()?;
    let options = web_sys::BlobPropertyBag::new();
    options.set_type(media_type);
    let blob = web_sys::Blob::new_with_u8_array_sequence_and_options(&js_sys::Array::of1(&Uint8Array::from(bytes)), &options)?;
    let url = web_sys::Url::create_object_url_with_blob(&blob)?;
    image.set_src(&url);
    let vector = media_type == "image/svg+xml";
    drawn(&image, Some((url, vector)), vector).await
}

async fn drawn(image: &web_sys::HtmlImageElement, blob: Option<(String, bool)>, inline_vector: bool) -> Result<(Pixels, (f32, f32)), JsValue> {
    let decoded = JsFuture::from(image.decode()).await;
    let vector = blob.as_ref().map_or(inline_vector, |(_, vector)| *vector);
    let out = decoded.and_then(|_| pixels(image, vector));
    if let Some((url, _)) = blob { let _ = web_sys::Url::revoke_object_url(&url); }
    out
}

fn pixels(image: &web_sys::HtmlImageElement, vector: bool) -> Result<(Pixels, (f32, f32)), JsValue> {
    let (w, h) = (f64::from(image.natural_width()), f64::from(image.natural_height()));
    if w < 1.0 || h < 1.0 { return Err(JsValue::NULL); }
    // A drawing keeps its edges when zoomed in, as on the desktop.
    let scale = (MAX_SIDE / w.max(h)).min(if vector { 4.0 } else { 1.0 });
    let (pw, ph) = ((w * scale).round().max(1.0), (h * scale).round().max(1.0));
    let canvas = web_sys::OffscreenCanvas::new(pw as u32, ph as u32)?;
    let context: web_sys::OffscreenCanvasRenderingContext2d = canvas.get_context("2d")?.ok_or(JsValue::NULL)?.dyn_into()?;
    context.draw_image_with_html_image_element_and_dw_and_dh(image, 0.0, 0.0, pw, ph)?;
    let rgba = context.get_image_data(0.0, 0.0, pw, ph)?.data().0;
    Ok((Pixels::from_rgba(pw as u32, ph as u32, rgba), (w as f32, h as f32)))
}
