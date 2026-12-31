//! Whether a child's first turn waits for its MCP servers.
//!
//! Told nothing, the CLI holds the first turn until every server passed with
//! `--mcp-config` has connected or failed: a median 2.2s with a dozen servers
//! (#422). At `0` they connect behind the turn instead, and the agent waits for
//! one only when it looks for that server's tools (`ToolSearch`). A CLI older
//! than v2.1.274 does not know the variable and waits as before.
//!
//! Only a new thread sent from the composer skips it, and only where no agent or
//! skill on disk needs a server from its start. Everything in doubt waits.

use crate::models::Model;
use serde_json::Value;
use std::path::{Path, PathBuf};

const WAIT: &str = "CLAUDE_CODE_MCP_STARTUP_WAIT_MS";

/// A wait the user chose themselves, whatever the value.
const CHOSEN: [&str; 2] = [WAIT, "MCP_CONNECTION_NONBLOCKING"];

/// These move plugins out of the folders [`definitions`] knows.
const PLUGINS_ELSEWHERE: [&str; 2] = ["CLAUDE_CODE_PLUGIN_CACHE_DIR", "CLAUDE_CODE_PLUGIN_SEED_DIR"];

/// How many entries the search for agents and skills looks at before it gives
/// up and waits: about 0.2s.
const SCAN_LIMIT: usize = 20_000;

/// Set, these can leave the agent without tool search, and so without the wait
/// that stands in for this one.
const NO_TOOL_SEARCH: [&str; 4] = [
    "CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
    "ANTHROPIC_BASE_URL",
];

/// Whether the turn a child is started for needs its servers from the first
/// request, because it names one.
pub fn needs_servers(prompt: &str, mentioned: &[String]) -> bool {
    // An MCP prompt is a command only once its server has listed it, as
    // `/mcp__server__prompt` or `/server:prompt`. A plugin's `/plugin:command`
    // reads the same and waits with it.
    let command = prompt.trim_start().strip_prefix('/').and_then(|rest| rest.split_whitespace().next());
    !mentioned.is_empty()
        || command.is_some_and(|name| name.starts_with("mcp__") || name.contains(':'))
        // `@server:scheme://path`, a resource read as the prompt is.
        || prompt.split_whitespace().any(|word| word.starts_with('@') && word.contains("://"))
}

/// The variable that skips the wait, or `None` where the turn `waits` or the
/// user's own setup says to leave it. `dirs` are where the child starts and
/// where its session lives, `extra` the folders added beside them.
pub async fn child_env(waits: bool, model: &Model, dirs: [&str; 2], extra: &[String]) -> Option<(&'static str, &'static str)> {
    if waits {
        return None;
    }
    let (model, dirs) = (model.arg.clone(), dirs.map(PathBuf::from));
    let extra: Vec<_> = extra.iter().map(PathBuf::from).collect();
    tokio::task::spawn_blocking(move || {
        let folders = claude_folders(&dirs, &extra);
        skip(&model, |name| std::env::var(name).ok(), &settings_files(&folders), &definitions(&folders)?)
    })
        .await
        .ok()?
}

fn skip(
    model: &str, env: impl Fn(&str) -> Option<String>, files: &[PathBuf], definitions: &[PathBuf],
) -> Option<(&'static str, &'static str)> {
    // Claude 3 has no tool search.
    let clear = !model.contains("claude-3")
        && !keeps_wait(env)
        && files.iter().all(|file| allows_skip(file))
        && start_without_servers(definitions, SCAN_LIMIT);
    clear.then_some((WAIT, "0"))
}

