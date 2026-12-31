//! Hides a page nobody has seen for a while, so Chromium stops drawing it.
//!
//! A warm tab goes on drawing at full speed otherwise, and any tab at about 12
//! frames a second while Carbon's window is covered. A hidden page keeps its
//! sockets, sound and timers but draws white until Chromium paints it again, so
//! a still of its last frame covers it on the way back. Mac only.

use super::*;
use base64::Engine as _;
use objc2::rc::Retained;
use objc2::{define_class, MainThreadOnly};
use objc2_app_kit::{NSBitmapImageRep, NSColor, NSWindow, NSWindowOcclusionState, NSWindowOrderingMode};
use objc2_foundation::{NSData, NSString};
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;

const REST_AFTER: Duration = Duration::from_secs(30);
const TICK: Duration = Duration::from_secs(10);
/// How long a page is given to answer one question.
const ANSWER: Duration = Duration::from_secs(2);
/// The longest a still stays up over a page that will not paint.
const PAINT: Duration = Duration::from_secs(1);
/// What the stills may take together: a page of text is under 1 MB, a page
/// full of photographs about 5.
const STILLS: usize = 24 << 20;

/// Whether anything plays or floats, silent video included: Chromium pauses
/// that in a hidden page. Where it cannot look, it goes by what shows. A frame
/// of another site that is let play or fill the screen, as an embedded player
/// is and most adverts are not, counts as playing. So does a sizeable custom
/// element that is empty from outside, which is what a closed shadow root
/// looks like.
const PLAYING_JS: &str = "(() => { \
  const media = (root) => { \
    const found = [...root.querySelectorAll('video,audio')].some((m) => !m.paused && !m.ended); \
    if (found) return true; \
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot ? media(el.shadowRoot) : closed(el)) return true; \
    return [...root.querySelectorAll('iframe')].some(frame); \
  }; \
  const closed = (el) => el.localName.includes('-') && !el.childNodes.length && el.offsetWidth >= 100 \
    && (el.offsetHeight >= 100 || getComputedStyle(el).display === 'inline'); \
  const frame = (el) => { \
    let d = null; try { d = el.contentDocument; } catch {} \
    if (d) return page(d); \
    return el.allowFullscreen || /autoplay|fullscreen|picture-in-picture/.test(el.allow); \
  }; \
  const page = (d) => !!(d.pictureInPictureElement || d.defaultView?.documentPictureInPicture?.window) || media(d); \
  return page(document); })()";
const TWO_FRAMES_JS: &str = "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))";

struct Rest {
    /// `None` once `STILLS` was needed for newer ones: the page's own colour
    /// stands in for it.
    still: Option<Still>,
    since: Instant,
}

struct Still {
    /// The page's last frame, at the resolution of the screen it was on.
    png: Vec<u8>,
    /// How wide the view was then, in points.
    width: f64,
}

/// What is remembered of a tab while it has a browser.
struct Page {
    /// Last on screen, acted on by an agent, or worked on during its turn.
    /// Not `Tab::seen`, which the discard sweep keeps fresh for the tab in the
    /// pane whether or not the window can be seen.
    used: Instant,
    /// It has made a sound since it loaded. Chromium says when one starts and
    /// not when it stops, so this holds until the next page.
    heard: bool,
    /// It uses the camera, the microphone or a shared screen.
    in_call: bool,
    /// The session's agent has used it in the turn that runs now.
    worked: bool,
    /// Questions in a row it left unanswered, and when it may be asked again.
    misses: u32,
    ask_after: Option<Instant>,
    rest: Option<Rest>,
}

impl Default for Page {
    fn default() -> Page {
        Page { used: Instant::now(), heard: false, in_call: false, worked: false, misses: 0, ask_after: None, rest: None }
    }
}

static PAGES: Mutex<BTreeMap<i32, Page>> = Mutex::new(BTreeMap::new());
/// Sessions with a turn running, as this Mac's server tells the app.
static TURNS: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
/// One round of stills at a time.
static LAYING: AtomicBool = AtomicBool::new(false);

