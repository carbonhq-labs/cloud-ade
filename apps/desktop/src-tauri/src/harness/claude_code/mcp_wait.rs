//! Whether a child's first turn waits for its MCP servers.
//!
//! Told nothing, the CLI holds the first turn until every server passed with
//! `--mcp-config` has connected or failed: a median 2.2s with a dozen servers
//! (#422). At `0` they connect behind the turn instead, and the agent waits for
//! one only when it looks for that server's tools (`ToolSearch`). A CLI older
//! than v2.1.274 does not know the variable and waits as before.

use crate::models::Model;
use serde_json::Value;
use std::path::{Path, PathBuf};

const WAIT: &str = "CLAUDE_CODE_MCP_STARTUP_WAIT_MS";

/// A wait the user chose themselves, whatever the value.
const CHOSEN: [&str; 2] = [WAIT, "MCP_CONNECTION_NONBLOCKING"];

/// Set, these can leave the agent without tool search, and so without the wait
/// that stands in for this one.
const NO_TOOL_SEARCH: [&str; 4] = [
    "CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
    "ANTHROPIC_BASE_URL",
];

/// Whether the turn a child is started for needs its servers from the first
/// request: it names one, or nobody is there to notice a tool it missed.
pub fn needs_servers(prompt: &str, mentioned: &[String], unattended: bool) -> bool {
    // An MCP prompt is a command only once its server has listed it, as
    // `/mcp__server__prompt` or `/server:prompt`. A plugin's `/plugin:command`
    // reads the same and waits with it.
    let command = prompt.trim_start().strip_prefix('/').and_then(|rest| rest.split_whitespace().next());
    unattended
        || !mentioned.is_empty()
        || command.is_some_and(|name| name.starts_with("mcp__") || name.contains(':'))
        // `@server:scheme://path`, a resource read as the prompt is.
        || prompt.split_whitespace().any(|word| word.starts_with('@') && word.contains("://"))
}

/// The variable that skips the wait, or `None` where the turn `waits` or the
/// user's own setup says to leave it. `dirs` are where the child starts and
/// where its session lives.
pub async fn child_env(waits: bool, model: &Model, dirs: [&str; 2]) -> Option<(&'static str, &'static str)> {
    if waits {
        return None;
    }
    let (model, dirs) = (model.arg.clone(), dirs.map(PathBuf::from));
    tokio::task::spawn_blocking(move || skip(&model, |name| std::env::var(name).ok(), &settings_files(&dirs)))
        .await
        .ok()?
}

fn skip(model: &str, env: impl Fn(&str) -> Option<String>, files: &[PathBuf]) -> Option<(&'static str, &'static str)> {
    // Claude 3 has no tool search.
    let clear = !model.contains("claude-3") && !keeps_wait(env) && files.iter().all(|file| allows_skip(file));
    clear.then_some((WAIT, "0"))
}

fn keeps_wait(get: impl Fn(&str) -> Option<String>) -> bool {
    let on = |value: String| !matches!(value.trim().to_ascii_lowercase().as_str(), "" | "0" | "false");
    CHOSEN.iter().any(|name| get(name).is_some())
        || NO_TOOL_SEARCH.iter().any(|name| get(name).is_some_and(on))
        // `auto` loads tools upfront below a threshold, so only a plain yes counts.
        || get("ENABLE_TOOL_SEARCH")
            .is_some_and(|value| !matches!(value.trim().to_ascii_lowercase().as_str(), "" | "1" | "true"))
}

/// A file that is there and cannot be read may hold any of these, so it keeps
/// the wait.
fn allows_skip(file: &Path) -> bool {
    let text = match std::fs::read(file) {
        Ok(text) => text,
        Err(error) => return matches!(error.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory),
    };
    let Ok(settings) = serde_json::from_slice::<Value>(&text) else {
        return false;
    };
    let denied = settings
        .pointer("/permissions/deny")
        .and_then(Value::as_array)
        .is_some_and(|rules| rules.iter().any(|rule| rule == "ToolSearch"));
    !denied
        && !keeps_wait(|name| {
            settings["env"].get(name).map(|value| value.as_str().map_or_else(|| value.to_string(), str::to_owned))
        })
}

/// Every settings file the CLI may read for a child in `dirs`. Parent folders
/// are included since it reads the local file at the repository's root, and one
/// it would not have read costs only today's wait.
fn settings_files(dirs: &[PathBuf; 2]) -> Vec<PathBuf> {
    let managed = PathBuf::from(if cfg!(target_os = "macos") {
        "/Library/Application Support/ClaudeCode"
    } else if cfg!(windows) {
        r"C:\Program Files\ClaudeCode"
    } else {
        "/etc/claude-code"
    });
    let mut files = vec![managed.join("managed-settings.json")];
    if let Ok(parts) = std::fs::read_dir(managed.join("managed-settings.d")) {
        files.extend(parts.flatten().map(|part| part.path()).filter(|path| path.extension().is_some_and(|e| e == "json")));
    }
    let config = std::env::var_os("CLAUDE_CONFIG_DIR")
        .filter(|dir| !dir.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::home_dir().map(|home| home.join(".claude")));
    if let Some(config) = config {
        files.extend(["settings.json", "remote-settings.json"].map(|name| config.join(name)));
    }
    for dir in dirs {
        for folder in dir.ancestors().chain(main_checkout(dir).as_deref()) {
            files.extend(["settings.json", "settings.local.json"].map(|name| folder.join(".claude").join(name)));
        }
    }
    files.sort();
    files.dedup();
    files
}