fn keeps_wait(get: impl Fn(&str) -> Option<String>) -> bool {
    let on = |value: String| !matches!(value.trim().to_ascii_lowercase().as_str(), "" | "0" | "false");
    CHOSEN.iter().chain(&PLUGINS_ELSEWHERE).any(|name| get(name).is_some())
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
        Err(error) => return absent(&error),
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

fn absent(error: &std::io::Error) -> bool {
    matches!(error.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory)
}

/// Every `.claude` folder the CLI may read for a child in `dirs`, managed and
/// the user's own first. Parent folders are included since it reads up to the
/// repository's root, and one it would not have read costs only today's wait.
fn claude_folders(dirs: &[PathBuf], extra: &[PathBuf]) -> Vec<PathBuf> {
    let user = std::env::var_os("CLAUDE_CONFIG_DIR")
        .filter(|dir| !dir.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::home_dir().map(|home| home.join(".claude")));
    let mut folders = vec![managed().join(".claude")];
    folders.extend(user);
    let mains: Vec<_> = dirs.iter().filter_map(|dir| main_checkout(dir)).collect();
    let near = dirs.iter().flat_map(|dir| dir.ancestors()).chain(mains.iter().chain(extra).map(PathBuf::as_path));
    folders.extend(near.map(|folder| folder.join(".claude")));
    let mut seen = std::collections::HashSet::new();
    folders.retain(|folder| seen.insert(folder.clone()));
    folders
}

fn managed() -> PathBuf {
    PathBuf::from(if cfg!(target_os = "macos") {
        "/Library/Application Support/ClaudeCode"
    } else if cfg!(windows) {
        r"C:\Program Files\ClaudeCode"
    } else {
        "/etc/claude-code"
    })
}

fn settings_files(folders: &[PathBuf]) -> Vec<PathBuf> {
    let mut files = vec![managed().join("managed-settings.json")];
    if let Ok(parts) = std::fs::read_dir(managed().join("managed-settings.d")) {
        files.extend(parts.flatten().map(|part| part.path()).filter(|path| path.extension().is_some_and(|e| e == "json")));
    }
    let names = ["settings.json", "settings.local.json", "remote-settings.json"];
    files.extend(folders.iter().flat_map(|folder| names.map(|name| folder.join(name))));
    files
}

/// Where the CLI finds agents, skills and commands: a folder of each beside the
/// settings, and every plugin installed, on or off. `None` where the list of
/// plugins cannot be read.
fn definitions(folders: &[PathBuf]) -> Option<Vec<PathBuf>> {
    let mut found = vec![];
    for folder in folders {
        found.extend(["agents", "skills", "commands"].map(|name| folder.join(name)));
        let plugins = folder.join("plugins");
        for (list, paths) in [
            ("installed_plugins.json", installed as fn(&Value) -> Vec<PathBuf>),
            ("known_marketplaces.json", local_marketplaces),
        ] {
            match std::fs::read(plugins.join(list)) {
                Ok(text) => found.extend(paths(&serde_json::from_slice(&text).ok()?)),
                Err(error) if absent(&error) => {}
                Err(_) => return None,
            }
        }
        found.push(plugins.join("synced"));
    }
    Some(found)
}

fn installed(list: &Value) -> Vec<PathBuf> {
    let plugins = list["plugins"].as_object().into_iter().flat_map(|plugins| plugins.values());
    let installs = plugins.flat_map(|plugin| plugin.as_array().map_or(std::slice::from_ref(plugin), Vec::as_slice));
    installs.filter_map(|install| install["installPath"].as_str()).map(PathBuf::from).collect()
}

/// A marketplace added from a folder has its plugins loaded in place, with no
/// copy under `installPath`.
fn local_marketplaces(list: &Value) -> Vec<PathBuf> {
    let known = list.as_object().into_iter().flat_map(|known| known.values());
    let local = known.filter(|market| matches!(market["source"]["source"].as_str(), Some("directory" | "file")));
    local.filter_map(|market| market["installLocation"].as_str()).map(PathBuf::from).collect()
}

/// Whether nothing under `roots` needs a server the moment it starts. An agent
/// gets the tools of its `tools:` line once, when it is spawned, and one that
/// names only MCP tools is refused. A skill that forks starts its agent before
/// any model call.
fn start_without_servers(roots: &[PathBuf], limit: usize) -> bool {
    let (mut folders, mut left) = (roots.to_vec(), limit);
    while let Some(folder) = folders.pop() {
        let entries = match std::fs::read_dir(&folder) {
            Ok(entries) => entries,
            Err(error) if absent(&error) => continue,
            Err(_) => return false,
        };
        for entry in entries {
            let Some(rest) = left.checked_sub(1) else { return false };
            left = rest;
            let Ok(entry) = entry else { return false };
            if entry.file_name() == "node_modules" || entry.file_name() == ".git" {
                continue;
            }
            let path = entry.path();
            // Follows a link, which skills are often kept as.
            match std::fs::metadata(&path) {
                Ok(at) if at.is_dir() => folders.push(path),
                Ok(_) if path.extension().is_some_and(|e| e.eq_ignore_ascii_case("md")) => match std::fs::read(&path) {
                    Ok(text) if needs_no_server(&String::from_utf8_lossy(&text)) => {}
                    _ => return false,
                },
                Ok(_) => {}
                Err(error) if absent(&error) => {}
                Err(_) => return false,
            }
        }
    }
    true
}

/// Read off the frontmatter's own fields: a description may name a tool in prose.
fn needs_no_server(text: &str) -> bool {
    let mut lines = text.trim_start_matches('\u{feff}').trim_start().lines();
    if lines.next().map(str::trim_end) != Some("---") {
        return true;
    }
    let mut key = String::new();
    for line in lines.take_while(|line| line.trim_end() != "---") {
        let mut value = line;
        // An indented line or a list item belongs to the key above it.
        if !line.starts_with([' ', '\t', '-', '#']) {
            if let Some((name, rest)) = line.split_once(':') {
                key = name.trim().trim_matches(['"', '\'']).to_ascii_lowercase();
                value = rest;
            }
        }
        let needs = match key.as_str() {
            "name" | "description" | "when_to_use" => false,
            "mcpservers" => true,
            "context" => value.contains("fork"),
            // Without it an agent has no way to wait for a server.
            "disallowedtools" | "disallowed-tools" => value.contains("ToolSearch"),
            _ => value.contains("mcp__"),
        };
        if needs {
            return false;
        }
    }
    true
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
        needs_servers(prompt, &[])
    }

    #[test]
    fn only_a_prompt_that_names_a_server_needs_them() {
        for prompt in ["Fix the login bug", "/review the diff", "cost is $5", "see @src/app.ts and https://x.dev", "", "mcp__linear__x"] {
            assert!(!asks(prompt), "{prompt}");
        }
        for prompt in ["/mcp__github__list_prs", "  /github:pr_review 456", "Read @docs:file://api/auth please"] {
            assert!(asks(prompt), "{prompt}");
        }
        assert!(needs_servers("ask $linear", &["linear".into()]));
    }

    #[test]
    fn a_wait_the_user_chose_is_left_alone_whatever_it_says() {
        for name in CHOSEN.into_iter().chain(PLUGINS_ELSEWHERE) {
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
        assert_eq!(skip("opus", none, &files, &[]), Some((WAIT, "0")));
        assert_eq!(skip("claude-3-5-haiku-latest", none, &files, &[]), None);
        assert_eq!(skip("opus", |name| (name == WAIT).then(|| "9000".into()), &files, &[]), None);
        std::fs::write(&file, json!({"env": {"MCP_CONNECTION_NONBLOCKING": "0"}}).to_string()).unwrap();
        assert_eq!(skip("opus", none, &files, &[]), None);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn a_turn_that_waits_is_never_given_it() {
        let model = crate::harness::claude_code::models::find(&crate::models::ModelId::new("claude-opus-5-6")).unwrap();
        assert_eq!(child_env(true, &model, ["/", "/"], &[]).await, None);
    }

    #[test]
    fn a_worktree_reads_its_own_settings_and_the_main_checkouts() {
        let dir = scratch();
        let (main, tree) = (dir.join("main"), dir.join("elsewhere/tree"));
        std::fs::create_dir_all(&tree).unwrap();
        std::fs::write(tree.join(".git"), format!("gitdir: {}\n", main.join(".git/worktrees/tree").display())).unwrap();
        let extra = dir.join("extra");
        let folders = claude_folders(&[tree.clone(), tree.clone()], &[extra.clone()]);
        let (files, found) = (settings_files(&folders), definitions(&folders).unwrap());
        for folder in [&main, &tree, &extra] {
            assert!(found.contains(&folder.join(".claude/agents")), "{folder:?}");
            assert!(files.contains(&folder.join(".claude/settings.local.json")), "{folder:?}");
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn an_agent_or_skill_that_starts_on_a_server_is_told_from_one_that_only_talks_of_it() {
        for needs in [
            "tools: mcp__linear__search",
            "tools: Read, mcp__linear__*",
            "tools:\n  - Read\n  - mcp__linear__search",
            "tools:\n- Read\n- mcp__linear__search",
            "\"tools\": [\"Read\", \"mcp__linear__search\"]",
            "mcpServers:\n  - linear",
            "context: fork",
            "context: \"fork\"\nagent: Explore",
            "allowed-tools: Bash(git *) mcp__linear__search",
            "disallowedTools: ToolSearch",
        ] {
            for end in ["\n", "\r\n"] {
                let text = format!("---\nname: x\ndescription: y\n{needs}\n---\nbody\n").replace('\n', end);
                assert!(!needs_no_server(&text), "{text}");
            }
        }
        for fine in [
            "---\nname: x\ndescription: y\n---\nCall mcp__linear__search, context: fork",
            "---\ndescription: >\n  tools named mcp__linear__*\n  context: fork\ntools: Read, Bash\n---\n",
            "---\ndescription: tools: mcp__linear__search\ndisallowedTools: mcp__linear, Write\n---\n",
            "# No frontmatter\ntools: mcp__linear__search\n",
            "",
        ] {
            assert!(needs_no_server(fine), "{fine}");
        }
    }

    #[test]
    fn agents_are_found_in_every_folder_and_plugin_the_cli_loads() {
        let agent = "---\ntools: mcp__linear__search\n---\n";
        for (at, text) in [
            ("home/agents/review/deep.md", agent),
            ("home/commands/ship.md", "---\nallowed-tools: mcp__linear__search\n---\n"),
            ("home/skills/plan/SKILL.md", "---\ncontext: fork\n---\n"),
            ("home/skills/kit/agents/one.md", agent),
            ("home/plugins/synced/account/kit/agents/one.md", agent),
            ("installed/agents/one.md", agent),
            ("market/plugins/kit/agents/one.md", agent),
        ] {
            let dir = scratch();
            let home = dir.join("home");
            std::fs::create_dir_all(home.join("plugins")).unwrap();
            let write = |name: &str, list: Value| std::fs::write(home.join("plugins").join(name), list.to_string()).unwrap();
            write("installed_plugins.json", json!({"plugins": {"kit@m": [{"installPath": dir.join("installed")}]}}));
            write("known_marketplaces.json", json!({
                "m": {"source": {"source": "directory"}, "installLocation": dir.join("market")},
                "g": {"source": {"source": "github"}, "installLocation": dir.join("fetched")},
            }));
            let clear = || start_without_servers(&definitions(std::slice::from_ref(&home)).unwrap(), SCAN_LIMIT);
            let put = |at: &str, text: &str| {
                std::fs::create_dir_all(dir.join(at).parent().unwrap()).unwrap();
                std::fs::write(dir.join(at), text).unwrap();
            };
            put("fetched/plugins/kit/agents/not-installed.md", agent);
            put("home/agents/plain.md", "---\ndescription: x\ntools: Read\n---\n");
            assert!(clear(), "nothing names a server yet");
            put(at, text);
            assert!(!clear(), "{at}");
            assert_eq!(skip("opus", |_| None, &[], &definitions(&[home]).unwrap()), None, "{at}");
            std::fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn what_cannot_be_read_keeps_the_wait() {
        let dir = scratch();
        std::fs::create_dir_all(dir.join("agents")).unwrap();
        std::fs::create_dir_all(dir.join("plugins")).unwrap();
        for name in ["a.md", "b.md", "c.md"] {
            std::fs::write(dir.join("agents").join(name), "helper").unwrap();
        }
        let roots = [dir.join("agents"), dir.join("absent")];
        assert!(start_without_servers(&roots, 3));
        assert!(!start_without_servers(&roots, 2), "more than it looks at");
        std::fs::write(dir.join("plugins/installed_plugins.json"), "{ not json").unwrap();
        assert!(definitions(std::slice::from_ref(&dir)).is_none());
        #[cfg(unix)]
        {
            use std::os::unix::fs::{symlink, PermissionsExt};
            symlink(dir.join("gone"), dir.join("agents/gone.md")).unwrap();
            assert!(start_without_servers(&roots, 9), "a link to nothing");
            symlink(dir.join("agents"), dir.join("agents/loop")).unwrap();
            assert!(!start_without_servers(&roots, SCAN_LIMIT), "a folder inside itself");
            std::fs::remove_file(dir.join("agents/loop")).unwrap();
            let locked = std::fs::Permissions::from_mode(0o000);
            std::fs::set_permissions(dir.join("agents/a.md"), locked).unwrap();
            // Root reads it anyway.
            if std::fs::read(dir.join("agents/a.md")).is_err() {
                assert!(!start_without_servers(&roots, 9), "unreadable");
            }
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Counts and timings only, over the folders a JSON list in `CARBON_SCAN_DIRS` names.
    #[test]
    #[ignore = "reads this machine's own agents and skills"]
    fn measure_the_real_scan() {
        let list = std::fs::read(std::env::var("CARBON_SCAN_DIRS").unwrap()).unwrap();
        for (n, dir) in serde_json::from_slice::<Vec<PathBuf>>(&list).unwrap().into_iter().enumerate() {
            let dirs = [dir.clone(), dir];
            let mut took = vec![];
            let mut skips = false;
            for _ in 0..5 {
                let at = std::time::Instant::now();
                let folders = claude_folders(&dirs, &[]);
                skips = definitions(&folders)
                    .is_some_and(|found| skip("opus", |_| None, &settings_files(&folders), &found).is_some());
                took.push(at.elapsed().as_secs_f64() * 1000.0);
            }
            took.sort_by(f64::total_cmp);
            println!("folder {n}: skips {skips}, median {:.1} ms, slowest {:.1} ms", took[2], took[4]);
        }
    }
}
