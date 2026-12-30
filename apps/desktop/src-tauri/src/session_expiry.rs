use crate::{
    orchestration::{inbox, tasks},
    session::{manager, SendsHeld, SessionManager},
    sink::Sink,
    store::{self, SessionIndexItem, SessionStatus},
};
use anyhow::{ensure, Result};
use carbon_proto::DeliveryState;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, path::Path, time::Duration};
use tokio::sync::Mutex;

static POLICY: Mutex<()> = Mutex::const_new(());
const FILE: &str = "session-expiry.json";

#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Policy {
    days: u32,
}

fn validate(days: u32) -> Result<()> {
    ensure!(days <= 3650, "Choose up to 3,650 days.");
    Ok(())
}

pub(crate) async fn read() -> Result<u32> {
    let path = store::get_home_app_dir().await?.join(FILE);
    let policy: Policy = store::read_json(&path).await?;
    validate(policy.days)?;
    Ok(policy.days)
}

/// Turning expiry off also fences a sweep that already built its candidate list.
pub(crate) async fn save(days: u32) -> Result<()> {
    validate(days)?;
    let _guard = POLICY.lock().await;
    let path = store::get_home_app_dir().await?.join(FILE);
    store::write_atomic(&path, serde_json::to_vec(&Policy { days })?).await
}

#[derive(Default, Serialize)]
pub(crate) struct Preview {
    settled: usize,
    eligible: usize,
    logs: u64,
    titles: Vec<String>,
}

fn old_enough(item: &SessionIndexItem, cutoff: DateTime<Utc>) -> bool {
    let old = |stamp: &str| DateTime::parse_from_rfc3339(stamp).is_ok_and(|at| at <= cutoff);
    item.archived
        && item.settled_at.as_deref().is_some_and(old)
        && old(&item.modified)
        && item.seen_at.as_deref().is_none_or(old)
}

fn eligible(item: &SessionIndexItem, items: &[SessionIndexItem], cutoff: DateTime<Utc>) -> bool {
    let id = item.session_id.as_str();
    old_enough(item, cutoff)
        && uuid::Uuid::parse_str(id).is_ok_and(|u| u.to_string() == id)
        && item.status == SessionStatus::Idle
        && !item.pinned
        && !item.hidden
        && !item.handoff_pending
        && item.continue_at.is_none()
        && item.interruption.as_ref().is_none_or(|i| i.resumed_at.is_some())
        && item.parent_session_id.is_none()
        && item.fork_from.is_none()
        && item.worktree_name.is_none()
        && item.cwd == item.project_path
        && item.canvases.as_ref().is_none_or(Vec::is_empty)
        && !items.iter().any(|other| {
            other.parent_session_id.as_deref() == Some(id)
                || other.fork_from.as_deref() == Some(item.native_id())
                || (!std::ptr::eq(item, other) && other.session_id.eq_ignore_ascii_case(id))
        })
}

/// No network fetches. Only a clean primary checkout at a known pushed commit qualifies.
fn safe_checkout(item: &SessionIndexItem) -> Result<bool> {
    use git2::{BranchType, Repository, RepositoryState, StatusOptions};
    let path = Path::new(&item.cwd);
    if !path.is_absolute() || !path.is_dir() {
        return Ok(false);
    }
    let repo = match Repository::discover(path) {
        Ok(repo) => repo,
        Err(e) if e.code() == git2::ErrorCode::NotFound => {
            return Ok(item.branch.is_none() && !path.join(".git").try_exists()?);
        }
        Err(e) => return Err(e.into()),
    };
    if repo.is_worktree() || repo.is_bare() || repo.state() != RepositoryState::Clean {
        return Ok(false);
    }
    let head = repo.head()?;
    let Some(branch) = &item.branch else { return Ok(false) };
    if !head.is_branch() || head.shorthand()? != branch.as_str() {
        return Ok(false);
    }
    let upstream = repo.find_branch(branch, BranchType::Local)?.upstream()?;
    if !upstream.get().is_remote() || head.target() != upstream.get().target() {
        return Ok(false);
    }
    let mut options = StatusOptions::new();
    options.include_untracked(true).include_ignored(false);
    let statuses = repo.statuses(Some(&mut options))?;
    Ok(statuses.is_empty())
}