fn with<T>(id: i32, f: impl FnOnce(&mut Page) -> T) -> T {
    f(PAGES.lock().unwrap().entry(id).or_default())
}

/// What decides whether a page may be hidden.
#[derive(Clone, Copy, Default)]
struct Facts {
    /// Its view is not hidden, so Chromium draws it.
    drawn: bool,
    /// The tab in the pane, with Carbon's window visible.
    on_screen: bool,
    unseen: Duration,
    /// An agent's command runs in its session, or the turn it was used in does.
    driven: bool,
    recorded: bool,
    annotating: bool,
    downloading: bool,
    inspected: bool,
    /// A saved password or an extension's page is in it: no picture is taken.
    private: bool,
    in_call: bool,
    heard: bool,
    /// It left the last question unanswered, and it is too soon for another.
    backing_off: bool,
}

fn may_rest(f: &Facts) -> bool {
    let needed = f.driven || f.recorded || f.annotating || f.downloading || f.inspected || f.private || f.in_call || f.heard || f.backing_off;
    f.drawn && !f.on_screen && f.unseen >= REST_AFTER && !needed
}

/// How long to leave a page alone that did not answer, `misses` times running:
/// 20s, then double, up to 5 minutes. Each question waits in the page until it
/// can answer, so a dialog left open must not gather hundreds.
fn wait_after(misses: u32) -> Duration {
    (TICK * 2u32.pow(misses.min(5))).min(Duration::from_secs(300))
}

/// The stills to let go of, oldest first, for the rest to fit in `budget`.
/// The newest always stays.
fn over_budget(mut stills: Vec<(Instant, i32, usize)>, budget: usize) -> Vec<i32> {
    stills.sort_by_key(|&(since, ..)| std::cmp::Reverse(since));
    let mut total = 0;
    stills.into_iter().enumerate()
        .filter_map(|(i, (_, id, bytes))| {
            total += bytes;
            (i > 0 && total > budget).then_some(id)
        })
        .collect()
}

/// Call once Chromium is up. Main thread.
pub(super) fn init() {
    use objc2_app_kit::NSWindowDidChangeOcclusionStateNotification;
    use objc2_foundation::{NSNotification, NSNotificationCenter, NSOperationQueue};
    let block = block2::RcBlock::new(|_: std::ptr::NonNull<NSNotification>| {
        if window_visible() {
            came_back();
        }
    });
    // SAFETY: AppKit's own name, on the main queue. The centre keeps the
    // block, so the token can go.
    let _ = unsafe {
        NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(NSWindowDidChangeOcclusionStateNotification),
            None,
            Some(&NSOperationQueue::mainQueue()),
            &block,
        )
    };
    std::thread::Builder::new()
        .name("cef-rest".into())
        .spawn(|| loop {
            std::thread::sleep(TICK);
            let _ = on_main(tick);
        })
        .expect("cef rest thread");
}

/// Whether any of Carbon's window can be seen: not covered, minimised, hidden
/// or on another Space. Yes where there is no telling. Main thread.
pub(super) fn window_visible() -> bool {
    main_window().is_none_or(|w| w.occlusionState().contains(NSWindowOcclusionState::Visible))
}

/// Main thread. It lives as long as the app.
fn main_window() -> Option<&'static NSWindow> {
    let window = APP.get()?.get_webview_window("main")?.ns_window().ok()?;
    unsafe { window.cast::<NSWindow>().as_ref() }
}

pub(super) fn resting(id: i32) -> bool {
    PAGES.lock().unwrap().get(&id).is_some_and(|p| p.rest.is_some())
}

pub(super) fn used(id: i32) {
    with(id, |p| p.used = Instant::now());
}

pub(super) fn heard(id: i32) {
    with(id, |p| p.heard = true);
}

pub(super) fn in_call(id: i32, on: bool) {
    with(id, |p| p.in_call = on);
}

pub(super) fn new_page(id: i32) {
    with(id, |p| (p.heard, p.misses, p.ask_after) = (false, 0, None));
}

/// The session's agent used the tab. Outside a turn, as from a terminal, it
/// counts as seen and no more.
pub(super) fn worked_on(session: &str, id: i32) {
    let turn = TURNS.lock().unwrap().contains(session);
    with(id, |p| (p.worked, p.used) = (turn, Instant::now()));
}

