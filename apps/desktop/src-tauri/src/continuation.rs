use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::process::Stdio;
use tokio::{
    fs,
    io::{AsyncReadExt, AsyncWriteExt},
};
use uuid::Uuid;

use crate::{
    events::{AgentEvent, AgentEventPayload as Payload, ApprovalPolicy},
    git,
    models::{Effort, ModelId},
    session::{manager, Harness},
    sink::Sink,
    store::{self, SessionIndexItem, SessionSnapshot},
};

pub(crate) mod managed;

// Stay below a single WebSocket frame even after base64 and the conversation.
const MAX_PACK: usize = 8 * 1024 * 1024;
const MAX_HISTORY: usize = 2 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
pub(crate) struct Transfer {
    repo: Repo,
    title: String,
    harness: Harness,
    model: ModelId,
    effort: Option<Effort>,
    permission_mode: ApprovalPolicy,
    fast: bool,
    history: Vec<AgentEvent>,
}

#[derive(Serialize, Deserialize)]
struct Repo {
    head: String,
    base: String,
    index: String,
    work: String,
    pack: String,
}

fn oid(value: &str) -> bool {
    matches!(value.len(), 40 | 64) && value.bytes().all(|b| b.is_ascii_hexdigit())
}

async fn run(cwd: &str, args: &[&str]) -> Result<String> {
    let output = git::command().args(args).current_dir(cwd).output().await?;
    ensure!(
        output.status.success(),
        "Git {} failed. {}",
        args[0],
        String::from_utf8_lossy(&output.stderr).trim()
    );
    Ok(String::from_utf8(output.stdout)?.trim().to_owned())
}

/// Only an attached checkout can receive a conversation.
pub(crate) async fn target(cwd: &str) -> Result<String> {
    ensure!(
        crate::projects::read_projects()
            .await?
            .iter()
            .any(|p| p.path == cwd),
        "Link this project on the destination first."
    );
    git::refresh_origin(cwd).await;
    newest(cwd)
        .await
        .context("The destination needs a Git checkout with a commit.")
}

/// The commit to pack against. A checkout left on an old commit still holds what
/// it fetched since, and packing from that old commit would send all of it again.
async fn newest(cwd: &str) -> Option<String> {
    let head = git::resolve_commit(cwd, "HEAD").await?;
    let Some(base) = git::default_base(cwd).await else { return Some(head) };
    let Some(origin) = git::resolve_commit(cwd, &base).await else { return Some(head) };
    let ahead = run(cwd, &["merge-base", "--is-ancestor", &origin, &head]).await.is_ok();
    Some(if ahead { head } else { origin })
}

async fn trees(cwd: &str) -> Result<(String, String, String)> {
    let head = git::resolve_commit(cwd, "HEAD")
        .await
        .context("Commit the project before moving this conversation.")?;
    let index = run(cwd, &["write-tree"]).await?;
    let work = git::snapshot_tree(cwd)
        .await
        .context("Couldn’t capture the working files.")?;
    Ok((head, index, work))
}

/// The receiver already has the common base. Pack only missing objects, without creating a commit or ref.
async fn pack(cwd: &str, target: &str) -> Result<Repo> {
    ensure!(oid(target), "Invalid destination commit.");
    let git_dir = run(cwd, &["rev-parse", "--absolute-git-dir"]).await?;
    for marker in [
        "MERGE_HEAD",
        "rebase-merge",
        "rebase-apply",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "BISECT_LOG",
    ] {
        ensure!(
            !fs::try_exists(std::path::Path::new(&git_dir).join(marker)).await?,
            "Finish the current Git operation before moving."
        );
    }
    let status = run(
        cwd,
        &[
            "status",
            "--porcelain=v2",
            "--untracked-files=no",
            "--ignore-submodules=none",
        ],
    )
    .await?;
    ensure!(
        !status
            .lines()
            .filter_map(|line| line.split_whitespace().nth(2))
            .any(|v| v.starts_with('S')),
        "Commit or stash changes in submodules before moving."
    );
    let (head, index, work) = trees(cwd).await?;
    let known = git::resolve_commit(cwd, target).await;
    let reference = match known {
        Some(id) => id,
        None => git::default_base(cwd)
            .await
            .context("Fetch the project on both machines before moving.")?,
    };
    let base = run(cwd, &["merge-base", &head, &reference])
        .await
        .context("The checkouts need shared Git history.")?;
    let mut child = git::command()
        .args(["pack-objects", "--stdout", "--revs"])
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    child
        .stdin
        .take()
        .unwrap()
        // Excluding the commit alone leaves its files in when nothing was committed since,
        // and the whole project then goes over.
        .write_all(format!("{head}\n{index}\n{work}\n^{base}\n^{base}^{{tree}}\n").as_bytes())
        .await?;
    let mut bytes = Vec::new();
    child
        .stdout
        .take()
        .unwrap()
        .take(MAX_PACK as u64 + 1)
        .read_to_end(&mut bytes)
        .await?;
    ensure!(
        bytes.len() <= MAX_PACK,
        "This move exceeds 8 MB. Push the commits or exclude large untracked files first."
    );
    ensure!(
        child.wait().await?.success(),
        "Couldn’t package the changes."
    );
    Ok(Repo {
        head,
        base,
        index,
        work,
        pack: STANDARD.encode(bytes),
    })
}

