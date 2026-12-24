//! An extension's popup: a native view over the slot the puzzle panel draws
//! for it, as large as its content. One at a time, and in no list of tabs, so
//! no extension finds it there and no agent can reach it.

use super::super::{
    creation_ended, creation_started, downloads, emit, ensure_ready, has_no_character, load, on_main, popup_window_info,
    refocus_webview, round_foot, shared_context, LoadTarget, NativeKeyEvent, EXTENSION, NEXT_TAB,
};
use super::tabs;
use cef::*;
use objc2_app_kit::NSView;
use objc2_foundation::{NSPoint, NSRect, NSSize};
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

/// Chrome's own limits.
const MIN: Size = Size { width: 25, height: 25 };
const MAX: Size = Size { width: 800, height: 600 };
const ESCAPE: i32 = 0x1b;

struct Popup {
    /// Numbered with the tabs, as downloads are filed under one.
    number: i32,
    /// The press it answers.
    press: u64,
    browser: Option<Browser>,
    view: usize,
    placed: bool,
}

static OPEN: Mutex<Option<Popup>> = Mutex::new(None);
/// The latest press, and the latest one the reader or Carbon is done with.
static PRESSED: AtomicU64 = AtomicU64::new(0);
static DONE: AtomicU64 = AtomicU64::new(0);

/// Counts a press, before its extension is asked anything.
pub fn pressed(press: u64) {
    PRESSED.fetch_max(press, Ordering::SeqCst);
}

/// Whether a press is still the last, and not taken back.
pub fn wanted(press: u64) -> bool {
    press >= PRESSED.load(Ordering::SeqCst) && press > DONE.load(Ordering::SeqCst)
}

/// Whether the pump has a popup to run for.
pub fn live() -> bool {
    OPEN.lock().unwrap().is_some()
}

/// Opens `url`, off screen until `place` says where. `session` is where its
/// links and downloads go.
pub async fn open(press: u64, extension: String, url: String, session: String) -> Result<(), String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    on_main(move || drop(tx.send(create(press, extension, url, session))))?;
    rx.await.map_err(|_| "Chromium is closing.".to_owned())?
}

fn create(press: u64, extension: String, url: String, session: String) -> Result<(), String> {
    // The panel has moved on while its extension was asked.
    if !wanted(press) {
        return Ok(());
    }
    shut();
    ensure_ready()?;
    let info = popup_window_info(MAX)?;
    let number = NEXT_TAB.fetch_add(1, Ordering::SeqCst);
    creation_started();
    let mut context = shared_context().inspect_err(|_| creation_ended())?;
    *OPEN.lock().unwrap() = Some(Popup { number, press, browser: None, view: 0, placed: false });
    let mut client = PopupClient::new(number, press, extension, session);
    let made = browser_host_create_browser(
        Some(&info),
        Some(&mut client),
        Some(&CefString::from(url.as_str())),
        Some(&BrowserSettings::default()),
        None,
        Some(&mut context),
    );
    if made != 1 {
        creation_ended();
        OPEN.lock().unwrap().take();
        return Err("Chromium could not open the popup.".into());
    }
    Ok(())
}

/// Where the panel's slot is, in window points from the top left.
pub fn place(press: u64, slot: super::Slot) -> Result<(), String> {
    on_main(move || {
        let (view, browser) = {
            let mut open = OPEN.lock().unwrap();
            let Some(popup) = open.as_mut().filter(|p| p.press == press && p.view != 0) else { return };
            let first = !std::mem::replace(&mut popup.placed, true);
            (popup.view, popup.browser.clone().filter(|_| first))
        };
        // SAFETY: the view lives until `do_close` lets go of it on this thread.
        let view = unsafe { &*(view as *const NSView) };
        let Some(parent) = (unsafe { view.superview() }) else { return };
        let y = parent.bounds().size.height - slot.y - slot.height;
        view.setFrame(NSRect::new(NSPoint::new(slot.x, y), NSSize::new(slot.width, slot.height)));
        round_foot(view, slot.radius);
        if let Some(host) = browser.and_then(|b| b.host()) {
            host.set_focus(1);
        }
    })
}

