//! Hides a warm tab nobody has seen for a while, so Chromium stops drawing it.
//!
//! Parked off-screen a page goes on drawing at full speed. Hidden it keeps its
//! sockets and sound, but draws white until Chromium paints it again, so a
//! still of its last frame covers it on the way back. Mac only.

use super::*;
use base64::Engine as _;
use objc2::rc::Retained;
use objc2::{define_class, ClassType, MainThreadOnly};
use objc2_app_kit::{NSAutoresizingMaskOptions, NSBitmapImageRep};
use objc2_foundation::{NSData, NSString};
use serde_json::{json, Value};
use std::collections::BTreeMap;

const REST_AFTER: Duration = Duration::from_secs(30);
const TICK: Duration = Duration::from_secs(10);
/// How long a page is given to answer one question.
const ANSWER: Duration = Duration::from_secs(2);
/// The longest a still stays up over a page that will not paint.
const PAINT: Duration = Duration::from_secs(1);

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

/// What is remembered of a tab while it has a browser.
#[derive(Default)]
struct Page {
    /// It has made a sound since it loaded. Chromium says when one starts and
    /// not when it stops, so this holds until the next page.
    heard: bool,
    /// It uses the camera, the microphone or a shared screen.
    in_call: bool,
    /// The session's agent has used it, and its turn has not ended since.
    worked: bool,
    /// Questions in a row it left unanswered.
    misses: u32,
    /// Left alone until then: it did not answer, or its agent's turn just ended.
    not_before: Option<Instant>,
    /// Set while it rests.
    still: Option<Still>,
}

struct Still {
    png: Vec<u8>,
    /// How wide the view was then, in points.
    width: f64,
}

static PAGES: Mutex<BTreeMap<i32, Page>> = Mutex::new(BTreeMap::new());

fn with<T>(id: i32, f: impl FnOnce(&mut Page) -> T) -> T {
    f(PAGES.lock().unwrap().entry(id).or_default())
}

/// What decides whether a page may be hidden.
#[derive(Clone, Copy, Default)]
struct Facts {
    /// Parked off-screen and drawn there, so not the tab in the pane.
    parked: bool,
    unseen: Duration,
    /// Something needs it drawn, or no picture may be taken of it.
    needed: bool,
    /// It holds the keyboard, which hiding it would move.
    typing: bool,
    /// `Page::not_before` is still ahead.
    waiting: bool,
}

fn may_rest(f: &Facts) -> bool {
    f.parked && f.unseen >= REST_AFTER && !f.needed && !f.typing && !f.waiting
}

/// How long to leave a page alone that did not answer, `misses` times running:
/// 20s, then double, up to 5 minutes. Each question waits in the page until it
/// can answer, so a dialog left open must not gather hundreds.
fn wait_after(misses: u32) -> Duration {
    (TICK * 2u32.pow(misses.min(5))).min(Duration::from_secs(300))
}

/// Call once Chromium is up.
pub(super) fn init() {
    tauri::async_runtime::spawn(async {
        loop {
            tokio::time::sleep(TICK).await;
            let (tx, rx) = tokio::sync::oneshot::channel();
            let _ = on_main(move || {
                let warm: Vec<i32> = WARM.lock().unwrap().iter().copied().collect();
                let _ = tx.send(warm.into_iter().filter(|&id| idle_view(id).is_some()).collect::<Vec<_>>());
            });
            for id in rx.await.unwrap_or_default() {
                lay(id).await;
            }
        }
    });
}

pub(super) fn resting(id: i32) -> bool {
    with(id, |p| p.still.is_some())
}

pub(super) fn heard(id: i32) {
    with(id, |p| p.heard = true);
}

pub(super) fn in_call(id: i32, on: bool) {
    with(id, |p| p.in_call = on);
}

pub(super) fn new_page(id: i32) {
    with(id, |p| p.heard = false);
}

/// The session's agent used the tab.
pub(super) fn worked_on(id: i32) {
    with(id, |p| p.worked = true);
}

/// The session's turn ended: the 30 seconds run from here for what it used.
pub(super) fn turn_ended(session: &str) {
    let ids: Vec<i32> = TABS.lock().unwrap().iter().filter(|t| t.session == session).map(|t| t.id).collect();
    for id in ids {
        with(id, release);
    }
}