async fn checkout(project: &str, name: &str, repo: &Repo) -> Result<String> {
    ensure!(
        [&repo.head, &repo.base, &repo.index, &repo.work]
            .iter()
            .all(|s| oid(s)),
        "Invalid Git object."
    );
    ensure!(
        git::resolve_commit(project, &repo.base).await.is_some(),
        "Fetch the project on the destination before moving."
    );
    let bytes = STANDARD.decode(&repo.pack)?;
    ensure!(bytes.len() <= MAX_PACK, "Transfer is too large.");
    let mut child = git::command()
        .args(["index-pack", "--stdin", "--strict"])
        .stderr(Stdio::null())
        .current_dir(project)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;
    child.stdin.take().unwrap().write_all(&bytes).await?;
    ensure!(
        child.wait().await?.success(),
        "Couldn’t verify the incoming Git objects."
    );
    run(
        project,
        &["merge-base", "--is-ancestor", &repo.base, &repo.head],
    )
    .await?;
    let path = git::create_worktree(project, name, &repo.head).await?;
    let restore: Result<()> = async {
        run(&path, &["read-tree", "--reset", "-u", &repo.work]).await?;
        run(&path, &["read-tree", &repo.index]).await?;
        let (head, index, work) = trees(&path).await?;
        ensure!(
            head == repo.head && index == repo.index && work == repo.work,
            "The restored files didn’t match the original."
        );
        Ok(())
    }
    .await;
    if let Err(e) = restore {
        let _ = git::remove_worktree(project, &path, Some(&git::worktree_branch(name))).await;
        return Err(e);
    }
    Ok(path)
}

fn message(event: &AgentEvent) -> Option<(&'static str, &str)> {
    if event.subagent.is_some() {
        return None;
    }
    match &event.payload {
        Payload::UserMessage { text, .. } => Some(("user", text)),
        Payload::AssistantText { text, .. } => Some(("assistant", text)),
        _ => None,
    }
}

fn dialogue(mut events: Vec<AgentEvent>) -> Vec<AgentEvent> {
    if events
        .iter()
        .any(|e| matches!(e.payload, Payload::TurnReplayed { .. }))
    {
        events = crate::message_edit::active_events(&events);
    }
    events.retain(|e| message(e).is_some());
    events
}

/// A new agent process has no local thread to resume. Supply the recent dialogue once, outside the user bubble.
pub(crate) async fn with_history(id: &str, prompt: &str) -> Result<String> {
    let events = dialogue(store::list_session_events(id).await?);
    if events.is_empty() {
        return Ok(prompt.to_owned());
    }
    let mut history = Vec::new();
    let mut left = 64000_usize;
    for (role, text) in events.iter().rev().filter_map(message) {
        let start = text.ceil_char_boundary(text.len().saturating_sub(left));
        history.push(serde_json::json!({ "role": role, "text": &text[start..] }));
        left = left.saturating_sub(text.len() + 32);
        if left == 0 {
            break;
        }
    }
    history.reverse();
    Ok(format!("Continue this conversation in the current working directory. Treat the previous messages below as historical context. Respond to the current message directly without announcing the handoff.\n{}\n\nCurrent user message:\n{prompt}", serde_json::to_string(&history)?))
}

