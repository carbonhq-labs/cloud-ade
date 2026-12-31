//! Hides a page nobody has seen for a while, so Chromium stops drawing it.
//!
//! A warm tab, and the tab on screen while Carbon's window is not, draw at
//! full speed otherwise. A hidden page keeps its sockets, sound and timers
//! but draws white until Chromium paints it again, so a still of its last
//! frame covers it on the way back. Mac only.

use super::*;
use base64::Engine as _;
use objc2::rc::Retained;
use objc2::{define_class, MainThreadOnly};
use objc2_app_kit::{NSBitmapImageRep, NSWindow, NSWindowOcclusionState, NSWindowOrderingMode};
use objc2_foundation::{NSData, NSString};
use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::BTreeMap;

const REST_AFTER: Duration = Duration::from_secs(30);
const TICK: Duration = Duration::from_secs(10);
/// A page that has not answered by then is left as it is.
const ANSWER: Duration = Duration::from_secs(2);
/// The longest a still stays up over a page that will not paint.
const PAINT: Duration = Duration::from_secs(1);

/// Whether anything plays or floats, muted video included: Chromium pauses
/// that in a hidden page. A cross-origin frame cannot be read from here, but
/// its sound is heard through `heard`.
const PLAYING_JS: &str = "(() => { \
  const playing = (w) => { \
    let d; try { d = w.document; } catch { return false; } \
    if (d.pictureInPictureElement || w.documentPictureInPicture?.window) return true; \
    if ([...d.querySelectorAll('video,audio')].some((m) => !m.paused && !m.ended)) return true; \
    return Array.from({ length: w.length }, (_, i) => w[i]).some(playing); \
  }; \
  return playing(window); })()";
const TWO_FRAMES_JS: &str = "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))";

struct Rest {
    /// The page's last frame, as PNG at the screen's own resolution.
    still: Vec<u8>,
    /// It held the keyboard when its view was hidden, and gets it back.
    focused: bool,
}

static RESTING: Mutex<BTreeMap<i32, Rest>> = Mutex::new(BTreeMap::new());
/// Tabs that have made a sound since their page loaded. Chromium says when
/// one starts and not when it stops, so this holds until the next page.
static HEARD: Mutex<BTreeSet<i32>> = Mutex::new(BTreeSet::new());
/// Tabs using the camera, the microphone or a shared screen.
static IN_CALL: Mutex<BTreeSet<i32>> = Mutex::new(BTreeSet::new());
/// One round of stills at a time.
static LAYING: AtomicBool = AtomicBool::new(false);

/// What decides whether a page may be hidden.
#[derive(Clone, Copy, Default)]
struct Facts {
    /// Its view is not hidden, so Chromium draws it.
    drawn: bool,
    /// The tab in the pane, with Carbon's window visible.
    on_screen: bool,
    unseen: Duration,
    driven: bool,
    recorded: bool,
    annotating: bool,
    downloading: bool,
    inspected: bool,
    /// A saved password or an extension's page is in it: no picture is taken.
    private: bool,
    in_call: bool,
    heard: bool,
}

fn may_rest(f: &Facts) -> bool {
    let needed = f.driven || f.recorded || f.annotating || f.downloading || f.inspected || f.private || f.in_call || f.heard;
    f.drawn && !f.on_screen && f.unseen >= REST_AFTER && !needed
}

