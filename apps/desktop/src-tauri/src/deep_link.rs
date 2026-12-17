//! `carbon://session/<id>` opens that thread (#4). Pull requests link here
//! through carbonhq.sh, since GitHub strips custom schemes from a link.
//!
//! macOS hands the link to the app as `RunEvent::Opened`, once `Info.plist`
//! names the scheme. On a cold launch that event lands before the webview
//! listens, so the id waits in [`OPENED`] until the frontend takes it.

use std::sync::Mutex;

use tauri::AppHandle;

static OPENED: Mutex<Option<String>> = Mutex::new(None);

/// The session a link names, or `None` for any other link. Ids are UUIDs, and
/// anything else is refused rather than passed on to a lookup.
pub fn linked_session(url: &str) -> Option<String> {
    let rest = url.strip_prefix("carbon://session/")?;
    let id = rest.split(['?', '#', '/']).next()?;
    let valid = (8..=64).contains(&id.len()) && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    valid.then(|| id.to_owned())
}

/// Raises the window and selects the session the newest link names.
pub fn open(app: &AppHandle, urls: &[String]) {
    let Some(id) = urls.iter().rev().find_map(|u| linked_session(u)) else { return };
    *OPENED.lock().unwrap_or_else(|e| e.into_inner()) = Some(id.clone());
    crate::notifications::activate(app, &id);
}

/// The session a link opened before the frontend was listening, once.
#[tauri::command]
pub fn take_opened_session() -> Option<String> {
    OPENED.lock().unwrap_or_else(|e| e.into_inner()).take()
}

#[cfg(test)]
mod tests {
    use super::linked_session;

    #[test]
    fn a_session_link_names_its_id_and_nothing_else_passes() {
        let id = "0193f2a4-7b1c-7d3e-9f00-123456789abc";
        assert_eq!(linked_session(&format!("carbon://session/{id}")).as_deref(), Some(id));
        assert_eq!(linked_session(&format!("carbon://session/{id}/?from=pr")).as_deref(), Some(id));
        assert_eq!(linked_session("carbon://session/../../etc"), None);
        assert_eq!(linked_session("carbon://settings/git"), None);
        assert_eq!(linked_session(&format!("https://carbonhq.sh/open/session/{id}")), None);
    }
}
