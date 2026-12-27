//! HTML visuals in chat replies (#306). `carbon artifact render` keeps one per
//! call under `<home>/chat-artifacts/<session>/<id>.json`, and the reply names
//! it by id in a `carbon-artifact` fence. Never rewritten, so a transcript read
//! again later draws what the agent checked. `carbon artifact preview` renders
//! one privately in the canvas renderer's Chromium and keeps nothing.

use anyhow::{bail, ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tokio::fs;

use carbon_proto::{ArtifactRequest, Response, MAX_ARTIFACT_HTML as MAX_HTML};

const MAX_TITLE: usize = 200;
/// Includes JSON escaping and metadata.
const MAX_FILE: u64 = 1 << 20;
const WIDTHS: std::ops::RangeInclusive<u32> = 240..=1600;
/// The fence's language, which the transcript matches.
pub const FENCE: &str = "carbon-artifact";
const CSP: &str = include_str!("../../src/components/chat/artifactPolicy.txt");
const GUARD: &str = include_str!("../../src/components/chat/artifactGuard.js");
const BASE_STYLE: &str = include_str!("../../src/components/chat/artifactBase.css");

/// What `read_chat_artifact` answers.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChatArtifact {
    pub title: String,
    pub html: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stored {
    title: String,
    html: String,
    created: String,
}

/// Answers `carbon artifact`.
pub async fn request(request: ArtifactRequest) -> Result<Response> {
    let data = match request {
        ArtifactRequest::Render { session_id, title, html } => {
            if crate::peer::verified_session(Some(&session_id)).await.is_none() {
                bail!("`carbon artifact render` runs only inside the session whose reply shows it: run it from that session's agent, not a terminal or another session");
            }
            render(&root().await?, &session_id, &title, &html).await?
        }
        ArtifactRequest::Preview { html, width, dark } => preview(&html, width, dark).await?,
    };
    Ok(Response::Artifact { data })
}

/// Keeps `html` for `session_id` and answers the fence its reply carries.
async fn render(root: &Path, session_id: &str, title: &str, html: &str) -> Result<Value> {
    let dir = session_dir(root, session_id)?;
    let title = checked_title(title)?;
    check_html(html)?;
    let id = uuid::Uuid::new_v4().to_string();
    fs::create_dir_all(&dir).await.context("could not create the artifact folder")?;
    let stored = serde_json::to_vec(&Stored { title, html: html.to_string(), created: chrono::Utc::now().to_rfc3339() })?;
    let temp = dir.join(format!(".{id}.tmp"));
    fs::write(&temp, stored).await.context("could not save the artifact")?;
    fs::rename(&temp, dir.join(format!("{id}.json"))).await.context("could not save the artifact")?;
    Ok(json!({ "id": id, "fence": fence(&id), "warnings": warnings(html) }))
}

/// The block a reply includes verbatim: the id alone, so nothing in it can be edited.
pub fn fence(id: &str) -> String {
    format!("```{FENCE}\n{id}\n```")
}

/// One kept artifact, for the transcript to draw. Refuses an id the session does not own.
pub async fn read(session_id: &str, id: &str) -> Result<ChatArtifact> {
    read_in(&root().await?, session_id, id).await
}

async fn read_in(root: &Path, session_id: &str, id: &str) -> Result<ChatArtifact> {
    let parsed = uuid::Uuid::parse_str(id).ok().filter(|u| u.hyphenated().to_string() == id).context("not an artifact id")?;
    let path = session_dir(root, session_id)?.join(format!("{parsed}.json"));
    let meta = fs::symlink_metadata(&path).await.map_err(|_| anyhow::anyhow!("this session has no artifact {id}"))?;
    ensure!(meta.is_file() && meta.len() <= MAX_FILE, "artifact {id} cannot be read");
    let stored: Stored = serde_json::from_slice(&fs::read(&path).await?).with_context(|| format!("artifact {id} is damaged"))?;
    ensure!(stored.html.len() <= MAX_HTML, "artifact {id} is too large");
    Ok(ChatArtifact { title: stored.title, html: stored.html })
}

/// A fork replays the original IDs even after the parent session is deleted.
pub(crate) async fn copy_for_fork(from: &str, to: &str, events: &[crate::events::AgentEvent]) -> Result<()> {
    let mut ids = std::collections::HashSet::new();
    for event in events {
        let crate::events::AgentEventPayload::AssistantText { text, .. } = &event.payload else { continue };
        for (offset, _) in text.match_indices(FENCE) {
            let prefix = text[..offset].trim_end_matches([' ', '\t']);
            if !prefix.ends_with("```") && !prefix.ends_with("~~~") { continue; }
            let tail = &text[offset + FENCE.len()..];
            let Some((_, body)) = tail.split_once('\n') else { continue };
            let Some(token) = body.trim_start_matches([' ', '\t', '\r', '\n', '>']).split_whitespace().next() else { continue };
            if let Ok(id) = uuid::Uuid::parse_str(token) {
                ids.insert(id);
            }
        }
    }
    if ids.is_empty() { return Ok(()); }
    let root = root().await?;
    let parent = session_dir(&root, from)?;
    let fork = session_dir(&root, to)?;
    for id in ids {
        let name = format!("{id}.json");
        let source = parent.join(&name);
        match fs::symlink_metadata(&source).await {
            Ok(meta) if meta.is_file() && meta.len() <= MAX_FILE => {}
            Ok(_) => continue,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error.into()),
        }
        fs::create_dir_all(&fork).await?;
        let mut target = match fs::File::create_new(fork.join(name)).await {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error.into()),
        };
        let mut input = fs::File::open(source).await?;
        tokio::io::copy(&mut input, &mut target).await.context("could not copy the chart into the fork")?;
    }
    Ok(())
}