/// The tab's browser went.
pub(super) fn forget(id: i32) {
    PAGES.lock().unwrap().remove(&id);
}

/// What this Mac's server says of its sessions, for whose turn runs.
pub(super) fn server_said(event: &str, payload: &Value) {
    let running: BTreeSet<String> = match event {
        "session_status" => {
            let Some(session) = payload["sessionId"].as_str() else { return };
            let mut turns = TURNS.lock().unwrap().clone();
            if payload["status"] == "in_progress" { turns.insert(session.into()) } else { turns.remove(session) };
            turns
        }
        // Every connect opens with one, so a turn that ended while the app was
        // not connected does not hold its pages for good.
        "live_state" => payload["running"].as_array().into_iter().flatten().filter_map(|s| Some(s.as_str()?.to_owned())).collect(),
        _ => return,
    };
    let was = std::mem::replace(&mut *TURNS.lock().unwrap(), running.clone());
    let ended: Vec<&String> = was.difference(&running).collect();
    if ended.is_empty() {
        return;
    }
    let ids: Vec<i32> = TABS.lock().unwrap().iter().filter(|t| ended.contains(&&t.session)).map(|t| t.id).collect();
    for id in ids {
        turn_ended(id);
    }
}

/// The 30 seconds run from here for a tab the turn used.
fn turn_ended(id: i32) {
    with(id, |p| {
        if std::mem::take(&mut p.worked) {
            p.used = Instant::now();
        }
    });
}

fn in_turn(id: i32, session: &str) -> bool {
    with(id, |p| p.worked) && TURNS.lock().unwrap().contains(session)
}

/// Main thread.
fn ready(id: i32) -> bool {
    let on_screen = shown_tab() == Some(id) && window_visible();
    let found = TABS.lock().unwrap().iter().find(|t| t.id == id && t.view != 0 && !t.closing && !t.discarded)
        .and_then(|t| Some((t.session.clone(), t.view, t.browser.clone()?)));
    let Some((session, view, browser)) = found else { return false };
    let view: &NSView = unsafe { &*(view as *const NSView) };
    let driven = automation::driving(&session) || in_turn(id, &session);
    let (unseen, in_call, heard, ask_after) = with(id, |p| (p.used.elapsed(), p.in_call, p.heard, p.ask_after));
    may_rest(&Facts {
        drawn: !view.isHidden(),
        on_screen,
        unseen,
        driven,
        recorded: automation::parked(id).is_some() || automation::covered(id),
        annotating: annotate::active(id),
        downloading: downloads::active(id),
        inspected: browser.host().is_some_and(|h| h.has_dev_tools() != 0),
        private: open_since(id).is_none(),
        in_call,
        heard,
        backing_off: ask_after.is_some_and(|at| at > Instant::now()),
    })
}

/// The window can be seen: the page in it wakes, and has the keyboard again if
/// it is still owed it, which an agent waking it first does not settle.
fn came_back() {
    if shown_tab().is_some_and(resting) || OWED.get().is_some() {
        apply_layout();
    }
}

fn tick() {
    if let Some(id) = shown_tab().filter(|_| window_visible()) {
        touch(id);
        // In case the window came back without saying so.
        came_back();
    }
    let ids: Vec<i32> = TABS.lock().unwrap().iter().map(|t| t.id).collect();
    let ids: Vec<i32> = ids.into_iter().filter(|&id| ready(id)).collect();
    if ids.is_empty() || automation::capturing() || LAYING.swap(true, Ordering::AcqRel) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        for id in ids {
            lay(id).await;
        }
        LAYING.store(false, Ordering::Release);
    });
}

/// Asks the page a question, `None` where it does not answer in time.
async fn ask(id: i32, method: &str, params: Value) -> Option<automation::Reply> {
    tokio::time::timeout(ANSWER, automation::cdp(id, method, params)).await.ok()
}