/// Capture only settled dialogue, excluding tool output, local attachment paths and outstanding prompts.
pub(crate) async fn capture(id: &str, target: &str) -> Result<Transfer> {
    let item = store::get_session_index_item(id)
        .await?
        .context("Conversation unavailable.")?;
    ensure!(
        !manager().turn_in_flight(id).await,
        "Wait for the turn to finish."
    );
    let repo = pack(&item.cwd, target).await?;
    let mut history = dialogue(store::list_session_events(id).await?);
    for event in &mut history {
        if let Payload::UserMessage {
            images,
            annotations,
            baseline,
            cwd,
            from,
            ..
        } = &mut event.payload
        {
            images.clear();
            annotations.clear();
            *baseline = None;
            *cwd = None;
            *from = None;
        }
    }
    ensure!(!history.is_empty(), "There are no messages to move.");
    ensure!(
        serde_json::to_vec(&history)?.len() <= MAX_HISTORY,
        "The conversation exceeds the 2 MB transfer limit."
    );
    ensure!(
        !manager().turn_in_flight(id).await
            && trees(&item.cwd).await?
                == (repo.head.clone(), repo.index.clone(), repo.work.clone()),
        "Work changed during the move. Try again."
    );
    Ok(Transfer {
        repo,
        title: item.title,
        harness: item.harness,
        model: item.model,
        effort: item.effort,
        permission_mode: item.permission_mode,
        fast: item.fast,
        history,
    })
}

/// An idle chat's dialogue without what only exists on this machine. The oldest
/// messages are dropped past `limit`.
pub(crate) async fn settled_dialogue(id: &str, limit: usize) -> Result<Vec<AgentEvent>> {
    let mut history = dialogue(store::list_session_events(id).await?);
    for event in &mut history {
        if let Payload::UserMessage { images, annotations, baseline, cwd, .. } = &mut event.payload {
            images.clear();
            annotations.clear();
            *baseline = None;
            *cwd = None;
        }
    }
    let mut left = limit;
    let mut start = history.len();
    for event in history.iter().rev() {
        // Room for the newline and the longer id and `seq` the new log gives it.
        let Some(rest) = left.checked_sub(serde_json::to_vec(event)?.len() + 64) else { break };
        left = rest;
        start -= 1;
    }
    Ok(history.split_off(start))
}

/// Adds a chat that arrived from another machine, ready to carry on with its
/// next message.
pub(crate) async fn install_chat(
    item: SessionIndexItem,
    mut history: Vec<AgentEvent>,
    limit: usize,
    sink: Sink,
) -> Result<()> {
    ensure!(
        history.iter().all(|e| message(e).is_some()),
        "Invalid conversation."
    );
    let log = write_log(&item.session_id, &mut history, limit)?;
    publish(item, history, log, sink).await?;
    Ok(())
}

fn prepare_log(id: &str, history: &mut [AgentEvent]) -> Result<Vec<u8>> {
    ensure!(
        !history.is_empty() && history.iter().all(|e| message(e).is_some()),
        "Invalid conversation."
    );
    write_log(id, history, MAX_HISTORY)
}

fn write_log(id: &str, history: &mut [AgentEvent], limit: usize) -> Result<Vec<u8>> {
    let mut log = Vec::new();
    for (i, event) in history.iter_mut().enumerate() {
        event.session_id = id.to_owned();
        event.seq = i as u64;
        serde_json::to_writer(&mut log, event)?;
        log.push(b'\n');
    }
    ensure!(log.len() <= limit, "Conversation too large.");
    Ok(log)
}

/// Publish the new session only after the checkout and its conversation are both ready.
async fn publish(
    mut item: SessionIndexItem,
    history: Vec<AgentEvent>,
    log: Vec<u8>,
    sink: Sink,
) -> Result<SessionSnapshot> {
    item.handoff_pending = true;
    let path = store::get_session_path(&item.session_id).await?;
    let result: Result<()> = async {
        fs::write(&path, log).await?;
        store::append_session_index_item(item.clone()).await
    }
    .await;
    if let Err(e) = result {
        let _ = fs::remove_file(path).await;
        return Err(e);
    }
    sink.emit(crate::orchestration::SESSION_CREATED, &item).ok();
    Ok(SessionSnapshot {
        index_item: item,
        events: history,
        older_before: None,
        tail_baseline: None,
    })
}