/// Forks can still point into another session's media after their lineage is gone.
fn safe_files(home: &Path, id: &str, cutoff: DateTime<Utc>) -> Result<bool> {
    for name in [
        "sessions",
        "attachments",
        "browser",
        "browser/recordings",
        "browser/annotations",
        "chat-artifacts",
        "worktree-setup",
        "pi-sessions",
    ] {
        let dir = home.join(name);
        match dir.symlink_metadata() {
            Ok(meta) if store::is_link(&meta) || !meta.is_dir() => return Ok(false),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e.into()),
            _ => {}
        }
        if matches!(name, "attachments" | "browser/recordings" | "browser/annotations")
            && dir.join(id).try_exists()?
        {
            return Ok(false);
        }
    }
    for dir in ["issue-conversations", "worktree-removals"] {
        if home.join(dir).join(format!("{id}.json")).try_exists()? {
            return Ok(false);
        }
    }
    let path = home.join("sessions").join(format!("{id}.jsonl"));
    let file = store::open_regular_nofollow(&path)?;
    Ok(DateTime::<Utc>::from(file.metadata()?.modified()?) <= cutoff)
}

async fn waiting() -> Result<HashSet<String>> {
    let mut held = tasks::unfinished_sessions().await?;
    held.extend(crate::pr_watch::watching().await?);
    for delivery in inbox::expiry_deliveries().await?.iter() {
        if !matches!(delivery.state, DeliveryState::Submitted | DeliveryState::Canceled) {
            held.insert(delivery.session_id.clone());
            held.extend(delivery.from_session_id.clone());
        }
    }
    for draft in crate::drafts::list_drafts().await? {
        for field in ["id", "base", "sessionId", "parentSessionId"] {
            if let Some(id) = draft[field].as_str() {
                held.insert(id.to_owned());
            }
        }
    }
    Ok(held)
}

async fn busy(id: &str) -> bool {
    crate::serve::HUB.awaiting_input(id)
        || crate::serve::HUB.has_session_work(id)
        || crate::terminal::has_session(id)
        || crate::worktree_setup::is_running(id)
        || crate::automations::running(id).await
        || crate::atoms::is_atom(id).await
}

async fn scan(days: u32, now: DateTime<Utc>) -> Result<(Preview, Vec<SessionIndexItem>)> {
    validate(days)?;
    ensure!(days != 0, "Choose an expiry period.");
    let cutoff = now - chrono::Duration::days(days.into());
    let home = store::get_home_app_dir().await?;
    let items = store::cached_index().await?;
    let held = waiting().await?;
    let mut candidates = Vec::new();
    let mut preview = Preview::default();
    for item in items.iter().filter(|i| i.archived) {
        preview.settled += 1;
        let id = &item.session_id;
        if !eligible(item, &items, cutoff)
            || held.contains(id)
            || Path::new(&item.cwd).starts_with(home.join("atoms"))
            || busy(id).await
            || manager().vacant_slot(id).await.is_none()
        {
            continue;
        }
        candidates.push(item.clone());
    }
    let candidates = tokio::task::spawn_blocking(move || {
        let mut checkouts = std::collections::HashMap::new();
        candidates.retain(|row| {
            safe_files(&home, &row.session_id, cutoff).unwrap_or(false)
                && *checkouts
                    .entry((row.cwd.clone(), row.branch.clone()))
                    .or_insert_with(|| safe_checkout(row).unwrap_or(false))
        });
        candidates
    })
    .await?;
    preview.eligible = candidates.len();
    Ok((preview, candidates))
}

