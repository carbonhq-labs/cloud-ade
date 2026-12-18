//! `carbon://session/<id>` opens that thread (#4). Pull requests link here
//! through carbonhq.sh, since GitHub strips custom schemes from a link.
//!
//! macOS hands the link to the app as `RunEvent::Opened`, once `Info.plist`
//! names the scheme. On a cold launch that event lands before the webview
//! listens, so the id waits in [`OPENED`] until the frontend takes it.

use std::sync::Mutex;

use tauri::{AppHandle, Emitter};

static INVITE: Mutex<Option<String>> = Mutex::new(None);
static OPENED: Mutex<Option<String>> = Mutex::new(None);

/// The session a link names, or `None` for any other link. Ids are UUIDs, and
/// anything else is refused rather than passed on to a lookup.
pub fn linked_session(url: &str) -> Option<String> {
    let rest = url.strip_prefix("carbon://session/")?;
    let id = rest.split(['?', '#', '/']).next()?;
    let valid = (8..=64).contains(&id.len()) && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    valid.then(|| id.to_owned())
}

fn linked_invite(url: &str) -> Option<&str> {
    let code = url.strip_prefix("carbon://invite/")?;
    (code.len() == 43 && code.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_')))
        .then_some(code)
}

/// Raise the window for the newest recognized link, keeping invitation secrets out of events.
pub fn open(app: &AppHandle, urls: &[String]) {
    for url in urls.iter().rev() {
        if let Some(code) = linked_invite(url) {
            *INVITE.lock().unwrap_or_else(|e| e.into_inner()) = Some(code.to_owned());
            crate::notifications::raise_window(app);
            let _ = app.emit("invitation_opened", ());
            return;
        }
        if let Some(id) = linked_session(url) {
            *OPENED.lock().unwrap_or_else(|e| e.into_inner()) = Some(id.clone());
            crate::notifications::activate(app, &id);
            return;
        }
    }
}

/// Keep a cold-start invitation until the webview is listening.
#[tauri::command]
pub fn take_opened_invite() -> Option<String> {
    INVITE.lock().unwrap_or_else(|e| e.into_inner()).take()
}

/// The session a link opened before the frontend was listening, once.
#[tauri::command]
pub fn take_opened_session() -> Option<String> {
    OPENED.lock().unwrap_or_else(|e| e.into_inner()).take()
}

#[cfg(test)]
mod tests {
    use super::{linked_invite, linked_session};

    #[test]
    fn only_a_single_invite_token_passes() {
        let token = format!("{}-_", "a".repeat(41));
        let link = format!("carbon://invite/{token}");
        assert_eq!(linked_invite(&link), Some(token.as_str()));
        assert_eq!(linked_invite(&format!("{link}?redirect=elsewhere")), None);
        assert_eq!(linked_invite("carbon://invite/short"), None);
        assert_eq!(linked_invite(&format!("carbon://session/{token}")), None);
    }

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