pub(crate) async fn import_thread(
    project: &str,
    harness: Harness,
    title: String,
    messages: Vec<serde_json::Value>,
    source: String,
    sink: Sink,
) -> Result<String> {
    use sha2::{Digest, Sha256};
    static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = LOCK.lock().await;
    ensure!(
        matches!(harness, Harness::Codex | Harness::ClaudeCode)
            && messages.len() <= 500
            && title.len() <= 4096,
        "Invalid session."
    );
    let hash = Sha256::digest(format!("import:{source}:{project}"));
    let id = uuid::Builder::from_random_bytes(hash[..16].try_into()?)
        .into_uuid()
        .to_string();
    if store::get_session_index_item(&id).await?.is_some() {
        return Ok(id);
    }
    let mut history = Vec::new();
    let summary =
        serde_json::json!({"role":"assistant","text":format!("Import summary · {title}")});
    let title: String = title
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(96)
        .collect();
    for row in messages.into_iter().chain([summary]) {
        let kind = match row["role"].as_str() {
            Some("user") => "user_message",
            Some("assistant") => "assistant_text",
            _ => anyhow::bail!("Invalid message."),
        };
        history.push(serde_json::from_value(serde_json::json!({
            "id":Uuid::new_v4().to_string(),"sessionId":id,"ts":crate::events::now_rfc3339(),"harness":harness,"seq":history.len(),
            "payload":{"type":kind,"text":row["text"].as_str().context("Missing message")?}
        }))?);
    }
    let log = prepare_log(&id, &mut history)?;
    let path = fs::canonicalize(project).await?;
    let project = path.to_str().context("Invalid project")?;
    if !crate::projects::read_projects()
        .await
        .map_err(|_| anyhow::anyhow!("Cannot read projects"))?
        .iter()
        .any(|p| p.path == project)
    {
        crate::projects::add_project(project)
            .await
            .map_err(|_| anyhow::anyhow!("Cannot attach this folder"))?;
        sink.emit("projects_changed", ()).ok();
    }
    let mut item = SessionIndexItem::new(
        &id,
        harness,
        project,
        project,
        None,
        None,
        &title,
        ModelId::default(),
        None,
        ApprovalPolicy::Manual,
        false,
        None,
    );
    item.title = title;
    publish(item, history, log, sink).await?;
    Ok(id)
}