fn release(page: &mut Page) {
    if std::mem::take(&mut page.worked) {
        page.not_before = Some(Instant::now() + REST_AFTER);
    }
}

/// The tab's browser went.
pub(super) fn forget(id: i32) {
    PAGES.lock().unwrap().remove(&id);
}

/// The tab's view, where the tab may rest. Main thread.
fn idle_view(id: i32) -> Option<&'static NSView> {
    let (session, view, seen, browser) = TABS.lock().unwrap().iter().find(|t| t.id == id && t.view != 0 && !t.closing && !t.discarded)
        .and_then(|t| Some((t.session.clone(), t.view, t.seen, t.browser.clone()?)))?;
    let view: &NSView = unsafe { &*(view as *const NSView) };
    let (page_needs, not_before) = with(id, |p| (p.heard || p.in_call || p.worked, p.not_before));
    may_rest(&Facts {
        parked: shown_tab() != Some(id) && !view.isHidden() && WARM.lock().unwrap().contains(&id),
        unseen: seen.elapsed(),
        needed: page_needs
            || automation::driving(&session)
            || automation::parked(id).is_some()
            || automation::covered(id)
            || annotate::active(id)
            || downloads::active(id)
            || browser.host().is_some_and(|h| h.has_dev_tools() != 0)
            || open_since(id).is_none(),
        typing: holds_focus(view),
        waiting: not_before.is_some_and(|at| at > Instant::now()),
    })
    .then_some(view)
}

/// Takes the page's still, then hides it if nothing has used it meanwhile.
/// Holds no lock while the page is asked. Only this one view is touched, and
/// it does not hold the keyboard, so nothing in the pane can move.
async fn lay(id: i32) {
    let Some(png) = still_of(id).await else { return };
    let _ = on_main(move || {
        if let Some(view) = idle_view(id) {
            with(id, |p| p.still = Some(Still { png, width: view.frame().size.width }));
            view.setHidden(true);
        }
    });
}

/// Asks the page a question, `None` where it does not answer in time.
async fn ask(id: i32, method: &str, params: Value) -> Option<Value> {
    let reply = tokio::time::timeout(ANSWER, automation::cdp(id, method, params)).await;
    if reply.is_err() {
        with(id, |p| {
            p.misses += 1;
            p.not_before = Some(Instant::now() + wait_after(p.misses));
        });
    }
    reply.ok()?.ok()
}

/// The page as it is drawn now, where nothing in it plays.
async fn still_of(id: i32) -> Option<Vec<u8>> {
    let playing = ask(id, "Runtime.evaluate", json!({ "expression": PLAYING_JS, "returnByValue": true })).await?;
    if playing.pointer("/result/value") != Some(&Value::Bool(false)) {
        return None;
    }
    // No clip: that is what makes it the view's own pixels.
    let shot = ask(id, "Page.captureScreenshot", json!({ "format": "png" })).await?;
    with(id, |p| p.misses = 0);
    base64::engine::general_purpose::STANDARD.decode(shot["data"].as_str()?).ok()
}

/// Draws a resting tab again where it is parked, for something about to act on
/// it. Main thread.
pub(super) fn rouse(id: i32) {
    if with(id, |p| p.still.take()).is_none() {
        return;
    }
    touch(id);
    let view = TABS.lock().unwrap().iter().find(|t| t.id == id).map_or(0, |t| t.view);
    if view != 0 {
        unsafe { &*(view as *const NSView) }.setHidden(false);
    }
}

/// The same, answering once the page draws again.
pub(super) async fn roused(id: i32) {
    if resting(id) && on_main(move || rouse(id)).is_ok() {
        painted(id).await;
    }
}

/// Two frames asked of the page, then the time they take to reach the window.
async fn painted(id: i32) {
    let _ = tokio::time::timeout(PAINT, automation::eval(id, TWO_FRAMES_JS)).await;
    tokio::time::sleep(automation::SETTLE).await;
}