/// The main checkout of a linked worktree, whose local settings the CLI reads.
fn main_checkout(dir: &Path) -> Option<PathBuf> {
    let (folder, pointer) = dir
        .ancestors()
        .find_map(|folder| Some((folder, std::fs::read_to_string(folder.join(".git")).ok()?)))?;
    // `<main>/.git/worktrees/<name>`, relative where git was asked for that.
    let git = folder.join(pointer.trim().strip_prefix("gitdir: ")?);
    git.ancestors().find(|path| path.ends_with(".git"))?.parent().map(Path::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("carbon-mcp-wait-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn asks(prompt: &str) -> bool {
        needs_servers(prompt, &[], false)
    }

    #[test]
    fn only_a_turn_that_names_a_server_or_runs_alone_needs_them() {
        for prompt in ["Fix the login bug", "/review the diff", "cost is $5", "see @src/app.ts and https://x.dev", "", "mcp__linear__x"] {
            assert!(!asks(prompt), "{prompt}");
        }
        for prompt in ["/mcp__github__list_prs", "  /github:pr_review 456", "Read @docs:file://api/auth please"] {
            assert!(asks(prompt), "{prompt}");
        }
        assert!(needs_servers("ask $linear", &["linear".into()], false));
        assert!(needs_servers("Fix the login bug", &[], true));
    }

    #[test]
    fn a_wait_the_user_chose_is_left_alone_whatever_it_says() {
        for name in CHOSEN {
            for value in ["0", "1", "5000", ""] {
                assert!(keeps_wait(|n| (n == name).then(|| value.into())), "{name}={value}");
            }
        }
        assert!(!keeps_wait(|_| None));
    }

    #[test]
    fn a_setup_that_can_lack_tool_search_keeps_the_wait() {
        let one = |name: &'static str, value: &'static str| keeps_wait(move |n| (n == name).then(|| value.into()));
        for value in ["false", "0", "auto", "auto:5"] {
            assert!(one("ENABLE_TOOL_SEARCH", value), "{value}");
        }
        for value in ["true", "TRUE", "1", ""] {
            assert!(!one("ENABLE_TOOL_SEARCH", value), "{value}");
        }
        for name in NO_TOOL_SEARCH {
            assert!(one(name, "1"), "{name}");
            assert!(!one(name, ""), "{name}");
        }
    }

    #[test]
    fn settings_files_are_read_for_the_same_answers() {
        let dir = scratch();
        let file = dir.join("settings.json");
        assert!(allows_skip(&file), "no file");
        for (settings, skips) in [
            (json!({"model": "opus", "env": {"FOO": "1"}, "permissions": {"deny": ["Bash(rm *)"]}}), true),
            (json!({"env": {"MCP_CONNECTION_NONBLOCKING": 0}}), false),
            (json!({"env": {WAIT: "2000"}}), false),
            (json!({"env": {"ENABLE_TOOL_SEARCH": false}}), false),
            (json!({"permissions": {"deny": ["ToolSearch"]}}), false),
        ] {
            std::fs::write(&file, settings.to_string()).unwrap();
            assert_eq!(allows_skip(&file), skips, "{settings}");
        }
        std::fs::write(&file, "{ not json").unwrap();
        assert!(!allows_skip(&file), "unreadable");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_variable_is_set_only_where_nothing_asks_for_the_wait() {
        let dir = scratch();
        let file = dir.join("settings.json");
        let files = [dir.join("absent.json"), file.clone()];
        let none = |_: &str| None;
        assert_eq!(skip("opus", none, &files), Some((WAIT, "0")));
        assert_eq!(skip("claude-3-5-haiku-latest", none, &files), None);
        assert_eq!(skip("opus", |name| (name == WAIT).then(|| "9000".into()), &files), None);
        std::fs::write(&file, json!({"env": {"MCP_CONNECTION_NONBLOCKING": "0"}}).to_string()).unwrap();
        assert_eq!(skip("opus", none, &files), None);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn a_turn_that_waits_is_never_given_it() {
        let model = crate::harness::claude_code::models::find(&crate::models::ModelId::new("claude-opus-5-6")).unwrap();
        assert_eq!(child_env(true, &model, ["/", "/"]).await, None);
    }

    #[test]
    fn a_worktree_reads_its_own_settings_and_the_main_checkouts() {
        let dir = scratch();
        let (main, tree) = (dir.join("main"), dir.join("elsewhere/tree"));
        std::fs::create_dir_all(&tree).unwrap();
        std::fs::write(tree.join(".git"), format!("gitdir: {}\n", main.join(".git/worktrees/tree").display())).unwrap();
        let files = settings_files(&[tree.clone(), tree.clone()]);
        for folder in [&main, &tree] {
            assert!(files.contains(&folder.join(".claude/settings.local.json")), "{folder:?}");
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
