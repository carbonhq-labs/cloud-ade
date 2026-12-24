//! What an extension may do, in the words its prompt and Settings use.

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Access {
    /// Site names it reads and changes, `*` for all of them.
    sites: Vec<String>,
    can: Vec<String>,
    /// Chrome would let it reach only a page its button was pressed on.
    #[serde(default)]
    pressed: bool,
}

const EVERY: &str = "*";

impl Access {
    pub fn of(manifest: &Value) -> Self {
        let strings = |value: &Value| -> Vec<String> {
            value.as_array().into_iter().flatten().filter_map(|v| v.as_str().map(str::to_owned)).collect()
        };
        let mut patterns = strings(&manifest["host_permissions"]);
        for script in manifest["content_scripts"].as_array().into_iter().flatten() {
            patterns.extend(strings(&script["matches"]));
        }
        let mut access = Self::default();
        for pattern in patterns {
            match site(&pattern) {
                Some(site) if !access.sites.contains(&site) => access.sites.push(site),
                None if pattern.starts_with("file:") => access.add("Read files you open in the browser"),
                _ => {}
            }
        }
        if access.sites.iter().any(|s| s == EVERY) {
            access.sites = vec![EVERY.into()];
        }
        access.sites.sort();
        // `activeTab`: Chromium gives it for a press of a button Carbon's
        // toolbar does not have, so `fit` asks for every site instead.
        access.pressed = needs_every_site(manifest);
        if access.pressed {
            access.sites = vec![EVERY.into()];
        }
        for permission in strings(&manifest["permissions"]) {
            if let Some(line) = sentence(&permission) {
                access.add(line);
            }
        }
        access
    }

    fn add(&mut self, line: &str) {
        if !self.can.iter().any(|l| l == line) {
            self.can.push(line.into());
        }
    }

    /// One line a thing, the widest first.
    pub fn lines(&self) -> Vec<String> {
        let sites = match self.sites.as_slice() {
            [] => None,
            [_] if self.pressed => {
                Some("Read and change everything on every website. Chrome allows it only where you press its button, which Carbon can’t do yet".to_owned())
            }
            [every] if every == EVERY => Some("Read and change everything on every website".to_owned()),
            [one] => Some(format!("Read and change everything on {one}")),
            [first, second] => Some(format!("Read and change everything on {first} and {second}")),
            [first, second, rest @ ..] => Some(format!("Read and change everything on {first}, {second} and {} more", rest.len())),
        };
        sites.into_iter().chain(self.can.iter().cloned()).collect()
    }

    /// Whether it asks for anything `old` did not have.
    pub fn grew_from(&self, old: &Self) -> bool {
        let covered = |site: &String| {
            old.sites.iter().any(|had| had == EVERY || had == site || site.strip_suffix(had.as_str()).is_some_and(|rest| rest.ends_with('.')))
        };
        !self.sites.iter().all(covered) || !self.can.iter().all(|line| old.can.contains(line))
    }
}

/// Whether it lives off `activeTab`, with no right to every site besides.
pub fn needs_every_site(manifest: &Value) -> bool {
    let has = |list: &str, wanted: &dyn Fn(&str) -> bool| manifest[list].as_array().into_iter().flatten().filter_map(Value::as_str).any(wanted);
    has("permissions", &|p| p == "activeTab") && !has("host_permissions", &|p| site(p).as_deref() == Some(EVERY))
}

/// The site a match pattern like `*://*.example.com/*` names.
fn site(pattern: &str) -> Option<String> {
    if pattern == "<all_urls>" {
        return Some(EVERY.into());
    }
    let (scheme, rest) = pattern.split_once("://")?;
    if !["*", "http", "https", "ws", "wss"].contains(&scheme) {
        return None;
    }
    let host = rest.split('/').next()?;
    Some(host.strip_prefix("*.").unwrap_or(host).to_owned()).filter(|h| !h.is_empty())
}

/// None for what every extension has and what touches nothing of the reader's.
fn sentence(permission: &str) -> Option<&'static str> {
    Some(match permission {
        "debugger" => "Take full control of any tab",
        "nativeMessaging" => "Talk to other apps on this Mac",
        "tabs" | "webNavigation" | "topSites" | "favicon" => "See the address and title of your tabs",
        "history" => "Read and change your browsing history",
        "bookmarks" | "readingList" => "Read and change your bookmarks",
        "downloads" | "downloads.open" | "downloads.ui" => "Manage your downloads",
        "clipboardRead" => "Read what you copy",
        "clipboardWrite" => "Change what you copy",
        "geolocation" => "See where you are",
        "desktopCapture" | "tabCapture" | "pageCapture" => "Record what is on a page or your screen",
        "proxy" | "vpnProvider" => "Send your browsing through another server",
        "privacy" | "contentSettings" | "browsingData" => "Change privacy settings and clear browsing data",
        "management" => "Manage your other extensions",
        "notifications" => "Show notifications",
        "declarativeNetRequest" | "declarativeNetRequestWithHostAccess" | "webRequest" | "webRequestBlocking" => {
            "Block or change what pages load"
        }
        "userScripts" => "Run scripts you give it",
        "identity.email" => "See your email address",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn it_says_what_an_extension_reaches() {
        let access = Access::of(&json!({
            "permissions": ["storage", "tabs", "webNavigation", "nativeMessaging"],
            "host_permissions": ["https://api.example.com/*", "chrome://favicon/*"],
            "content_scripts": [{ "matches": ["*://*.example.com/*", "file:///*"] }, { "matches": ["http://b.test/x*"] }],
        }));
        assert_eq!(
            access.lines(),
            [
                "Read and change everything on api.example.com, b.test and 1 more",
                "Read files you open in the browser",
                "See the address and title of your tabs",
                "Talk to other apps on this Mac"
            ]
        );
        for every in ["<all_urls>", "*://*/*", "https://*/*"] {
            let access = Access::of(&json!({ "host_permissions": ["https://a.test/*", every] }));
            assert_eq!(access.lines(), ["Read and change everything on every website"]);
        }
        assert!(Access::of(&json!({ "permissions": ["storage", "alarms"] })).lines().is_empty());
    }

    #[test]
    fn one_that_waits_for_its_button_says_it_does_not_here() {
        let access = Access::of(&json!({ "permissions": ["activeTab", "scripting"], "host_permissions": ["https://a.test/*"] }));
        assert!(access.lines()[0].contains("every website. Chrome allows it only where"), "{:?}", access.lines());
        let every = json!({ "permissions": ["activeTab"], "host_permissions": ["<all_urls>"] });
        assert_eq!(Access::of(&every).lines(), ["Read and change everything on every website"]);
    }

    #[test]
    fn an_update_asking_for_more_is_noticed() {
        let access = |hosts: &[&str], can: &[&str]| Access::of(&json!({ "host_permissions": hosts, "permissions": can }));
        let old = access(&["https://*.example.com/*"], &["tabs"]);
        assert!(!old.grew_from(&old));
        assert!(!access(&["https://mail.example.com/*"], &["storage", "webNavigation"]).grew_from(&old));
        assert!(access(&["https://notexample.com/*"], &[]).grew_from(&old));
        assert!(access(&["<all_urls>"], &[]).grew_from(&old));
        assert!(access(&[], &["debugger"]).grew_from(&old));
        assert!(!access(&["https://a.test/*"], &[]).grew_from(&access(&["<all_urls>"], &[])));
    }
}