/// `apply_layout` is about to draw the tab, or to hide it for good: its rest is
/// over, and in the pane its still covers it until it has painted. Main thread.
pub(super) fn end(id: i32, page: &NSView, in_pane: bool) {
    let still = with(id, |p| p.still.take()).filter(|_| in_pane);
    let Some(view) = still.zip(MainThreadMarker::new()).and_then(|(still, mtm)| StillView::new(&still, mtm)) else { return };
    // Inside the page's own view, so it moves, hides and is cut like the page.
    view.setFrame(page.bounds());
    view.setAutoresizingMask(NSAutoresizingMaskOptions::ViewWidthSizable | NSAutoresizingMaskOptions::ViewHeightSizable);
    page.addSubview(&view);
    tauri::async_runtime::spawn(async move {
        painted(id).await;
        let _ = on_main(move || uncover(id));
    });
}

fn uncover(id: i32) {
    let page = TABS.lock().unwrap().iter().find(|t| t.id == id).map_or(0, |t| t.view);
    if page != 0 {
        for view in unsafe { &*(page as *const NSView) }.subviews().iter().filter(|v| v.isKindOfClass(StillView::class())) {
            view.removeFromSuperview();
        }
    }
}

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

impl StillView {
    fn new(still: &Still, mtm: MainThreadMarker) -> Option<Retained<StillView>> {
        let image = NSBitmapImageRep::imageRepWithData(&NSData::with_bytes(&still.png))?;
        let this = StillView::alloc(mtm).set_ivars(());
        let this: Retained<StillView> = unsafe { msg_send![super(this), init] };
        this.setWantsLayer(true);
        let layer = this.layer()?;
        // At its own size from the top left, as a page lays out, so a pane
        // resized meanwhile does not stretch it.
        layer.setContentsGravity(&NSString::from_str("topLeft"));
        layer.setMasksToBounds(true);
        layer.setContentsScale(still_scale(image.pixelsWide(), still.width));
        let image = image.CGImage()?;
        unsafe { layer.setContents(Some(&*(&raw const *image).cast::<AnyObject>())) };
        Some(this)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const IDLE: Facts = Facts { parked: true, unseen: REST_AFTER, needed: false, typing: false, waiting: false };

    #[test]
    fn only_a_parked_page_long_unseen_and_unneeded_rests() {
        assert!(may_rest(&IDLE));
        for (why, facts) in [
            ("the tab in the pane, or one already hidden", Facts { parked: false, ..IDLE }),
            ("something needs it", Facts { needed: true, ..IDLE }),
            ("hiding it would move the keyboard", Facts { typing: true, ..IDLE }),
            ("it did not answer, or its agent just finished", Facts { waiting: true, ..IDLE }),
        ] {
            assert!(!may_rest(&Facts { unseen: DISCARD_AFTER, ..facts }), "{why}");
        }
        assert!(!may_rest(&Facts { unseen: REST_AFTER - Duration::from_millis(1), ..IDLE }));
    }

    #[test]
    fn a_page_that_does_not_answer_is_asked_less_and_less() {
        let waits: Vec<u64> = (1..=7).map(|n| wait_after(n).as_secs()).collect();
        assert_eq!(waits, [20, 40, 80, 160, 300, 300, 300]);
    }

    #[test]
    fn a_page_an_agent_used_waits_30_seconds_from_the_end_of_its_turn() {
        let mut used = Page { worked: true, ..Page::default() };
        release(&mut used);
        assert!(!used.worked);
        assert!(used.not_before.is_some_and(|at| at > Instant::now() + REST_AFTER - TICK));

        let mut other = Page::default();
        release(&mut other);
        assert!(other.not_before.is_none(), "a page the agent never used");
    }

    #[test]
    fn a_new_page_clears_a_sound_but_not_a_call() {
        let id = -441;
        heard(id);
        in_call(id, true);
        new_page(id);
        assert!(!with(id, |p| p.heard));
        assert!(with(id, |p| p.in_call), "a call can outlive a load in its page");
        forget(id);
    }

    #[test]
    fn a_still_keeps_the_size_its_page_had() {
        assert_eq!(still_scale(2200, 1100.0), 2.0);
        assert_eq!(still_scale(1100, 1100.0), 1.0);
        assert_eq!(still_scale(2200, 0.0), 1.0);
        assert_eq!(still_scale(0, 1100.0), 1.0);
    }
}
