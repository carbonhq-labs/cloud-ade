//! Whether the main webview draws a background, which wry fixes at creation (#87).
//!
//! `transparent: true` leaves the webview drawing nothing behind the page for the
//! app's whole life, even under a theme whose page is opaque. The window itself
//! stays non-opaque on purpose: an opaque NSWindow draws its rim and rounded
//! corners differently (measured: the dark top rim 15 → 5, corner edge alpha
//! 0.11 → 0.01), and every theme must look the same as before.

/// Makes the main webview draw `fill` (sRGB) behind the page, or nothing again
/// with `None`. Follows the theme: only a translucent page needs to see through.
#[tauri::command]
pub fn set_window_fill(window: tauri::WebviewWindow, fill: Option<[u8; 3]>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        window
            .with_webview(move |webview| unsafe { macos::apply(webview.inner(), fill) })
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (window, fill);
    Ok(())
}

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::c_void;

    use objc2::{msg_send, runtime::AnyObject};
    use objc2_app_kit::NSColor;
    use objc2_foundation::{NSNumber, NSString};

    /// Runs on the main thread: `with_webview` dispatches there.
    pub unsafe fn apply(webview: *mut c_void, fill: Option<[u8; 3]>) {
        let Some(webview) = (webview as *const AnyObject).as_ref() else {
            return;
        };
        // The same private KVC key wry turns off for `transparent`.
        let draws = NSNumber::numberWithBool(fill.is_some());
        let _: () = msg_send![webview, setValue: &*draws, forKey: &*NSString::from_str("drawsBackground")];
        // What a drawing webview shows where the page has not painted, white
        // otherwise; nil puts WebKit's own back. macOS 12+, hence the check.
        if msg_send![webview, respondsToSelector: objc2::sel!(setUnderPageBackgroundColor:)] {
            let color = fill.map(|[r, g, b]| {
                NSColor::colorWithSRGBRed_green_blue_alpha(f64::from(r) / 255.0, f64::from(g) / 255.0, f64::from(b) / 255.0, 1.0)
            });
            let under: *const AnyObject = color.as_deref().map_or(std::ptr::null(), |c| (c as *const NSColor).cast());
            let _: () = msg_send![webview, setUnderPageBackgroundColor: under];
        }
    }
}