/// The panel let go of the popup of a press, which may have yet to open.
pub fn close(press: u64) -> Result<(), String> {
    DONE.fetch_max(press, Ordering::SeqCst);
    on_main(move || {
        if OPEN.lock().unwrap().as_ref().is_some_and(|p| p.press <= press) {
            shut();
        }
    })
}

/// Carbon ends whichever is open or on its way.
pub fn dismiss() {
    end(PRESSED.load(Ordering::SeqCst));
}

/// Ends one the panel still shows.
fn end(press: u64) {
    told_closed(press);
    let _ = close(press);
}

fn told_closed(press: u64) {
    emit("browser_extension_popup_closed", json!({ "press": press }));
}

fn shut() {
    let Some(popup) = OPEN.lock().unwrap().take() else { return };
    // None while Chromium is still making it: `on_after_created` ends it then.
    let Some(host) = popup.browser.and_then(|b| b.host()) else { return };
    // SAFETY: as in `place`.
    let view = unsafe { &*(popup.view as *const NSView) };
    refocus_webview(view);
    view.setHidden(true);
    host.close_browser(1);
}

/// A link out of the popup, which Chrome opens beside it and closes it for.
fn leave(press: u64, session: &str, url: String) {
    if !["https:", "http:", EXTENSION].iter().any(|scheme| url.starts_with(scheme)) {
        return;
    }
    let session = session.to_owned();
    // `load` waits on this thread.
    std::thread::spawn(move || {
        if let Err(e) = load(session, url, LoadTarget::Reader(None), true) {
            eprintln!("cef: an extension’s link did not open: {e}");
        }
        end(press);
        tabs::changed();
    });
}

wrap_client! {
    struct PopupClient {
        number: i32,
        press: u64,
        extension: String,
        session: String,
    }

    impl Client {
        fn life_span_handler(&self) -> Option<LifeSpanHandler> {
            Some(PopupLife::new(self.number, self.press, self.session.clone()))
        }
        fn display_handler(&self) -> Option<DisplayHandler> {
            Some(PopupDisplay::new(self.press))
        }
        fn request_handler(&self) -> Option<RequestHandler> {
            Some(PopupRequests::new(self.press, self.extension.clone(), self.session.clone()))
        }
        fn keyboard_handler(&self) -> Option<KeyboardHandler> {
            Some(PopupKeys::new(self.press))
        }
        fn download_handler(&self) -> Option<DownloadHandler> {
            Some(downloads::CarbonDownload::new(self.session.clone(), self.number))
        }
    }
}

