//! Whether Carbon is the active app, the way AppKit means it: `NSApp.isActive`.
//!
//! The window's key status is not that question. Carbon's own open and save
//! panels, its sheets and a detached Web Inspector all take key from the main
//! window while the reader is still in Carbon, so a pause keyed on window focus
//! froze the app under its own dialogs (Board #850). App activation changes
//! only when the reader moves to another app.

/// Emits `app_active_changed` with `true` or `false` each time Carbon becomes
/// or stops being the active app. Called once, from `setup`, on the main thread.
#[cfg(target_os = "macos")]
pub fn watch(app: &tauri::AppHandle) {
    use block2::RcBlock;
    use objc2_app_kit::{NSApplicationDidBecomeActiveNotification, NSApplicationDidResignActiveNotification};
    use objc2_foundation::{NSNotification, NSNotificationCenter, NSOperationQueue};
    use std::ptr::NonNull;
    use tauri::Emitter;

    let center = NSNotificationCenter::defaultCenter();
    let queue = NSOperationQueue::mainQueue();
    // SAFETY: AppKit's own notification names, read on the main thread.
    let names = unsafe { [(NSApplicationDidBecomeActiveNotification, true), (NSApplicationDidResignActiveNotification, false)] };
    for (name, active) in names {
        let app = app.clone();
        let block = RcBlock::new(move |_: NonNull<NSNotification>| {
            let _ = app.emit("app_active_changed", active);
        });
        // SAFETY: the block captures only an `AppHandle`, which is `Send`, and
        // runs on the main queue.
        let observer = unsafe { center.addObserverForName_object_queue_usingBlock(Some(name), None, Some(&queue), &block) };
        // Observed for the app's whole life; the centre holds no strong reference.
        std::mem::forget(observer);
    }
}

/// Whether Carbon is the active app now. `None` where this build cannot say,
/// which the frontend reads as "use window focus".
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn app_active(app: tauri::AppHandle) -> Option<bool> {
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let asked = app.run_on_main_thread(move || {
            let Some(mtm) = objc2::MainThreadMarker::new() else { return };
            let _ = tx.send(objc2_app_kit::NSApplication::sharedApplication(mtm).isActive());
        });
        if asked.is_err() {
            return None;
        }
        rx.await.ok()
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        None
    }
}