/// Takes the page's still, then hides it if it is still unseen. Holds no lock:
/// a screenshot, a menu's picture or a clear never waits for this, and `ready`
/// throws the still away if anything used the page meanwhile.
async fn lay(id: i32) {
    let Some(still) = still_of(id).await else { return };
    let _ = on_main(move || {
        if !ready(id) {
            return;
        }
        let view = TABS.lock().unwrap().iter().find(|t| t.id == id).map_or(0, |t| t.view);
        if view == 0 {
            return;
        }
        let width = unsafe { &*(view as *const NSView) }.frame().size.width;
        with(id, |p| p.rest = Some(Rest { still: Some(Still { png: still, width }), since: Instant::now() }));
        let mut pages = PAGES.lock().unwrap();
        let sizes = pages.iter().filter_map(|(&id, p)| {
            let rest = p.rest.as_ref()?;
            Some((rest.since, id, rest.still.as_ref()?.png.len()))
        });
        for old in over_budget(sizes.collect(), STILLS) {
            if let Some(rest) = pages.get_mut(&old).and_then(|p| p.rest.as_mut()) {
                rest.still = None;
            }
        }
        drop(pages);
        apply_layout();
    });
}

/// The page as it is drawn now, where nothing in it plays.
async fn still_of(id: i32) -> Option<Vec<u8>> {
    let playing = ask(id, "Runtime.evaluate", json!({ "expression": PLAYING_JS, "returnByValue": true })).await;
    let Some(Ok(playing)) = playing else {
        missed(id);
        return None;
    };
    if playing.pointer("/result/value") != Some(&Value::Bool(false)) {
        return None;
    }
    // No clip: that is what makes it the view's own pixels.
    let Some(Ok(shot)) = ask(id, "Page.captureScreenshot", json!({ "format": "png" })).await else {
        missed(id);
        return None;
    };
    with(id, |p| (p.misses, p.ask_after) = (0, None));
    base64::engine::general_purpose::STANDARD.decode(shot["data"].as_str()?).ok()
}

fn missed(id: i32) {
    with(id, |p| {
        p.misses += 1;
        p.ask_after = Some(Instant::now() + wait_after(p.misses));
    });
}

/// Wakes a resting tab wherever it is, for something about to act on it. Main thread.
pub(super) fn rouse(id: i32) {
    if with(id, |p| p.rest.take()).is_none() {
        return;
    }
    touch(id);
    apply_layout();
    woken(id);
}

/// The same, answering once the page draws again.
pub(super) async fn roused(id: i32) {
    if resting(id) && on_main(move || rouse(id)).is_ok() {
        painted(id).await;
    }
}

/// `apply_layout` has unhidden the tab's view.
pub(super) fn unhidden(id: i32) {
    if with(id, |p| p.rest.take()).is_some() {
        woken(id);
    }
}

fn woken(id: i32) {
    tauri::async_runtime::spawn(async move {
        painted(id).await;
        let _ = on_main(move || {
            if !resting(id) {
                COVER.with_borrow_mut(|c| {
                    c.take_if(|c| c.tab == id);
                });
            }
        });
    });
}

/// Two frames asked of the page, then the time they take to reach the window.
async fn painted(id: i32) {
    let _ = tokio::time::timeout(PAINT, automation::eval(id, TWO_FRAMES_JS)).await;
    tokio::time::sleep(automation::SETTLE).await;
}

// --- The keyboard ------------------------------------------------------------

/// The tab in the pane had the keyboard when it was hidden under a covered
/// window.
#[derive(Clone, Copy)]
struct Owed {
    tab: i32,
    /// What the hide left holding it, as a pointer to compare and never follow.
    left: usize,
}

thread_local! {
    static OWED: Cell<Option<Owed>> = const { Cell::new(None) };
}

#[derive(Debug, PartialEq)]
enum Keyboard {
    Page,
    Chat,
    /// Something else took it, and keeps it.
    Leave,
    Wait,
}

/// Where the keyboard goes after a page that had it was hidden. The chat, as
/// for any tab leaving the pane, unless the reader comes back to that page.
fn keyboard(in_pane: bool, window_visible: bool, untouched: bool) -> Keyboard {
    match (untouched, in_pane, window_visible) {
        (false, ..) => Keyboard::Leave,
        (_, false, _) => Keyboard::Chat,
        (_, _, true) => Keyboard::Page,
        _ => Keyboard::Wait,
    }
}