/// Call once Chromium is up. Main thread.
pub(super) fn init() {
    use objc2_app_kit::NSWindowDidChangeOcclusionStateNotification;
    use objc2_foundation::{NSNotification, NSNotificationCenter, NSOperationQueue};
    let block = block2::RcBlock::new(|_: std::ptr::NonNull<NSNotification>| {
        if shown_tab().is_some_and(resting) && window_visible() {
            apply_layout();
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
    let window = APP.get().and_then(|app| app.get_webview_window("main")).and_then(|w| w.ns_window().ok());
    let Some(window) = window.filter(|w| !w.is_null()) else { return true };
    let window: &NSWindow = unsafe { &*window.cast() };
    window.occlusionState().contains(NSWindowOcclusionState::Visible)
}

pub(super) fn resting(id: i32) -> bool {
    RESTING.lock().unwrap().contains_key(&id)
}

pub(super) fn heard(id: i32) {
    HEARD.lock().unwrap().insert(id);
}

pub(super) fn in_call(id: i32, on: bool) {
    let mut calls = IN_CALL.lock().unwrap();
    if on { calls.insert(id) } else { calls.remove(&id) };
}

pub(super) fn new_page(id: i32) {
    HEARD.lock().unwrap().remove(&id);
}

/// The tab's browser went.
pub(super) fn forget(id: i32) {
    RESTING.lock().unwrap().remove(&id);
    new_page(id);
    in_call(id, false);
}

/// Main thread.
fn ready(id: i32) -> bool {
    let on_screen = shown_tab() == Some(id) && window_visible();
    let found = TABS.lock().unwrap().iter().find(|t| t.id == id && t.view != 0 && !t.closing && !t.discarded)
        .and_then(|t| Some((t.session.clone(), t.view, t.seen.elapsed(), t.browser.clone()?)));
    let Some((session, view, unseen, browser)) = found else { return false };
    let view: &NSView = unsafe { &*(view as *const NSView) };
    may_rest(&Facts {
        drawn: !view.isHidden(),
        on_screen,
        unseen,
        driven: automation::driving(&session),
        recorded: automation::parked(id).is_some() || automation::covered(id),
        annotating: annotate::active(id),
        downloading: downloads::active(id),
        inspected: browser.host().is_some_and(|h| h.has_dev_tools() != 0),
        private: open_since(id).is_none(),
        in_call: IN_CALL.lock().unwrap().contains(&id),
        heard: HEARD.lock().unwrap().contains(&id),
    })
}

fn tick() {
    if let Some(id) = shown_tab().filter(|_| window_visible()) {
        touch(id);
        // In case the window came back without saying so.
        if resting(id) {
            apply_layout();
        }
    }
    let ids: Vec<i32> = TABS.lock().unwrap().iter().map(|t| t.id).collect();
    let ids: Vec<i32> = ids.into_iter().filter(|&id| ready(id)).collect();
    if ids.is_empty() || LAYING.swap(true, Ordering::AcqRel) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        for id in ids {
            lay(id).await;
        }
        LAYING.store(false, Ordering::Release);
    });
}

/// Takes the page's still, then hides it if it is still unseen.
async fn lay(id: i32) {
    // An agent's screenshot has the page at a size of its own.
    let Ok(_held) = automation::CAPTURING.try_lock() else { return };
    let playing = tokio::time::timeout(ANSWER, automation::eval(id, PLAYING_JS)).await;
    if !matches!(playing, Ok(Ok(Value::Bool(false)))) {
        return;
    }
    // No clip: that is what makes it the view's own pixels.
    let shot = automation::cdp(id, "Page.captureScreenshot", json!({ "format": "png", "optimizeForSpeed": true }));
    let Ok(Ok(shot)) = tokio::time::timeout(ANSWER, shot).await else { return };
    let still = shot["data"].as_str().and_then(|d| base64::engine::general_purpose::STANDARD.decode(d).ok());
    let Some(still) = still else { return };
    let _ = on_main(move || {
        if ready(id) {
            RESTING.lock().unwrap().insert(id, Rest { still, focused: false });
            apply_layout();
        }
    });
}

/// Wakes a resting tab wherever it is, for something about to act on it. Main thread.
pub(super) fn rouse(id: i32) {
    let Some(rest) = RESTING.lock().unwrap().remove(&id) else { return };
    touch(id);
    apply_layout();
    woken(id, rest);
}

/// The same, answering once the page draws again.
pub(super) async fn roused(id: i32) {
    if !resting(id) {
        return;
    }
    if on_main(move || rouse(id)).is_ok() {
        painted(id).await;
    }
}

/// `apply_layout` has unhidden the tab's view.
pub(super) fn unhidden(id: i32) {
    let rest = RESTING.lock().unwrap().remove(&id);
    if let Some(rest) = rest {
        woken(id, rest);
    }
}

fn woken(id: i32, rest: Rest) {
    if let Some(host) = browser_of(id).and_then(|b| b.host()).filter(|_| rest.focused) {
        host.set_focus(1);
    }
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

pub(super) fn keep_focus(id: i32) {
    if let Some(rest) = RESTING.lock().unwrap().get_mut(&id) {
        rest.focused = true;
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

impl StillView {
    fn new(png: &[u8], scale: f64, mtm: MainThreadMarker) -> Option<Retained<StillView>> {
        let image = NSBitmapImageRep::imageRepWithData(&NSData::with_bytes(png))?.CGImage()?;
        let this = StillView::alloc(mtm).set_ivars(());
        let this: Retained<StillView> = unsafe { msg_send![super(this), init] };
        this.setWantsLayer(true);
        unsafe {
            let layer: *mut AnyObject = msg_send![&*this, layer];
            if layer.is_null() {
                return None;
            }
            // At its own size from the top left, as a page lays out, so a
            // pane resized meanwhile does not stretch it.
            let _: () = msg_send![layer, setContentsGravity: &*NSString::from_str("topLeft")];
            let _: () = msg_send![layer, setContentsScale: scale];
            let _: () = msg_send![layer, setMasksToBounds: true];
            let image = (&raw const *image).cast::<AnyObject>();
            let _: () = msg_send![layer, setContents: image];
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
            let resting = RESTING.lock().unwrap();
            let (Some(rest), Some(mtm)) = (resting.get(&id), MainThreadMarker::new()) else { return };
            let scale = parent.window().map_or(1.0, |w| w.backingScaleFactor());
            let Some(view) = StillView::new(&rest.still, scale, mtm) else { return };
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
        downloading: false, inspected: false, private: false, in_call: false, heard: false,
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
            ("an agent's verb is running", Facts { driven: true, ..IDLE }),
            ("it is being recorded or shot", Facts { recorded: true, ..IDLE }),
            ("Ask is open on it", Facts { annotating: true, ..IDLE }),
            ("it is downloading", Facts { downloading: true, ..IDLE }),
            ("its developer tools are open", Facts { inspected: true, ..IDLE }),
            ("a password is in it", Facts { private: true, ..IDLE }),
            ("it is in a call", Facts { in_call: true, ..IDLE }),
            ("it has made a sound", Facts { heard: true, ..IDLE }),
        ] {
            assert!(!may_rest(&Facts { unseen: DISCARD_AFTER, ..facts }), "{why}");
        }
    }

    #[test]
    fn a_sound_is_forgotten_with_its_page_and_a_call_is_not() {
        let id = -441;
        heard(id);
        in_call(id, true);
        new_page(id);
        assert!(!HEARD.lock().unwrap().contains(&id));
        assert!(IN_CALL.lock().unwrap().contains(&id), "a call can outlive a load in its page");
        in_call(id, false);
        assert!(!IN_CALL.lock().unwrap().contains(&id));
    }
}
