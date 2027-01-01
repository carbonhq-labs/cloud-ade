//! The notification-area icon on Windows and Linux: the way back to a hidden
//! window, and the thread count the Mac shows in its menu bar.

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager,
};

const ID: &str = "carbon-tray";

/// Shows, unminimizes and focuses the main window.
pub fn restore(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Builds the icon with Open and Quit. Linux loads AppIndicator at runtime and
/// panics when the library is missing, so a desktop without it runs trayless.
pub fn install(app: &AppHandle) -> anyhow::Result<()> {
    #[cfg(target_os = "linux")]
    if !appindicator_present() {
        anyhow::bail!("no AppIndicator library, so no system tray");
    }
    let open = MenuItem::with_id(app, "tray-open", "Open Carbon", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "tray-quit", "Quit Carbon…", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    app.manage(TrayLabels { open, quit });
    let icon = app
        .default_window_icon()
        .ok_or_else(|| anyhow::anyhow!("Missing Carbon icon"))?
        .clone();
    let build = || {
        TrayIconBuilder::with_id(ID)
            .icon(icon)
            .tooltip("Carbon")
            .menu(&menu)
            .show_menu_on_left_click(false)
            .on_menu_event(|app, event| {
                if event.id() == "tray-open" || event.id() == "tray-quit" {
                    restore(app);
                    if event.id() == "tray-quit" {
                        crate::quit::request(app);
                    }
                }
            })
            // Windows only: AppIndicator reports no clicks, so Linux opens through the menu.
            .on_tray_icon_event(|icon, event| {
                if matches!(
                    event,
                    TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }
                ) {
                    restore(icon.app_handle());
                }
            })
            .build(app)
    };
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(build)) {
        Ok(tray) => tray.map(|_| ()).map_err(Into::into),
        Err(_) => anyhow::bail!("no system tray on this desktop"),
    }
}

/// The names libappindicator-sys tries, asked first so a missing one is not a reported panic.
#[cfg(target_os = "linux")]
fn appindicator_present() -> bool {
    [c"libayatana-appindicator3.so.1", c"libappindicator3.so.1"].iter().any(|name| {
        let handle = unsafe { libc::dlopen(name.as_ptr(), libc::RTLD_LAZY) };
        !handle.is_null() && unsafe { libc::dlclose(handle) } == 0
    })
}

/// Settings' "Show in menu bar" off the Mac: hides the icon or carries the
/// count, as a label beside it on Linux and in its tooltip on Windows, which
/// draws no text in the notification area.
#[tauri::command]
pub fn set_menu_bar(app: AppHandle, visible: bool, count: Option<u32>) -> Result<(), String> {
    let Some(tray) = app.tray_by_id(ID) else {
        return Err("This desktop has no system tray.".into());
    };
    tray.set_visible(visible).map_err(|e| e.to_string())?;
    #[cfg(target_os = "linux")]
    tray.set_title(count.map(|n| n.to_string())).map_err(|e| e.to_string())?;
    let tooltip = count.map_or_else(|| "Carbon".to_string(), |n| format!("Carbon · {n}"));
    tray.set_tooltip(Some(tooltip)).map_err(|e| e.to_string())
}

/// Whether a hidden window has a way back: Linux desktops without AppIndicator have none.
#[tauri::command]
pub fn has_tray(app: AppHandle) -> bool {
    app.tray_by_id(ID).is_some()
}

struct TrayLabels {
    open: MenuItem<tauri::Wry>,
    quit: MenuItem<tauri::Wry>,
}

/// Linux cannot replace a tray menu once installed, but can rename its items.
pub fn localize(app: &AppHandle, labels: &std::collections::HashMap<String, String>) -> tauri::Result<()> {
    if let Some(items) = app.try_state::<TrayLabels>() {
        items.open.set_text(labels.get("Open Carbon").map_or("Open Carbon", String::as_str))?;
        items.quit.set_text(labels.get("Quit Carbon…").map_or("Quit Carbon…", String::as_str))?;
    }
    Ok(())
}