fn responder(window: &NSWindow) -> usize {
    window.firstResponder().map_or(0, |r| Retained::as_ptr(&r) as usize)
}

/// Call right after hiding a page that held the keyboard.
pub(super) fn owe_keyboard(id: i32, page: &NSView) {
    if let Some(window) = page.window() {
        OWED.set(Some(Owed { tab: id, left: responder(&window) }));
    }
}

/// Whether one of the session's hidden pages is still owed the keyboard.
pub(super) fn owes_keyboard(session: &str) -> bool {
    OWED.get().is_some_and(|owed| {
        session_of(owed.tab).as_deref() == Some(session) && main_window().is_some_and(|w| responder(w) == owed.left)
    })
}

/// Once the views are where they go. `in_pane` is the tab drawn there.
pub(super) fn settle_keyboard(in_pane: Option<i32>, window_visible: bool) {
    let (Some(owed), Some(window)) = (OWED.get(), main_window()) else { return };
    let to = keyboard(in_pane == Some(owed.tab), window_visible, responder(window) == owed.left);
    if to == Keyboard::Wait {
        return;
    }
    OWED.set(None);
    match to {
        Keyboard::Page => {
            if let Some(host) = browser_of(owed.tab).and_then(|b| b.host()) {
                host.set_focus(1);
            }
        }
        Keyboard::Chat => {
            let parent = APP.get().and_then(|app| app.get_webview_window("main")).and_then(|w| w.ns_view().ok());
            if let Some(parent) = unsafe { parent.and_then(|p| p.cast::<NSView>().as_ref()) } {
                focus_webview(window, parent);
            }
        }
        Keyboard::Leave | Keyboard::Wait => {}
    }
}

// --- The still ---------------------------------------------------------------

define_class!(
    // SAFETY: `NSView` asks nothing of a subclass, and this one has no `Drop`.
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "CarbonStill"]
    #[ivars = ()]
    struct StillView;

    impl StillView {
        /// Clicks go to the page under it.
        #[unsafe(method(hitTest:))]
        fn hit_test(&self, _point: NSPoint) -> *mut NSView {
            std::ptr::null_mut()
        }
    }
);

/// Pixels to a point in a still, from how wide its view was and not from the
/// screen it is shown on, or one taken on a Retina screen is twice the size on
/// any other.
fn still_scale(pixels: isize, points: f64) -> f64 {
    if pixels > 0 && points >= 1.0 { pixels as f64 / points } else { 1.0 }
}

/// `rgb(r, g, b)`, as `BG_JS` reports the page's colour.
fn rgb(colour: &str) -> Option<[f64; 3]> {
    let mut parts = colour.strip_prefix("rgb(")?.strip_suffix(')')?.split(',').map(|n| n.trim().parse::<u8>());
    let mut next = || Some(f64::from(parts.next()?.ok()?) / 255.0);
    Some([next()?, next()?, next()?])
}

impl StillView {
    /// The still, or without one a blank in the page's own colour.
    fn new(still: Option<&Still>, colour: Option<&str>, mtm: MainThreadMarker) -> Option<Retained<StillView>> {
        let this = StillView::alloc(mtm).set_ivars(());
        let this: Retained<StillView> = unsafe { msg_send![super(this), init] };
        this.setWantsLayer(true);
        let layer = this.layer()?;
        // At its own size from the top left, as a page lays out, so a pane
        // resized meanwhile does not stretch it.
        layer.setContentsGravity(&NSString::from_str("topLeft"));
        layer.setMasksToBounds(true);
        let image = still.and_then(|s| Some((s, NSBitmapImageRep::imageRepWithData(&NSData::with_bytes(&s.png))?)));
        if let Some((still, image)) = image {
            layer.setContentsScale(still_scale(image.pixelsWide(), still.width));
            let image = image.CGImage()?;
            unsafe { layer.setContents(Some(&*(&raw const *image).cast::<AnyObject>())) };
        } else {
            let [r, g, b] = colour.and_then(rgb).unwrap_or([1.0; 3]);
            let colour = NSColor::colorWithSRGBRed_green_blue_alpha(r, g, b, 1.0).CGColor();
            let colour = unsafe { &*(&raw const *colour).cast::<AnyObject>() };
            let _: () = unsafe { msg_send![&*layer, setValue: colour, forKey: &*NSString::from_str("backgroundColor")] };
        }
        Some(this)
    }
}

