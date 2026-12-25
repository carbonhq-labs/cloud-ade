//! What an extension may do, in the words its prompt and Settings use.

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Access {
    /// Site names it reads and changes, `*` for all of them.
    sites: Vec<String>,
    can: Vec<String>,
    /// Chrome would let it reach only a page its button was pressed on.
    #[serde(default)]
    pressed: bool,
    /// The manifest's own words, for telling whether an update asks for more.
    #[serde(default)]
    hosts: Vec<String>,
    #[serde(default, deserialize_with = "scripts")]
    scripts: Vec<Script>,
    #[serde(default)]
    permissions: Vec<String>,
}

/// Where one content script runs, in the manifest's own words. Its exceptions
/// count: a script that drops one reaches a page it did not.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Script {
    matches: Vec<String>,
    exclude_matches: Vec<String>,
    include_globs: Vec<String>,
    exclude_globs: Vec<String>,
    match_about_blank: bool,
    match_origin_as_fallback: bool,
    all_frames: bool,
}

/// An early build kept a script's sites alone. What it left out is not known,
/// so those are dropped and the next update that has one waits for a yes.
fn scripts<'de, D: Deserializer<'de>>(from: D) -> Result<Vec<Script>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Kept {
        Whole(Script),
        Site(#[allow(dead_code)] String),
    }
    let kept = Vec::<Kept>::deserialize(from)?;
    Ok(kept.into_iter().filter_map(|k| if let Kept::Whole(script) = k { Some(script) } else { None }).collect())
}

impl Script {
    /// Whether this one ran wherever `wanted` does at a site it `matches`.
    /// What can't be told apart word for word counts as no.
    fn takes_in(&self, wanted: &Self) -> bool {
        let kept = |mine: &[String], theirs: &[String]| mine.iter().all(|p| theirs.contains(p));
        kept(&self.exclude_matches, &wanted.exclude_matches)
            && kept(&self.exclude_globs, &wanted.exclude_globs)
            && (self.include_globs.is_empty() || (!wanted.include_globs.is_empty() && kept(&wanted.include_globs, &self.include_globs)))
            && (self.match_about_blank || !wanted.match_about_blank)
            && (self.match_origin_as_fallback || !wanted.match_origin_as_fallback)
            && (self.all_frames || !wanted.all_frames)
    }
}

const EVERY: &str = "*";

