use std::io;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use crate::tray::restore;
use tauri::{AppHandle, Manager, WebviewWindow};
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_ALREADY_EXISTS, WAIT_OBJECT_0},
    System::Threading::{CreateEventW, SetEvent, WaitForSingleObject, INFINITE},
    UI::{
        Input::KeyboardAndMouse::{SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VK_LWIN},
        WindowsAndMessaging::GetForegroundWindow,
    },
};

/// A second launch restores the first window and passes it any `carbon://` link.
pub fn claim() -> io::Result<Option<OwnedHandle>> {
    let path =
        crate::orchestration::socket_path().ok_or_else(|| io::Error::other("No Carbon home"))?;
    let suffix = path
        .file_name()
        .ok_or_else(|| io::Error::other("No Carbon instance name"))?;
    let name: Vec<u16> = format!(r"Local\{}-show", suffix.to_string_lossy())
        .encode_utf16()
        .chain([0])
        .collect();
    let raw = unsafe { CreateEventW(std::ptr::null(), 0, 0, name.as_ptr()) };
    if raw.is_null() {
        return Err(io::Error::last_os_error());
    }
    let existing = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
    let event = unsafe { OwnedHandle::from_raw_handle(raw) };
    if !existing {
        return Ok(Some(event));
    }
    crate::app_instance::hand_over()?;
    if unsafe { SetEvent(raw) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(None)
}

/// Drop the native menu bar row Tauri gives every window built without a menu of its own.
/// Ctrl+Q no longer reaches the menu after this, so `QuitDialog` binds it itself.
pub fn hide_menu_bar(window: &WebviewWindow) {
    if let Err(e) = window.hide_menu() {
        eprintln!("[menu] could not hide the menu bar on {}: {e}", window.label());
    }
}

/// Opens Windows 11's snap layouts, as hovering a native maximize button would.
/// The window draws its own buttons, so the hover asks through Win+Z instead.
#[tauri::command]
pub fn show_snap_layouts(window: WebviewWindow) -> Result<(), String> {
    const VK_Z: u16 = 0x5A;
    let hwnd = window.hwnd().map_err(|e| e.to_string())?;
    // Win+Z acts on whichever window is in front, so a hover over Carbon in the
    // background must send nothing.
    if unsafe { GetForegroundWindow() } != hwnd.0.cast() {
        return Ok(());
    }
    let key = |vk: u16, up: bool| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT { wVk: vk, wScan: 0, dwFlags: if up { KEYEVENTF_KEYUP } else { 0 }, time: 0, dwExtraInfo: 0 },
        },
    };
    let inputs = [key(VK_LWIN, false), key(VK_Z, false), key(VK_Z, true), key(VK_LWIN, true)];
    let sent = unsafe { SendInput(inputs.len() as u32, inputs.as_ptr(), std::mem::size_of::<INPUT>() as i32) };
    if sent as usize != inputs.len() {
        return Err("Windows did not take the snap layouts shortcut".into());
    }
    Ok(())
}

/// Keep a way back to Carbon when the main window is hidden.
pub fn install(app: &AppHandle, event: OwnedHandle) -> anyhow::Result<()> {
    if let Some(window) = app.get_webview_window("main") {
        hide_menu_bar(&window);
    }
    crate::tray::install(app)?;
    let handle = app.clone();
    std::thread::Builder::new()
        .name("carbon-activate".into())
        .spawn(move || {
            while unsafe { WaitForSingleObject(event.as_raw_handle(), INFINITE) } == WAIT_OBJECT_0 {
                crate::app_instance::woken(&handle);
            }
        })?;
    Ok(())
}