struct Cover {
    tab: i32,
    view: Retained<StillView>,
}

impl Drop for Cover {
    fn drop(&mut self) {
        self.view.removeFromSuperview();
    }
}

thread_local! {
    /// The still over the pane, one at most. Main thread.
    static COVER: RefCell<Option<Cover>> = const { RefCell::new(None) };
}

/// Puts the tab's still over its view, or moves the one already there. A tab
/// with neither draws nothing.
pub(super) fn cover(id: i32, page: &NSView, parent: &NSView, layout: &Layout) {
    COVER.with_borrow_mut(|cover| {
        if cover.as_ref().is_none_or(|c| c.tab != id) {
            *cover = None;
            let colour = TABS.lock().unwrap().iter().find(|t| t.id == id).and_then(|t| t.background.clone());
            let pages = PAGES.lock().unwrap();
            let rest = pages.get(&id).and_then(|p| p.rest.as_ref());
            let (Some(rest), Some(mtm)) = (rest, MainThreadMarker::new()) else { return };
            let Some(view) = StillView::new(rest.still.as_ref(), colour.as_deref(), mtm) else { return };
            drop(pages);
            parent.addSubview_positioned_relativeTo(&view, NSWindowOrderingMode::Above, Some(page));
            *cover = Some(Cover { tab: id, view });
        }
        let Some(Cover { view, .. }) = cover else { return };
        view.setFrame(page.frame());
        mask_hole(view, layout, parent.bounds().size.height);
        round_foot(view, layout.radius);
    });
}

