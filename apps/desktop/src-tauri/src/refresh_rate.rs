//! 120 Hz rendering in the Mac's WKWebView (#839).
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

/// WebKit's name for the cap. Turning the feature *off* is what lifts it.
const CAP_KEY: &str = "PreferPageRenderingUpdatesNear60FPSEnabled";

/// Forces 120 Hz on at launch whatever the stored setting says, for measuring
/// without touching the reader's settings.
const ENV: &str = "CARBON_HIGH_REFRESH_RATE";

/// Why the cap could not be moved.
#[derive(Debug, PartialEq, Eq)]
enum Unsupported {
    /// `WKPreferences` lacks `_features` or `_setEnabled:forFeature:`.
    Spi,
    /// This WebKit has no feature under [`CAP_KEY`].
    Key,
}

/// The two calls the SPI is made of, apart from Objective-C so the lookup can
/// be tested without a webview.
trait Features {
    /// Every feature key in order, or `None` where the SPI is missing.
    fn keys(&self) -> Option<Vec<Option<String>>>;
    /// Sets the feature at `index`; `false` where the setter is missing.
    fn set(&mut self, index: usize, enabled: bool) -> bool;
}

/// Lifts the cap for `high` and restores it otherwise.
fn apply(features: &mut impl Features, high: bool) -> Result<(), Unsupported> {
    let keys = features.keys().ok_or(Unsupported::Spi)?;
    let index = keys.iter().position(|k| k.as_deref() == Some(CAP_KEY)).ok_or(Unsupported::Key)?;
    // The feature is the cap, so 120 Hz is the feature off.
    if features.set(index, !high) { Ok(()) } else { Err(Unsupported::Spi) }
}

/// The stored pick, for the Settings switch.
#[tauri::command]
pub async fn high_refresh_rate() -> bool {
    crate::settings::read().await.high_refresh_rate
}

/// Stores the pick and applies it to the calling window, where it takes at the
/// next load. Answers whether this WebKit can do it: `false` off the Mac and on
/// a WebKit without the SPI or the key, which stays at 60 Hz.
#[tauri::command]
pub async fn set_high_refresh_rate(window: tauri::WebviewWindow, enabled: bool) -> Result<bool, String> {
    crate::settings::update(|s| s.high_refresh_rate = enabled).await.map_err(|e| e.to_string())?;
    Ok(set(&window, enabled).await)
}

/// Lifts the cap on the main window at launch where the setting or [`ENV`]
/// asks, early enough for the first page load to take it.
pub fn apply_at_launch(app: &tauri::AppHandle) {
    use tauri::Manager;
    let Some(window) = app.get_webview_window("main") else { return };
    let forced = std::env::var(ENV).as_deref() == Ok("1");
    tauri::async_runtime::spawn(async move {
        if forced || crate::settings::read().await.high_refresh_rate {
            set(&window, true).await;
        }
    });
}

#[cfg(target_os = "macos")]
async fn set(window: &tauri::WebviewWindow, enabled: bool) -> bool {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let sent = window.with_webview(move |webview| {
        // SAFETY: `with_webview` runs this on the main thread with the live
        // WKWebView, and `WebKit::new` checks every selector before sending it.
        let result = unsafe { macos::WebKit::new(webview.inner().cast()) }
            .ok_or(Unsupported::Spi)
            .and_then(|mut wk| apply(&mut wk, enabled));
        let _ = tx.send(result);
    });
    let result = match sent {
        Ok(()) => rx.await.unwrap_or(Err(Unsupported::Spi)),
        Err(_) => Err(Unsupported::Spi),
    };
    match result {
        Ok(()) => {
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
    fn a_missing_setter_is_reported() {
        let mut wk = Fake::new(Some(&[CAP_KEY]));
        wk.setter = false;
        assert_eq!(apply(&mut wk, true), Err(Unsupported::Spi));
    }
}