wrap_life_span_handler! {
    struct PopupLife {
        number: i32,
        press: u64,
        session: String,
    }

    impl LifeSpanHandler {
        fn on_after_created(&self, browser: Option<&mut Browser>) {
            creation_ended();
            let Some(browser) = browser.cloned() else { return };
            let Some(host) = browser.host() else { return };
            let view = host.window_handle() as usize;
            let wanted = match OPEN.lock().unwrap().as_mut().filter(|p| p.number == self.number) {
                Some(popup) => {
                    popup.browser = Some(browser);
                    popup.view = view;
                    true
                }
                None => false,
            };
            if wanted {
                host.set_auto_resize_enabled(1, Some(&MIN), Some(&MAX));
            } else {
                host.close_browser(1);
            }
        }

        fn on_before_popup(
            &self,
            _browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            _popup_id: ::std::os::raw::c_int,
            target_url: Option<&CefString>,
            _target_frame_name: Option<&CefString>,
            _target_disposition: WindowOpenDisposition,
            _user_gesture: ::std::os::raw::c_int,
            _popup_features: Option<&PopupFeatures>,
            _window_info: Option<&mut WindowInfo>,
            _client: Option<&mut Option<Client>>,
            _settings: Option<&mut BrowserSettings>,
            _extra_info: Option<&mut Option<DictionaryValue>>,
            _no_javascript_access: Option<&mut ::std::os::raw::c_int>,
        ) -> ::std::os::raw::c_int {
            leave(self.press, &self.session, target_url.map(CefString::to_string).unwrap_or_default());
            1
        }

        /// Handled here for the reason a tab's is: CEF would close the window.
        fn do_close(&self, browser: Option<&mut Browser>) -> ::std::os::raw::c_int {
            let view = browser.and_then(|b| b.host()).map_or(0, |h| h.window_handle() as usize);
            // SAFETY: CEF hands over the live view of the browser it is closing.
            if let Some(view) = unsafe { objc2::rc::Retained::retain(view as *mut NSView) } {
                refocus_webview(&view);
                view.setHidden(true);
                downloads::close_after_downloads(self.number, move || view.removeFromSuperview());
            }
            1
        }

        fn on_before_close(&self, _browser: Option<&mut Browser>) {
            downloads::close_tab(self.number);
            // Still on record: the page closed itself.
            if OPEN.lock().unwrap().take_if(|p| p.number == self.number).is_some() {
                told_closed(self.press);
            }
        }
    }
}

wrap_display_handler! {
    struct PopupDisplay {
        press: u64,
    }

    impl DisplayHandler {
        /// The panel makes room and answers with `place`.
        fn on_auto_resize(&self, _browser: Option<&mut Browser>, new_size: Option<&Size>) -> ::std::os::raw::c_int {
            if let Some(size) = new_size {
                emit("browser_extension_popup_size", json!({ "press": self.press, "width": size.width, "height": size.height }));
            }
            1
        }
    }
}

wrap_request_handler! {
    struct PopupRequests {
        press: u64,
        extension: String,
        session: String,
    }

    impl RequestHandler {
        /// The panel's heading names the extension, so nothing else may load
        /// under it.
        fn on_before_browse(
            &self,
            _browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            request: Option<&mut Request>,
            _user_gesture: ::std::os::raw::c_int,
            _is_redirect: ::std::os::raw::c_int,
        ) -> ::std::os::raw::c_int {
            let (Some(frame), Some(request)) = (frame, request) else { return 0 };
            let url = CefString::from(&request.url()).to_string();
            if frame.is_main() == 0 || url.starts_with(&format!("{EXTENSION}//{}/", self.extension)) {
                return 0;
            }
            leave(self.press, &self.session, url);
            1
        }

        fn on_render_process_terminated(
            &self,
            _browser: Option<&mut Browser>,
            _status: TerminationStatus,
            _error_code: ::std::os::raw::c_int,
            _error_string: Option<&CefString>,
        ) {
            end(self.press);
        }
    }
}

wrap_keyboard_handler! {
    struct PopupKeys {
        press: u64,
    }

    impl KeyboardHandler {
        /// Keys the popup did not take. None goes on to the app's shortcuts,
        /// which act on the tab behind it.
        fn on_key_event(&self, _browser: Option<&mut Browser>, event: Option<&KeyEvent>, os_event: NativeKeyEvent<'_>) -> ::std::os::raw::c_int {
            if event.is_some_and(|e| e.type_ == KeyEventType::RAWKEYDOWN && e.windows_key_code == ESCAPE) {
                end(self.press);
                return 1;
            }
            has_no_character(os_event) as _
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_late_answer_opens_nothing_over_a_later_press() {
        pressed(5);
        assert!(wanted(5));
        pressed(6);
        pressed(4);
        assert!(!wanted(5) && wanted(6));
        DONE.fetch_max(6, Ordering::SeqCst);
        assert!(!wanted(6));
        pressed(7);
        assert!(wanted(7));
    }
}