impl Access {
    pub fn of(manifest: &Value) -> Self {
        let strings = |value: &Value| -> Vec<String> {
            value.as_array().into_iter().flatten().filter_map(|v| v.as_str().map(str::to_owned)).collect()
        };
        let mut access = Self {
            hosts: strings(&manifest["host_permissions"]),
            scripts: manifest["content_scripts"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|script| {
                    let (list, on) = (|key: &str| strings(&script[key]), |key: &str| script[key] == true);
                    Script {
                        matches: list("matches"),
                        exclude_matches: list("exclude_matches"),
                        include_globs: list("include_globs"),
                        exclude_globs: list("exclude_globs"),
                        match_about_blank: on("match_about_blank"),
                        match_origin_as_fallback: on("match_origin_as_fallback"),
                        all_frames: on("all_frames"),
                    }
                })
                .collect(),
            permissions: strings(&manifest["permissions"]),
            ..Self::default()
        };
        for pattern in access.hosts.iter().chain(access.scripts.iter().flat_map(|s| &s.matches)).cloned().collect::<Vec<_>>() {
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
            access.hosts.push("<all_urls>".into());
        }
        for permission in access.permissions.clone() {
            match sentence(&permission) {
                Some(line) => access.add(line),
                None if HARMLESS.contains(&permission.as_str()) || QUIET.contains(&permission.as_str()) => {}
                // Better said badly than not at all.
                None => access.add(&format!("Use Chrome’s “{permission}” feature")),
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

    /// Whether it asks for anything `old` did not have. Judged on what the
    /// manifest says and never on the lines above, which fold a lot into one.
    pub fn grew_from(&self, old: &Self) -> bool {
        let within = |pattern: &String, had: &[String]| had.iter().any(|had| covers(had, pattern));
        // A right to a site takes in running a script on it, and not the other
        // way round.
        let ran = |script: &Script, at: &String| within(at, &old.hosts) || old.scripts.iter().any(|had| within(at, &had.matches) && had.takes_in(script));
        !self.hosts.iter().all(|p| within(p, &old.hosts))
            || !self.scripts.iter().all(|script| script.matches.iter().all(|p| ran(script, p)))
            || !self.permissions.iter().all(|p| old.permissions.contains(p) || HARMLESS.contains(&p.as_str()))
    }
}

/// Whether match pattern `had` takes in everything `wanted` does.
fn covers(had: &str, wanted: &str) -> bool {
    if had == wanted {
        return true;
    }
    // Alone among them it also allows picturing any tab.
    if wanted == "<all_urls>" {
        return false;
    }
    let parts = |pattern: &str| -> Option<(String, String, String)> {
        let (scheme, rest) = if pattern == "<all_urls>" { ("*", "*/*") } else { pattern.split_once("://")? };
        let (host, path) = rest.split_once('/')?;
        Some((scheme.to_owned(), host.to_lowercase(), path.to_owned()))
    };
    let (Some(had), Some(wanted)) = (parts(had), parts(wanted)) else { return false };
    let scheme = had.0 == wanted.0 || (had.0 == "*" && ["http", "https", "ws", "wss"].contains(&wanted.0.as_str()));
    let host = had.1 == "*" || had.1 == wanted.1 || had.1.strip_prefix("*.").is_some_and(|base| {
        let host = wanted.1.strip_prefix("*.").unwrap_or(&wanted.1);
        host == base || host.strip_suffix(base).is_some_and(|rest| rest.ends_with('.'))
    });
    let path = had.2 == wanted.2 || had.2.strip_suffix('*').is_some_and(|start| !start.contains('*') && wanted.2.starts_with(start));
    scheme && host && path
}

/// What an update may start using unasked: none of it reaches the reader's
/// pages, data or Mac.
const HARMLESS: [&str; 13] = [
    "activeTab", "alarms", "contextMenus", "declarativeContent", "fontSettings", "gcm", "idle", "offscreen", "scripting", "sidePanel",
    "storage", "tts", "unlimitedStorage",
];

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

/// Reaches a little, and Chrome asks nothing for it either. An update that
/// starts using one still waits for a yes.
const QUIET: [&str; 13] = [
    "commands", "declarativeNetRequestFeedback", "dns", "identity", "power", "processes", "search", "sessions", "system.cpu",
    "system.display", "system.memory", "system.storage", "tabGroups",
];

/// None for what every extension has and what touches nothing of the reader's.
fn sentence(permission: &str) -> Option<&'static str> {
    Some(match permission {
        "cookies" => "Read and change the cookies that keep you signed in, on the sites it can read",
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
        assert_eq!(Access::of(&json!({ "permissions": ["newThing"] })).lines(), ["Use Chrome’s “newThing” feature"]);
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
        assert!(!access(&["https://mail.example.com/a*"], &["storage", "tabs"]).grew_from(&old));
        // The same line on the card, and more behind it.
        assert!(access(&["https://*.example.com/*"], &["tabs", "webNavigation"]).grew_from(&old));
        assert!(access(&["https://*.example.com/*"], &["tabs", "cookies"]).grew_from(&old));
        let one = access(&["https://a.test/x*"], &[]);
        for wider in ["*://a.test/x*", "http://a.test/x*", "https://*.a.test/x*", "https://b.a.test/x*", "https://a.test/*", "file:///*"] {
            assert!(access(&[wider], &[]).grew_from(&one), "{wider}");
        }
        assert!(!access(&["https://a.test/xy"], &[]).grew_from(&one));
        let script = |site: &str| Access::of(&json!({ "content_scripts": [{ "matches": [site] }] }));
        assert!(!script("https://a.test/x*").grew_from(&one) && one.grew_from(&script("https://a.test/x*")));
        assert!(access(&["https://notexample.com/*"], &[]).grew_from(&old));
        assert!(access(&["<all_urls>"], &[]).grew_from(&old));
        assert!(access(&[], &["debugger"]).grew_from(&old));
        assert!(!access(&["https://a.test/*"], &[]).grew_from(&access(&["<all_urls>"], &[])));
        // Every site either way on the card, and pictures of tabs only here.
        assert!(access(&["<all_urls>"], &[]).grew_from(&access(&["*://*/*"], &[])));
        assert!(!access(&["*://*/*"], &[]).grew_from(&access(&["<all_urls>"], &[])));
    }

    #[test]
    fn a_script_that_drops_an_exception_asks_for_more() {
        let script = |rest: Value| {
            let mut script = json!({ "matches": ["https://*.a.test/*"], "exclude_matches": ["https://bank.a.test/*"], "exclude_globs": ["*pay*"], "include_globs": ["*x*", "*y*"] });
            script.as_object_mut().unwrap().extend(rest.as_object().unwrap().clone());
            Access::of(&json!({ "content_scripts": [script] }))
        };
        let old = script(json!({}));
        let grew = [
            json!({ "exclude_matches": [] }), json!({ "exclude_matches": ["https://bank.a.test/x*"] }), json!({ "exclude_globs": [] }),
            json!({ "include_globs": [] }), json!({ "include_globs": ["*x*", "*z*"] }), json!({ "match_about_blank": true }),
            json!({ "match_origin_as_fallback": true }), json!({ "all_frames": true }),
        ];
        for more in grew {
            assert!(script(more.clone()).grew_from(&old), "{more}");
        }
        for less in [json!({}), json!({ "include_globs": ["*x*"] }), json!({ "matches": ["https://b.a.test/*"], "exclude_globs": ["*pay*", "*z*"] })] {
            assert!(!script(less.clone()).grew_from(&old), "{less}");
        }
        assert_eq!(serde_json::from_value::<Access>(serde_json::to_value(&old).unwrap()).unwrap(), old);
        let mut early = serde_json::to_value(&old).unwrap();
        early["scripts"] = json!(["https://*.a.test/*"]);
        let early: Access = serde_json::from_value(early).unwrap();
        assert!(old.grew_from(&early) && early.lines() == old.lines(), "kept by a build that knew less");
        let right = Access::of(&json!({ "host_permissions": ["https://*.a.test/*"] }));
        assert!(!script(json!({ "exclude_matches": [] })).grew_from(&right), "it may run there already");
    }
}