pub(crate) async fn preview(days: u32) -> Result<Preview> {
    let (mut preview, candidates) = scan(days, Utc::now()).await?;
    let dir = store::get_sessions_dir().await?;
    tokio::task::spawn_blocking(move || {
        for item in candidates {
            let file = store::open_regular_nofollow(&dir.join(format!("{}.jsonl", item.session_id)))?;
            preview.logs = preview.logs.saturating_add(file.metadata()?.len());
            if preview.titles.len() < 10 {
                preview.titles.push(item.title);
            }
        }
        Ok(preview)
    }).await?
}

async fn expire(item: SessionIndexItem, days: u32, now: DateTime<Utc>, sink: &Sink) -> Result<()> {
    let cutoff = now - chrono::Duration::days(days.into());
    let home = store::get_home_app_dir().await?;
    let id = &item.session_id;
    let row = item.clone();
    if !tokio::task::spawn_blocking(move || safe_checkout(&row).unwrap_or(false)).await? {
        return Ok(());
    }

    let Some(_slot) = manager().vacant_slot(id).await else {
        return Ok(());
    };
    let _issue = crate::issues::creation::writing(&format!("session:{id}")).await;
    let drafts = crate::drafts::DRAFTS_LOCK.lock().await;
    let policy = POLICY.lock().await;
    if read().await? != days {
        return Ok(());
    }
    if busy(id).await || waiting().await?.contains(id) {
        return Ok(());
    }

    let unchanged = |items: &[SessionIndexItem]| {
        items.iter().find(|i| i.session_id == *id).is_some_and(|current| {
            current.cwd == item.cwd
                && current.branch == item.branch
                && current.settled_at == item.settled_at
                && eligible(current, items, cutoff)
        })
    };
    if !unchanged(store::cached_index().await?.as_slice()) || !safe_files(&home, id, cutoff)? {
        return Ok(());
    }
    // A fork or a terminal can start without taking the child slot.
    let Some(quiet) = SendsHeld::try_quiet() else {
        return Ok(());
    };
    crate::session_usage::keep_deleted(id).await?;
    if crate::terminal::has_session(id)
        || !safe_files(&home, id, cutoff)?
        || !store::remove_session_if(id, unchanged).await?
    {
        return Ok(());
    }
    drop(quiet);
    drop(policy);
    drop(drafts);
    if let Err(error) = sink.emit("session_expired", id) {
        eprintln!("[session expiry notification] {error:#}");
    }
    if let Err(error) = inbox::delete_target(id).await {
        eprintln!("[session expiry inbox] {error:#}");
    }
    if let Err(error) = crate::orchestration::questions::forget(id).await {
        eprintln!("[session expiry questions] {error:#}");
    }
    SessionManager::delete_session_data(id).await;
    crate::worktree_setup::forget(id).await;
    store::delete_session_log(id).await
}

async fn sweep(sink: &Sink, now: DateTime<Utc>) -> Result<()> {
    let days = read().await?;
    if days == 0 {
        return Ok(());
    }
    for item in scan(days, now).await?.1 {
        if let Err(error) = expire(item, days, now, sink).await {
            eprintln!("[session expiry] {error:#}");
        }
    }
    Ok(())
}