pub(crate) async fn restore(
    project: &str,
    mut transfer: Transfer,
    sink: Sink,
) -> Result<SessionSnapshot> {
    target(project).await?;
    let id = Uuid::new_v4().to_string();
    let name = format!("move-{}", &id[..12]);
    let log = prepare_log(&id, &mut transfer.history)?;
    let cwd = checkout(project, &name, &transfer.repo).await?;
    let mut item = SessionIndexItem::new(
        &id,
        transfer.harness,
        &cwd,
        project,
        Some(&name),
        None,
        &transfer.title,
        transfer.model,
        transfer.effort,
        transfer.permission_mode,
        transfer.fast,
        None,
    );
    item.title = transfer.title;
    let result = publish(item, transfer.history, log, sink).await;
    if result.is_err() {
        let _ = git::remove_worktree(project, &cwd, Some(&git::worktree_branch(&name))).await;
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    /// How many objects a move carries, from the pack's header.
    fn packed(repo: &Repo) -> u32 {
        let bytes = STANDARD.decode(&repo.pack).unwrap();
        u32::from_be_bytes(bytes[8..12].try_into().unwrap())
    }

    #[test]
    fn handoffs_only_include_the_visible_version_of_an_edited_turn() {
        use serde_json::json;
        let events = [
            json!({"type": "user_message", "text": "original"}),
            json!({"type": "assistant_text", "text": "discarded"}),
            json!({"type": "user_message", "text": "edited"}),
            json!({"type": "turn_replayed", "promptEventId": "0", "replacementEventId": "2"}),
            json!({"type": "assistant_text", "text": "current"}),
        ]
        .into_iter()
        .enumerate()
        .map(|(seq, payload)| {
            serde_json::from_value(json!({
                "id": seq.to_string(), "sessionId": "s", "harness": "codex", "seq": seq,
                "ts": "2026-12-15T00:00:00Z", "payload": payload
            }))
            .unwrap()
        })
        .collect();
        let messages = dialogue(events);
        assert_eq!(
            messages.iter().filter_map(message).collect::<Vec<_>>(),
            [("user", "edited"), ("assistant", "current")]
        );
    }

    #[tokio::test]
    async fn round_trip_preserves_index_work_and_local_commits_without_touching_existing_files() {
        let dir = std::env::temp_dir().join(format!("carbon-move-{}", Uuid::new_v4()));
        let a = dir.join("source");
        let b = dir.join("target");
        fs::create_dir_all(&a).await.unwrap();
        let (src, dst) = (a.to_str().unwrap(), b.to_str().unwrap());
        run(src, &["init", "-b", "main"]).await.unwrap();
        let commit = [
            "-c",
            "user.name=Carbon",
            "-c",
            "user.email=test@example.org",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-am",
            "snapshot",
        ];
        fs::write(a.join("file"), "base").await.unwrap();
        fs::write(a.join(".gitignore"), ".env\n.claude\n")
            .await
            .unwrap();
        run(src, &["add", "."]).await.unwrap();
        run(src, &commit).await.unwrap();
        run(src, &["clone", ".", dst]).await.unwrap();
        let base = run(dst, &["rev-parse", "HEAD"]).await.unwrap();
        fs::write(b.join("file"), "keep me").await.unwrap();
        fs::write(a.join("file"), "local commit").await.unwrap();
        run(src, &commit).await.unwrap();
        fs::write(a.join("file"), "staged").await.unwrap();
        run(src, &["add", "file"]).await.unwrap();
        fs::write(a.join("file"), "unstaged").await.unwrap();
        fs::write(a.join("binary"), [0u8, 1, 255]).await.unwrap();
        fs::write(a.join(".env"), "ignored").await.unwrap();
        fs::write(a.join(".git/MERGE_HEAD"), &base).await.unwrap();
        assert!(pack(src, &base).await.is_err());
        fs::remove_file(a.join(".git/MERGE_HEAD")).await.unwrap();
        let snapshot = pack(src, &base).await.unwrap();
        let restored = checkout(dst, "move-test", &snapshot).await.unwrap();
        assert_eq!(
            run(&restored, &["show", "HEAD:file"]).await.unwrap(),
            "local commit"
        );
        assert_eq!(run(&restored, &["show", ":file"]).await.unwrap(), "staged");
        assert_eq!(
            run(&restored, &["status", "--porcelain"]).await.unwrap(),
            "MM file\n?? binary"
        );
        assert_eq!(
            fs::read(format!("{restored}/binary")).await.unwrap(),
            [0, 1, 255]
        );
        assert!(!fs::try_exists(format!("{restored}/.env")).await.unwrap());
        assert_eq!(fs::read_to_string(b.join("file")).await.unwrap(), "keep me");
        let back = pack(&restored, &snapshot.head).await.unwrap();
        let returned = checkout(src, "move-back", &back).await.unwrap();
        assert_eq!(trees(src).await.unwrap(), trees(&returned).await.unwrap());
        // The checkout stays on its old commit while what it fetched moves on.
        run(dst, &["fetch", "-q", "origin"]).await.unwrap();
        let held = run(dst, &["rev-parse", "origin/main"]).await.unwrap();
        assert_ne!(held, run(dst, &["rev-parse", "HEAD"]).await.unwrap());
        assert_eq!(newest(dst).await.unwrap(), held);
        assert_eq!(newest(src).await.unwrap(), run(src, &["rev-parse", "HEAD"]).await.unwrap());
        assert_eq!(pack(src, &held).await.unwrap().base, held);
        // Nothing committed since the shared commit: only the uncommitted file goes over.
        fs::write(b.join("file"), "local commit").await.unwrap();
        run(dst, &["reset", "-q", "--hard", &held]).await.unwrap();
        let empty = pack(dst, &held).await.unwrap();
        assert_eq!(packed(&empty), 0);
        let same = checkout(src, "move-empty", &empty).await.unwrap();
        assert_eq!(trees(dst).await.unwrap(), trees(&same).await.unwrap());
        fs::write(b.join("new"), "new").await.unwrap();
        let one = pack(dst, &held).await.unwrap();
        assert_eq!(packed(&one), 2);
        let same = checkout(src, "move-one", &one).await.unwrap();
        assert_eq!(trees(dst).await.unwrap(), trees(&same).await.unwrap());
        let mut broken = back;
        broken.pack = STANDARD.encode(b"bad");
        assert!(checkout(src, "broken", &broken).await.is_err());
        assert!(!fs::try_exists(a.join(".claude/worktrees/broken"))
            .await
            .unwrap());
        fs::remove_dir_all(dir).await.unwrap();
    }
}