/// Takes the still down unless `shown` is the tab it is of.
pub(super) fn uncover_all_but(shown: Option<i32>) {
    COVER.with_borrow_mut(|c| {
        c.take_if(|c| Some(c.tab) != shown);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const IDLE: Facts = Facts {
        drawn: true, on_screen: false, unseen: REST_AFTER, driven: false, recorded: false, annotating: false,
        downloading: false, inspected: false, private: false, in_call: false, heard: false, backing_off: false,
    };

    #[test]
    fn a_page_rests_only_once_unseen_long_enough() {
        assert!(may_rest(&IDLE));
        assert!(!may_rest(&Facts { unseen: REST_AFTER - Duration::from_millis(1), ..IDLE }));
        assert!(!may_rest(&Facts { on_screen: true, unseen: DISCARD_AFTER, ..IDLE }), "the reader is looking at it");
        assert!(!may_rest(&Facts { drawn: false, ..IDLE }), "already hidden");
    }

    #[test]
    fn a_page_something_needs_never_rests() {
        for (why, facts) in [
            ("an agent is using it", Facts { driven: true, ..IDLE }),
            ("it is being recorded or shot", Facts { recorded: true, ..IDLE }),
            ("Ask is open on it", Facts { annotating: true, ..IDLE }),
            ("it is downloading", Facts { downloading: true, ..IDLE }),
            ("its developer tools are open", Facts { inspected: true, ..IDLE }),
            ("a password is in it", Facts { private: true, ..IDLE }),
            ("it is in a call", Facts { in_call: true, ..IDLE }),
            ("it has made a sound", Facts { heard: true, ..IDLE }),
            ("it did not answer a moment ago", Facts { backing_off: true, ..IDLE }),
        ] {
            assert!(!may_rest(&Facts { unseen: DISCARD_AFTER, ..facts }), "{why}");
        }
    }

    #[test]
    fn a_new_page_clears_a_sound_and_a_missed_answer_but_not_a_call() {
        let id = -441;
        heard(id);
        in_call(id, true);
        missed(id);
        new_page(id);
        let (heard, in_call, ask_after) = with(id, |p| (p.heard, p.in_call, p.ask_after));
        assert!(!heard && ask_after.is_none());
        assert!(in_call, "a call can outlive a load in its page");
        forget(id);
    }

    #[test]
    fn a_page_that_does_not_answer_is_asked_less_and_less() {
        let waits: Vec<u64> = (1..=7).map(|n| wait_after(n).as_secs()).collect();
        assert_eq!(waits, [20, 40, 80, 160, 300, 300, 300]);
    }

    #[test]
    fn a_tab_an_agent_used_stays_awake_for_the_turn_and_its_30_seconds_start_after() {
        let (used_tab, other) = (-442, -443);
        let session = "rest-turn-test";
        let long_ago = Instant::now().checked_sub(Duration::from_secs(5)).unwrap();
        server_said("session_status", &json!({ "sessionId": session, "status": "in_progress" }));
        worked_on(session, used_tab);
        assert!(in_turn(used_tab, session));
        assert!(!in_turn(other, session), "a tab the agent never used");
        assert!(!in_turn(used_tab, "another session"));

        with(used_tab, |p| p.used = long_ago);
        with(other, |p| p.used = long_ago);
        // As `server_said` does for each tab of a session whose turn ended.
        server_said("session_status", &json!({ "sessionId": session, "status": "completed" }));
        turn_ended(used_tab);
        turn_ended(other);
        assert!(!in_turn(used_tab, session));
        assert!(with(used_tab, |p| p.used) > long_ago, "counted from the turn's end");
        assert_eq!(with(other, |p| p.used), long_ago);

        server_said("session_status", &json!({ "sessionId": session, "status": "in_progress" }));
        assert!(!in_turn(used_tab, session), "the next turn holds only what it uses");
        worked_on(session, used_tab);
        server_said("live_state", &json!({ "running": [] }));
        assert!(!in_turn(used_tab, session), "a turn that ended while the app was away");

        worked_on(session, used_tab);
        server_said("live_state", &json!({ "running": [session] }));
        assert!(!in_turn(used_tab, session), "used before the turn, from a terminal");
        forget(used_tab);
        forget(other);
    }

    #[test]
    fn the_keyboard_goes_back_to_a_page_only_if_the_reader_comes_back_to_it() {
        assert_eq!(keyboard(true, false, true), Keyboard::Wait);
        assert_eq!(keyboard(true, true, true), Keyboard::Page);
        // An agent opened another tab while Carbon was covered.
        assert_eq!(keyboard(false, false, true), Keyboard::Chat);
        assert_eq!(keyboard(false, true, true), Keyboard::Chat);
        for (in_pane, visible) in [(true, true), (true, false), (false, true), (false, false)] {
            assert_eq!(keyboard(in_pane, visible, false), Keyboard::Leave, "something took it since");
        }
    }

    #[test]
    fn a_still_keeps_the_size_its_page_had() {
        assert_eq!(still_scale(2200, 1100.0), 2.0);
        assert_eq!(still_scale(1100, 1100.0), 1.0);
        assert_eq!(still_scale(2200, 0.0), 1.0);
        assert_eq!(still_scale(0, 1100.0), 1.0);
    }

    #[test]
    fn the_oldest_stills_go_first_and_the_newest_never_does() {
        let start = Instant::now();
        let at = |s: u64| start + Duration::from_secs(s);
        let stills = vec![(at(1), 1, 10), (at(3), 3, 10), (at(2), 2, 10)];
        assert_eq!(over_budget(stills.clone(), 30), Vec::<i32>::new());
        assert_eq!(over_budget(stills.clone(), 20), [1]);
        assert_eq!(over_budget(stills, 5), [2, 1]);
    }

    #[test]
    fn a_page_without_a_still_is_covered_in_its_own_colour() {
        assert_eq!(rgb("rgb(255, 0, 51)"), Some([1.0, 0.0, 0.2]));
        for bad in ["", "rgb(1, 2)", "rgba(1, 2, 3, 0)", "rgb(256, 0, 0)", "red"] {
            assert_eq!(rgb(bad), None, "{bad}");
        }
    }
}
