//! 120 Hz rendering in the Mac's WKWebView (Board #850).
//!
//! WebKit holds a WKWebView's rendering updates near 60 fps on a ProMotion
//! display through the `PreferPageRenderingUpdatesNear60FPSEnabled` feature, on
//! by default. The only switch for it is `WKPreferences`' private
//! `_features`/`_setEnabled:forFeature:` SPI, so the feature is looked up by
//! key at run time and every missing piece — class, selector, key — leaves the
//! webview at 60 Hz with a log line rather than a crash: an Objective-C message
//! to a selector that does not exist raises, and an exception crossing into
//! Rust aborts.
//!
//! **WebKit reads the feature when a page loads**, measured: flipped on a live
//! page, rAF stays at 60 fps until the next load. So the pick lives in
//! `settings.json`, read here before the frontend's first load, and a change
//! from Settings takes at the next launch or reload.
//!
//! Elsewhere this does nothing: WebView2 and WebKitGTK follow the display.

use serde::Serialize;
use ts_rs::TS;

/// WebKit's name for the cap. Turning the feature *off* is what lifts it.
#[cfg(any(target_os = "macos", test))]
const CAP_KEY: &str = "PreferPageRenderingUpdatesNear60FPSEnabled";

/// Why the cap could not be moved.
#[cfg(any(target_os = "macos", test))]
#[derive(Debug, PartialEq, Eq)]
enum Unsupported {
    /// `WKPreferences` lacks `_features` or `_setEnabled:forFeature:`.
    Spi,
    /// This WebKit has no feature under [`CAP_KEY`].
    Key,
}

/// The two calls the SPI is made of, apart from Objective-C so the lookup can
/// be tested without a webview.
#[cfg(any(target_os = "macos", test))]
trait Features {
    /// Every feature key in order, or `None` where the SPI is missing.
    fn keys(&self) -> Option<Vec<Option<String>>>;
    /// Sets the feature at `index`; `false` where the setter is missing.
    fn set(&mut self, index: usize, enabled: bool) -> bool;
}

/// Where the cap sits in WebKit's feature list.
#[cfg(any(target_os = "macos", test))]
fn find(features: &impl Features) -> Result<usize, Unsupported> {
    let keys = features.keys().ok_or(Unsupported::Spi)?;
    keys.iter().position(|k| k.as_deref() == Some(CAP_KEY)).ok_or(Unsupported::Key)
}

/// Lifts the cap for `high` and restores it otherwise.
#[cfg(any(target_os = "macos", test))]
fn apply(features: &mut impl Features, high: bool) -> Result<(), Unsupported> {
    let index = find(features)?;
    // The feature is the cap, so 120 Hz is the feature off.
    if features.set(index, !high) { Ok(()) } else { Err(Unsupported::Spi) }
}

/// What the Settings row draws.
#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "camelCase")]
pub struct RefreshRate {
    /// The stored pick.
    pub enabled: bool,
    /// Whether this WebKit has the SPI and the key; `false` off the Mac.
    pub available: bool,
}

/// The stored pick, and whether the calling window's WebKit could apply it,
/// asked without changing anything.
#[tauri::command]
pub async fn high_refresh_rate(window: tauri::WebviewWindow) -> RefreshRate {
    RefreshRate { enabled: crate::settings::read().await.high_refresh_rate, available: probe(&window).await }
}

/// Holds a store and its apply together, so two quick calls cannot leave the
/// file saying one pick and the webview the other.
static SETTING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Stores the pick and applies it to the calling window, where it takes at the
/// next load. Answers whether this WebKit can do it: `false` off the Mac and on
/// a WebKit without the SPI or the key, which stays at 60 Hz. An error is the
/// setting failing to save.
#[tauri::command]
pub async fn set_high_refresh_rate(window: tauri::WebviewWindow, enabled: bool) -> Result<bool, String> {
    let _held = SETTING.lock().await;
    crate::settings::update(|s| s.high_refresh_rate = enabled).await.map_err(|e| e.to_string())?;
    Ok(set(&window, enabled).await)
}