/// Give reconnecting clients time to report open sessions and unsent drafts.
pub(crate) fn start(sink: Sink) {
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(300)).await;
        loop {
            if let Err(error) = sweep(&sink, Utc::now()).await {
                eprintln!("[session expiry] {error:#}");
            }
            tokio::time::sleep(Duration::from_secs(3600)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{events::ApprovalPolicy, models::ModelId, session::Harness};
    use std::{
        fs,
        sync::{Arc, Mutex as StdMutex},
    };

    fn session(path: &Path) -> SessionIndexItem {
        let cwd = path.to_str().unwrap();
        SessionIndexItem::new(
            &uuid::Uuid::now_v7().to_string(),
            Harness::ClaudeCode,
            cwd,
            cwd,
            None,
            None,
            "test",
            ModelId::new("opus"),
            None,
            ApprovalPolicy::Auto,
            false,
            None,
        )
    }

    #[test]
    fn only_dated_standalone_idle_sessions_qualify() {
        let mut row = session(Path::new("/test"));
        row.archived = true;
        let cutoff = Utc::now() + chrono::Duration::days(1);
        let qualifies = |i: &SessionIndexItem| eligible(i, std::slice::from_ref(i), cutoff);
        assert!(!qualifies(&row));
        row.settled_at = Some(row.modified.clone());
        assert!(qualifies(&row));
        let changes: &[fn(&mut SessionIndexItem)] = &[
            |i| i.status = SessionStatus::InProgress,
            |i| i.status = SessionStatus::Completed,
            |i| i.pinned = true,
            |i| i.archived = false,
            |i| i.worktree_name = Some("tree".into()),
            |i| i.cwd.push_str("/other"),
            |i| i.parent_session_id = Some("parent".into()),
            |i| i.continue_at = Some("later".into()),
            |i| i.seen_at = Some("broken".into()),
            |i| i.modified = "2099-01-01T00:00:00Z".into(),
            |i| i.settled_at = Some("2099-01-01T00:00:00Z".into()),
            |i| i.session_id = "../sessions".into(),
        ];
        for change in changes {
            let mut kept = row.clone();
            change(&mut kept);
            assert!(!qualifies(&kept));
        }
        let mut child = session(Path::new("/test"));
        child.parent_session_id = Some(row.session_id.clone());
        let crew = [row, child];
        assert!(!eligible(&crew[0], &crew, cutoff));
    }

    #[test]
    fn a_dirty_or_unpushed_checkout_stays() {
        let base = std::env::temp_dir().join(uuid::Uuid::now_v7().to_string());
        let repo = git2::Repository::init(&base).unwrap();
        let mut row = session(&base);
        let who = git2::Signature::now("test", "test@example.invalid").unwrap();
        let tree = repo.find_tree(repo.index().unwrap().write_tree().unwrap()).unwrap();
        let first = repo.commit(Some("HEAD"), &who, &who, "initial", &tree, &[]).unwrap();
        let name = repo.head().unwrap().shorthand().unwrap().to_owned();
        row.branch = Some(name.clone());
        assert!(!safe_checkout(&row).unwrap_or(false));
        repo.remote("origin", "file:///unused").unwrap();
        repo.reference("refs/remotes/origin/main", first, false, "test")
            .unwrap();
        repo.find_branch(&name, git2::BranchType::Local)
            .unwrap()
            .set_upstream(Some("origin/main"))
            .unwrap();
        assert!(safe_checkout(&row).unwrap());
        fs::write(base.join("unsaved"), "keep").unwrap();
        assert!(!safe_checkout(&row).unwrap());
        fs::remove_file(base.join("unsaved")).unwrap();
        repo.commit(
            Some("HEAD"),
            &who,
            &who,
            "local",
            &tree,
            &[&repo.find_commit(first).unwrap()],
        )
        .unwrap();
        assert!(!safe_checkout(&row).unwrap());
        drop(tree);
        drop(repo);
        fs::remove_dir_all(base).unwrap();
    }

    #[tokio::test]
    async fn sweep_rechecks_and_deletes_in_an_isolated_home() {
        // The store caches its home for the process. Never redirect another test's writes.
        if std::env::var_os("CARBON_EXPIRY_TEST").is_none() {
            let base = std::env::temp_dir().join(format!("expiry-{}", uuid::Uuid::now_v7()));
            fs::create_dir(&base).unwrap();
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "session_expiry::tests::sweep_rechecks_and_deletes_in_an_isolated_home",
                ])
                .env("CARBON_EXPIRY_TEST", &base)
                .env("HOME", &base)
                .env("CARBON_HOME", base.join("data"))
                .env("CARBON_NO_ANALYTICS", "1")
                .status()
                .unwrap();
            fs::remove_dir_all(base).unwrap();
            assert!(status.success());
            return;
        }
        let base = std::path::PathBuf::from(std::env::var_os("CARBON_EXPIRY_TEST").unwrap());
        let home = store::get_home_app_dir().await.unwrap();
        assert_eq!(home, base.join("data"));
        let events = Arc::new(StdMutex::new(Vec::new()));
        let copy = events.clone();
        let sink = Sink::new(move |event, value| copy.lock().unwrap().push((event.to_owned(), value)));
        let item = session(&base);
        let id = &item.session_id;
        store::append_session_index_item(item.clone()).await.unwrap();
        let log = store::get_session_path(id).await.unwrap();
        fs::write(&log, "").unwrap();
        store::archive_idle(id).await.unwrap();
        let settled = store::get_session_index_item(id).await.unwrap().unwrap();
        assert!(settled.settled_at.is_some());
        let later = Utc::now() + chrono::Duration::days(31);
        assert_eq!(read().await.unwrap(), 0);
        sweep(&sink, later).await.unwrap();
        assert!(log.exists());
        assert!(save(3651).await.is_err());
        save(30).await.unwrap();
        assert_eq!(preview(30).await.unwrap().eligible, 0);
        assert_eq!(scan(30, later).await.unwrap().0.eligible, 1);

        let slot = manager().vacant_slot(id).await.unwrap();
        assert_eq!(scan(30, later).await.unwrap().0.eligible, 0);
        drop(slot);
        let media = home.join("attachments").join(id);
        fs::create_dir_all(&media).unwrap();
        assert_eq!(scan(30, later).await.unwrap().0.eligible, 0);
        fs::remove_dir(media).unwrap();
        crate::drafts::save_draft(serde_json::json!({"id":"draft","base":id}))
            .await
            .unwrap();
        expire(settled.clone(), 30, later, &sink).await.unwrap();
        assert!(log.exists());
        crate::drafts::take("draft").await.unwrap();
        store::set_session_flags(id, None, Some(true), None, None)
            .await
            .unwrap();
        expire(settled.clone(), 30, later, &sink).await.unwrap();
        assert!(!inbox::target_deleted(id).await.unwrap());
        assert!(log.exists());
        store::set_session_flags(id, Some(false), Some(false), None, None)
            .await
            .unwrap();
        assert!(store::get_session_index_item(id)
            .await
            .unwrap()
            .unwrap()
            .settled_at
            .is_none());
        expire(settled.clone(), 30, later, &sink).await.unwrap();
        assert!(log.exists());
        store::archive_idle(id).await.unwrap();
        save(0).await.unwrap();
        expire(settled, 30, later, &sink).await.unwrap();
        assert!(log.exists());
        let bad = home.join("agent-inbox").join("unreadable.json");
        fs::create_dir_all(bad.parent().unwrap()).unwrap();
        fs::write(&bad, "{").unwrap();
        assert!(scan(30, later).await.is_err());
        fs::remove_file(bad).unwrap();

        let queued = session(&base);
        let other = &queued.session_id;
        store::append_session_index_item(queued.clone()).await.unwrap();
        let other_log = store::get_session_path(other).await.unwrap();
        fs::write(&other_log, "").unwrap();
        store::archive_idle(other).await.unwrap();
        inbox::accept(
            &carbon_proto::OperationReceipt {
                request_id: "one".into(),
                operation_id: "one".into(),
                session_id: other.clone(),
                worktree_name: None,
            },
            "still waiting",
            None,
        )
        .await
        .unwrap();
        save(30).await.unwrap();
        sweep(&sink, later).await.unwrap();
        assert!(other_log.exists());
        assert!(!inbox::target_deleted(other).await.unwrap());
        assert!(store::get_session_index_item(id).await.unwrap().is_none());
        assert!(inbox::target_deleted(id).await.unwrap());
        assert!(!log.exists());
        assert!(home.join("deleted-usage.jsonl").exists());
        assert_eq!(
            *events.lock().unwrap(),
            vec![("session_expired".to_string(), serde_json::json!(id))]
        );
    }
}