/// Removes a deleted session's artifacts.
pub async fn delete(session_id: &str) -> Result<()> {
    match fs::remove_dir_all(session_dir(&root().await?, session_id)?).await {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e).context("could not delete the session's artifacts"),
        _ => Ok(()),
    }
}

async fn root() -> Result<PathBuf> {
    Ok(crate::store::get_home_app_dir().await?.join("chat-artifacts"))
}

fn session_dir(root: &Path, session_id: &str) -> Result<PathBuf> {
    ensure!(is_path_safe(session_id), "not a session id");
    Ok(root.join(session_id))
}

/// A session id becomes a folder name, so it may not climb out of `chat-artifacts`.
fn is_path_safe(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && !id.starts_with('.') && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn checked_title(title: &str) -> Result<String> {
    let title = title.trim();
    ensure!(!title.is_empty(), "give the artifact a title with --title");
    ensure!(title.chars().count() <= MAX_TITLE, "keep the title to {MAX_TITLE} characters");
    ensure!(!title.chars().any(char::is_control), "keep the title to one line");
    Ok(title.to_string())
}

fn check_html(html: &str) -> Result<()> {
    ensure!(!html.trim().is_empty(), "the HTML is empty");
    ensure!(html.len() <= MAX_HTML, "the HTML is {} KiB; an artifact holds at most {} KiB", html.len().div_ceil(1024), MAX_HTML / 1024);
    ensure!(!html.chars().any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t')), "remove binary control characters from the HTML");
    // A standalone line of tildes lengthens both Page fences.
    let longest = html.lines().map(str::trim).filter(|line| line.bytes().all(|b| b == b'~'))
        .map(str::len).max().unwrap_or(0);
    ensure!(html.len() + 2 * (longest.max(2) + 1) + "carbon-html\n\n".len() <= 256 * 1024,
        "shorten the tilde sequence to fit the Page fence");
    Ok(())
}

/// What the page tries to load from outside, which the chat blocks. Words, not a parse: it only
/// has to catch the usual CDN script, stylesheet, font and image.
fn warnings(html: &str) -> Vec<String> {
    let lower = html.to_ascii_lowercase();
    let squeezed: String = lower.chars().filter(|c| !c.is_whitespace()).collect();
    let remote = ["src=\"http", "src='http", "src=http", "src=\"//", "src='//", "url(http", "url(\"http", "url('http", "url(//", "url(\"//", "url('//", "@import\"http", "@import'http", "from\"http", "from'http", "import(\"http", "import('http"];
    let mut found: Vec<String> = Vec::new();
    if remote.iter().any(|needle| squeezed.contains(needle)) {
        found.push("The HTML loads something from the network. Inline scripts and styles, and embed fonts and images as data URLs.".into());
    }
    if lower.contains("<link") && (squeezed.contains("href=\"http") || squeezed.contains("href='http") || squeezed.contains("href=\"//")) {
        found.push("A <link> points at the network, which the chat blocks. Inline the stylesheet in a <style> tag.".into());
    }
    if ["fetch(", "xmlhttprequest", "websocket(", "eventsource("].iter().any(|call| squeezed.contains(call)) {
        found.push("The page asks the network for data, which the chat blocks. Put the data in the HTML.".into());
    }
    found
}

/// Carbon's neutral palette, light or dark, as the chat gives it to an artifact. The PNG's
/// background stands in for the chat behind a transparent page.
fn theme(dark: bool) -> (&'static str, [u8; 3]) {
    if dark {
        (":root{color-scheme:dark;--background:oklch(0.145 0 0);--foreground:oklch(0.985 0 0);--muted-foreground:oklch(0.708 0 0);--border:oklch(1 0 0 / 10%);--primary:oklch(0.922 0 0)}", [10, 10, 10])
    } else {
        (":root{color-scheme:light;--background:oklch(0.965 0 0);--foreground:oklch(0.22 0 0);--muted-foreground:oklch(0.52 0 0);--border:oklch(0 0 0 / 10%);--primary:oklch(0.28 0 0)}", [243, 243, 243])
    }
}

/// The document a preview writes: the policy and theme first, so they hold before any of the
/// artifact's own tags, then a listener that logs what the policy blocked. The artifact's own
/// doctype and `<head>` after this are ignored by the parser, and its head tags still land in head.
fn preview_page(html: &str, dark: bool) -> String {
    let (vars, _) = theme(dark);
    let policy = CSP.trim();
    let source = serde_json::to_string(html).expect("a string serializes").replace('<', "\\u003c");
    format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"{policy}\"><meta http-equiv=\"Content-Security-Policy\" content=\"require-trusted-types-for 'script'; trusted-types default\"><meta http-equiv=\"x-dns-prefetch-control\" content=\"off\"><style>{vars}{BASE_STYLE}</style><script>addEventListener('securitypolicyviolation',e=>console.error('Blocked '+(e.blockedURI||'a request')+' ('+e.effectiveDirective+'). The chat allows no network or outside files.'));addEventListener('error',e=>{{const t=e.target;if(t&&t!==window&&t.tagName)console.error('Could not load <'+t.tagName.toLowerCase()+'> '+(t.src||t.href||''))}},true);({GUARD})(window,{source});</script>"
    )
}

#[cfg(any(feature = "serve", feature = "desktop"))]
async fn preview(html: &str, width: u32, dark: bool) -> Result<Value> {
    check_html(html)?;
    ensure!(WIDTHS.contains(&width), "choose a width from {} to {}", WIDTHS.start(), WIDTHS.end());
    let (_, background) = theme(dark);
    let shot = crate::headless::render_artifact(&preview_page(html, dark), width, background).await.map_err(anyhow::Error::msg)?;
    let console: Vec<Value> = shot.console.into_iter().take(50).map(|(error, text)| {
        let text: String = text.chars().take(500).collect();
        json!({ "level": if error { "error" } else { "log" }, "text": text })
    }).collect();
    Ok(json!({
        "png": shot.png,
        "width": width,
        "height": shot.height,
        "clipped": shot.clipped,
        "maxHeight": crate::headless::ARTIFACT_MAX_HEIGHT,
        "console": console,
        "warnings": warnings(html),
    }))
}

#[cfg(not(any(feature = "serve", feature = "desktop")))]
async fn preview(_html: &str, _width: u32, _dark: bool) -> Result<Value> {
    bail!("Artifact previews need a server with headless rendering")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_id_cannot_climb_out_of_its_folder() {
        assert!(is_path_safe("0195f0a2-1b4a-7579-91f0-b65f269788c7"));
        for bad in ["", "..", "../x", "a/b", ".hidden", "a\\b", "a b", &"a".repeat(129)] {
            assert!(!is_path_safe(bad), "{bad}");
        }
    }

    #[test]
    fn the_fence_holds_the_id_alone() {
        assert_eq!(fence("abc"), "```carbon-artifact\nabc\n```");
    }

    #[test]
    fn titles_and_html_are_bounded() {
        assert_eq!(checked_title("  Revenue  ").unwrap(), "Revenue");
        assert!(checked_title(" ").is_err());
        assert!(checked_title("a\nb").is_err());
        assert!(checked_title(&"é".repeat(MAX_TITLE)).is_ok());
        assert!(checked_title(&"é".repeat(MAX_TITLE + 1)).is_err());
        assert!(check_html("<p>hi</p>").is_ok());
        assert!(check_html("  ").is_err());
        assert!(check_html("a\u{1}b").is_err());
        assert!(check_html("a\t\r\nb").is_ok());
        assert!(check_html(&"~".repeat(MAX_HTML)).is_err());
        assert!(check_html("<p>a\0</p>").is_err());
        assert!(check_html("<p>a\u{1b}[0m</p>").is_err());
        assert!(check_html("<p>a\u{85}</p>").is_err());
        assert!(check_html(&"a".repeat(MAX_HTML)).is_ok());
        assert!(check_html(&"a".repeat(MAX_HTML + 1)).is_err());
    }

    #[test]
    fn remote_loads_are_warned_about_and_inline_ones_are_not() {
        assert!(warnings("<svg><rect fill=\"var(--primary)\"/></svg><a href=\"https://example.com\">x</a>").is_empty());
        assert_eq!(warnings("<script src=\"https://cdn.example.com/chart.js\"></script>").len(), 1);
        assert_eq!(warnings("<link rel=stylesheet href=\"https://fonts.example.com/a.css\">").len(), 1);
        assert_eq!(warnings("<script>fetch('/data.json')</script>").len(), 1);
    }

    #[test]
    fn the_preview_page_puts_policy_and_theme_before_the_artifact() {
        let page = preview_page("<!doctype html><html><head><title>t</title></head><body>x</body></html>", true);
        let policy = page.find("Content-Security-Policy").unwrap();
        let theme = page.find("color-scheme:dark").unwrap();
        let artifact = page.find("\\u003ctitle>").unwrap();
        assert!(page.contains(GUARD));
        assert_eq!(page.matches("</script>").count(), 1);
        assert!(policy < theme && theme < artifact);
        assert!(preview_page("x", false).contains("color-scheme:light"));
    }

    #[tokio::test]
    async fn a_fork_keeps_only_referenced_visuals_after_parent_deletion() {
        use crate::store;
        let parent = uuid::Uuid::new_v4().to_string();
        let fork = uuid::Uuid::new_v4().to_string();
        let dir = root().await.unwrap();
        let chart = render(&dir, &parent, "Chart", "<p>published</p>").await.unwrap();
        let draft = render(&dir, &parent, "Draft", "<p>unused</p>").await.unwrap();
        let event = serde_json::from_value(json!({
            "id": uuid::Uuid::new_v4().to_string(), "sessionId": parent, "seq": 0,
            "harness": "codex", "ts": "",
            "payload": { "type": "assistant_text", "text": chart["fence"] }
        })).unwrap();
        store::append_session_event(&parent, event).await.unwrap();
        store::copy_session_log(&parent, &fork, "/p").await.unwrap();
        delete(&parent).await.unwrap();
        let kept = read(&fork, chart["id"].as_str().unwrap()).await;
        let unused = read(&fork, draft["id"].as_str().unwrap()).await;
        delete(&fork).await.unwrap();
        for id in [&parent, &fork] {
            fs::remove_file(store::get_session_path(id).await.unwrap()).await.unwrap();
        }
        assert_eq!(kept.unwrap().html, "<p>published</p>");
        assert!(unused.is_err());
    }

    #[tokio::test]
    async fn an_artifact_reads_back_only_for_its_own_session() {
        let home = std::env::temp_dir().join(format!("carbon-artifacts-{}", uuid::Uuid::new_v4()));
        let root = home.as_path();
        let session = "0195f0a2-1b4a-7579-91f0-b65f269788c7";
        let saved = render(root, session, "Chart", "<p>hi</p>").await.unwrap();
        let id = saved["id"].as_str().unwrap();
        assert_eq!(saved["fence"], fence(id));
        let read_back = read_in(root, session, id).await.unwrap();
        assert_eq!(read_back, ChatArtifact { title: "Chart".into(), html: "<p>hi</p>".into() });
        assert!(read_in(root, "another-session", id).await.is_err());
        assert!(read_in(root, session, &id.to_uppercase()).await.is_err());
        assert!(read_in(root, session, "../../sessions/index").await.is_err());
        assert!(read_in(root, "..", id).await.is_err());
        let left: Vec<_> = std::fs::read_dir(root.join(session)).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(left, [std::ffi::OsString::from(format!("{id}.json"))]);
        std::fs::remove_dir_all(root).unwrap();
    }
}