/// Lifts the cap on the main window at launch where the setting asks, and
/// reloads it so the page on screen is one that read the change.
///
/// The first page is already loading here: Tauri builds config windows and wry
/// calls `loadRequest` before `setup`. The reload is what makes the page on
/// screen one that read the cap off: setting a `WKPreferences` feature pushes
/// it to the page's web process straight away, and the reload goes after it
/// down the same ordered connection. Measured: a reload after flipping the
/// feature always ran at 120 fps.
///
/// It all happens before `setup` returns, which is what keeps the first page
/// from acting before it is thrown away: it can take a one-shot deep link or
/// invite and lose it to the reload. `setup` runs on the main thread, where
/// tauri-runtime-wry runs `with_webview` inline rather than posting it, and the
/// page's IPC is answered on that same thread, so no `invoke` from the first
/// page is handled before the reload is sent. Hence a blocking read, done on a
/// scoped thread by [`block_outside_runtime`], rather than a spawned task.
/// Readers who left the switch off pay one small file read.
pub fn apply_at_launch(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    {
        use tauri::Manager;
        let Some(window) = app.get_webview_window("main") else { return };
        if !block_outside_runtime(crate::settings::read()).high_refresh_rate {
            return;
        }
        // SAFETY: inline on the main thread with the live WKWebView, as above.
        let _ = window.with_webview(|webview| unsafe {
            apply_now(webview.inner().cast(), true, true);
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// Waits for `future` from synchronous code that may sit inside a Tokio
/// runtime. `setup` does: `main.rs` calls `run()` from `#[tokio::main]`, and a
/// `block_on` there panics with "Cannot start a runtime from within a runtime".
/// A scoped thread has no runtime context, so it can block for the caller.
#[cfg(any(target_os = "macos", test))]
fn block_outside_runtime<T: Send>(future: impl std::future::Future<Output = T> + Send) -> T {
    std::thread::scope(|s| s.spawn(|| tauri::async_runtime::block_on(future)).join())
        .unwrap_or_else(|panic| std::panic::resume_unwind(panic))
}

/// Runs `f` on the main thread with the window's WKWebView and waits for it.
#[cfg(target_os = "macos")]
async fn on_webview<R: Send + 'static>(
    window: &tauri::WebviewWindow,
    f: impl FnOnce(*mut objc2::runtime::AnyObject) -> R + Send + 'static,
) -> Option<R> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    window.with_webview(move |webview| {
        let _ = tx.send(f(webview.inner().cast()));
    }).ok()?;
    rx.await.ok()
}

#[cfg(target_os = "macos")]
async fn probe(window: &tauri::WebviewWindow) -> bool {
    // SAFETY: `on_webview` hands over the live WKWebView on the main thread,
    // and `WebKit::new` checks every selector before sending it.
    on_webview(window, |wk| unsafe { macos::WebKit::new(wk) }.is_some_and(|w| find(&w).is_ok())).await == Some(true)
}

#[cfg(target_os = "macos")]
async fn set(window: &tauri::WebviewWindow, enabled: bool) -> bool {
    // SAFETY: as in `probe`.
    on_webview(window, move |wk| unsafe { apply_now(wk, enabled, false) }).await == Some(true)
}

/// Sets the cap on `webview`, reloads it after where asked, and logs either
/// way. Answers whether it took.
///
/// # Safety
/// `webview` must be a live WKWebView, on the main thread.
#[cfg(target_os = "macos")]
unsafe fn apply_now(webview: *mut objc2::runtime::AnyObject, enabled: bool, reload: bool) -> bool {
    let result = macos::WebKit::new(webview).ok_or(Unsupported::Spi).and_then(|mut w| apply(&mut w, enabled));
    match result {
        Ok(()) => {
            if reload {
                macos::reload(webview);
            }
            eprintln!("refresh rate: {} Hz", if enabled { 120 } else { 60 });
            true
        }
        Err(why) => {
            eprintln!("refresh rate: staying at 60 Hz, WebKit has no {}", match why {
                Unsupported::Spi => "WKPreferences feature SPI",
                Unsupported::Key => CAP_KEY,
            });
            false
        }
    }
}

#[cfg(not(target_os = "macos"))]
async fn probe(_: &tauri::WebviewWindow) -> bool {
    false
}

#[cfg(not(target_os = "macos"))]
async fn set(_: &tauri::WebviewWindow, _: bool) -> bool {
    false
}

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::CStr;

    use objc2::runtime::{AnyClass, AnyObject, Bool, Sel};
    use objc2::{msg_send, sel};

    /// A WKWebView's preferences and WebKit's feature list, both checked to
    /// answer every selector [`super::Features`] sends.
    pub struct WebKit {
        prefs: *mut AnyObject,
        features: *mut AnyObject,
    }

    /// Reloads the page, where the WKWebView answers `reload`.
    ///
    /// # Safety
    /// `webview` must be a live WKWebView, on the main thread.
    pub unsafe fn reload(webview: *mut AnyObject) {
        if responds(webview, sel!(reload)) {
            let _: *mut AnyObject = msg_send![webview, reload];
        }
    }

    unsafe fn responds(object: *const AnyObject, sel: Sel) -> bool {
        !object.is_null() && {
            let yes: Bool = msg_send![object, respondsToSelector: sel];
            yes.as_bool()
        }
    }

    impl WebKit {
        /// `None` where any piece of the SPI is missing.
        ///
        /// # Safety
        /// `webview` must be a live WKWebView, on the main thread.
        pub unsafe fn new(webview: *mut AnyObject) -> Option<Self> {
            let class = AnyClass::get(c"WKPreferences")?;
            let class: *const AnyObject = (class as *const AnyClass).cast();
            if !responds(webview, sel!(configuration)) || !responds(class, sel!(_features)) {
                return None;
            }
            let config: *mut AnyObject = msg_send![webview, configuration];
            if !responds(config, sel!(preferences)) {
                return None;
            }
            let prefs: *mut AnyObject = msg_send![config, preferences];
            if !responds(prefs, sel!(_setEnabled:forFeature:)) {
                return None;
            }
            let features: *mut AnyObject = msg_send![class, _features];
            if !responds(features, sel!(count)) || !responds(features, sel!(objectAtIndex:)) {
                return None;
            }
            Some(Self { prefs, features })
        }
    }

    impl super::Features for WebKit {
        fn keys(&self) -> Option<Vec<Option<String>>> {
            // SAFETY: `new` checked `count` and `objectAtIndex:`; each feature
            // and its key are checked before they are read.
            unsafe {
                let count: usize = msg_send![self.features, count];
                Some(
                    (0..count)
                        .map(|i| {
                            let feature: *mut AnyObject = msg_send![self.features, objectAtIndex: i];
                            if !responds(feature, sel!(key)) {
                                return None;
                            }
                            let key: *mut AnyObject = msg_send![feature, key];
                            if !responds(key, sel!(UTF8String)) {
                                return None;
                            }
                            let utf8: *const std::ffi::c_char = msg_send![key, UTF8String];
                            (!utf8.is_null()).then(|| CStr::from_ptr(utf8).to_string_lossy().into_owned())
                        })
                        .collect(),
                )
            }
        }

        fn set(&mut self, index: usize, enabled: bool) -> bool {
            // SAFETY: `new` checked the setter; `index` came from `keys`.
            unsafe {
                let feature: *mut AnyObject = msg_send![self.features, objectAtIndex: index];
                let _: () = msg_send![self.prefs, _setEnabled: Bool::new(enabled), forFeature: feature];
            }
            true
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A WebKit as found: `keys` `None` is the SPI missing.
    struct Fake {
        keys: Option<Vec<Option<String>>>,
        setter: bool,
        set: Vec<(usize, bool)>,
    }

    impl Fake {
        fn new(keys: Option<&[&str]>) -> Self {
            Self {
                keys: keys.map(|k| k.iter().map(|k| Some(k.to_string())).collect()),
                setter: true,
                set: Vec::new(),
            }
        }
    }

    impl Features for Fake {
        fn keys(&self) -> Option<Vec<Option<String>>> {
            self.keys.clone()
        }
        fn set(&mut self, index: usize, enabled: bool) -> bool {
            self.set.push((index, enabled));
            self.setter
        }
    }

    #[test]
    fn turns_the_cap_off_for_120_and_on_for_60() {
        let mut wk = Fake::new(Some(&["WebGPUEnabled", CAP_KEY]));
        assert_eq!(apply(&mut wk, true), Ok(()));
        assert_eq!(apply(&mut wk, false), Ok(()));
        assert_eq!(wk.set, [(1, false), (1, true)]);
    }

    #[test]
    fn a_webkit_without_the_spi_stays_at_60() {
        let mut wk = Fake::new(None);
        assert_eq!(apply(&mut wk, true), Err(Unsupported::Spi));
        assert!(wk.set.is_empty());
    }

    #[test]
    fn a_webkit_without_the_key_stays_at_60() {
        let mut wk = Fake::new(Some(&["WebGPUEnabled", "PreferPageRenderingUpdatesNear60FPS"]));
        wk.keys.as_mut().unwrap().push(None);
        assert_eq!(apply(&mut wk, true), Err(Unsupported::Key));
        assert!(wk.set.is_empty());
    }

    #[test]
    fn the_dry_run_finds_the_cap_and_sets_nothing() {
        let wk = Fake::new(Some(&["WebGPUEnabled", CAP_KEY]));
        assert_eq!(find(&wk), Ok(1));
        assert_eq!(find(&Fake::new(Some(&["WebGPUEnabled"]))), Err(Unsupported::Key));
        assert_eq!(find(&Fake::new(None)), Err(Unsupported::Spi));
        assert!(wk.set.is_empty());
    }

    /// `setup` runs inside `main.rs`'s `#[tokio::main]`, which is what this
    /// test's runtime stands in for.
    #[tokio::test(flavor = "multi_thread")]
    async fn the_launch_read_blocks_from_inside_a_runtime() {
        assert_eq!(block_outside_runtime(async { 120 }), 120);
    }

    /// The panic `block_outside_runtime` exists to avoid.
    #[tokio::test(flavor = "multi_thread")]
    #[should_panic(expected = "runtime")]
    async fn a_plain_block_on_there_panics() {
        tauri::async_runtime::block_on(async {});
    }

    #[test]
    fn a_missing_setter_is_reported() {
        let mut wk = Fake::new(Some(&[CAP_KEY]));
        wk.setter = false;
        assert_eq!(apply(&mut wk, true), Err(Unsupported::Spi));
    }
}
