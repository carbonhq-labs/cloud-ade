//! Settings → Threads' "Archive idle threads": archives a thread nobody has
//! touched for the days the reader picked, exactly as the sidebar would, except
//! that its worktree always stays.
//!
//! In the server rather than the app, so it runs with no window open and on a
//! headless machine. Skipped, so nothing goes that somebody is waiting on: a
//! pinned or unread thread, one mid-turn or holding a card, one due an automatic
//! `continue`, an Atom's own chat, one whose pull request is open, and one with
//! crew that any of those hold back. A dev server left running does not count,
//! since none ever ends.

use crate::{
    github,
    session::manager,
    sink::Sink,
    store::{self, SessionIndexItem, SessionStatus},
};
use anyhow::Result;
use chrono::{DateTime, Utc};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    time::Duration,
};

/// Idle time is counted in days, so an hour late is on time.
const SWEEP: Duration = Duration::from_secs(60 * 60);
/// Not at startup, when the app is still reconnecting and restoring its panes.
const FIRST_SWEEP: Duration = Duration::from_secs(5 * 60);
/// How old a repo's pull request list may be before this reads its own.
const FRESH_MARKS: Duration = Duration::from_secs(10 * 60);

/// Starts the one sweep on this server.
pub(crate) fn start(sink: Sink) {
    let every = std::env::var("CARBON_IDLE_SWEEP_MS").ok().and_then(|ms| ms.parse().ok()).map(Duration::from_millis);
    tokio::spawn(async move {
        tokio::time::sleep(every.unwrap_or(FIRST_SWEEP)).await;
        loop {
            if let Err(error) = sweep(&sink).await {
                eprintln!("[idle archive err] {error:#}");
            }
            tokio::time::sleep(every.unwrap_or(SWEEP)).await;
        }
    });
}

async fn sweep(sink: &Sink) -> Result<()> {
    let days = crate::settings::threads().await.archive_days;
    if days == 0 {
        return Ok(());
    }
    let items = store::cached_index().await?;
    let now = Utc::now();
    let mut held = HashSet::new();
    for item in items.iter().filter(|i| !i.archived && idle_for(i, now, days)) {
        if waiting(item).await? {
            held.insert(item.session_id.clone());
        }
    }
    for item in due(&items, &held, now, days) {
        if has_open_pr(item).await {
            continue;
        }
        // The reads above take seconds, and a prompt may have landed in them.
        let id = item.session_id.as_str();
        let still = store::get_session_index_item(id).await?.is_some_and(|i| !i.archived && idle_for(&i, now, days));
        if !still || manager().turn_in_flight(id).await {
            continue;
        }
        store::archive_idle(id).await?;
        crate::follow_archived(id, true).await?;
        let mut changed = vec![id.to_string()];
        changed.extend(store::hidden_descendants(id).await?);
        crate::orchestration::announce_change(&changed, sink).await;
    }
    Ok(())
}

/// Whether nothing has happened in `item` for `days`. A time that will not parse
/// is no reason to archive.
fn idle_for(item: &SessionIndexItem, now: DateTime<Utc>, days: u32) -> bool {
    let at = |stamp: &str| DateTime::parse_from_rfc3339(stamp).ok().map(|t| t.to_utc());
    let Some(modified) = at(&item.modified) else { return false };
    let last = item.seen_at.as_deref().and_then(at).map_or(modified, |seen| seen.max(modified));
    now - last > chrono::Duration::days(days.into())
}

/// The threads to archive, before any pull request is asked about.
///
/// A hidden crew member is never listed, since it goes with its parent, and being
/// unread or pinned does not hold it: nobody reads one on its own.
fn due<'a>(
    items: &'a [SessionIndexItem],
    held: &HashSet<String>,
    now: DateTime<Utc>,
    days: u32,
) -> Vec<&'a SessionIndexItem> {
    let mut crew: HashMap<&str, Vec<&SessionIndexItem>> = HashMap::new();
    for item in items.iter().filter(|i| !i.archived) {
        if let Some(parent) = &item.parent_session_id {
            crew.entry(parent).or_default().push(item);
        }
    }
    let ready = |item: &SessionIndexItem| {
        idle_for(item, now, days)
            && !held.contains(&item.session_id)
            && item.status != SessionStatus::InProgress
            && (item.hidden || (!item.pinned && item.status != SessionStatus::Completed))
    };
    items
        .iter()
        .filter(|i| !i.archived && !i.hidden)
        .filter(|item| {
            // `seen` ends the walk on an index that points at itself.
            let (mut seen, mut left) = (HashSet::new(), vec![*item]);
            while let Some(next) = left.pop() {
                if !seen.insert(next.session_id.as_str()) {
                    continue;
                }
                if !ready(next) {
                    return false;
                }
                left.extend(crew.get(next.session_id.as_str()).into_iter().flatten());
            }
            true
        })
        .collect()
}

/// Whether something is still to come in `item` that its index entry alone may
/// not say.
async fn waiting(item: &SessionIndexItem) -> Result<bool> {
    let id = item.session_id.as_str();
    // Every Atom's chat runs in `<home>/atoms/<id>`, a reset one's old chat too.
    let atoms = store::get_home_app_dir().await?.join("atoms");
    Ok((item.continue_at.is_some() && !item.continue_off)
        || Path::new(&item.project_path).starts_with(atoms)
        || crate::atoms::is_atom(id).await
        || crate::serve::HUB.awaiting_input(id)
        || manager().turn_in_flight(id).await)
}

/// Whether the thread's branch has an open pull request, a list that cannot be
/// read counting as yes. A branch no remote has cannot have one, which spares `gh`.
async fn has_open_pr(item: &SessionIndexItem) -> bool {
    let Some(branch) = item.branch.as_deref() else { return false };
    let cwd = item.project_path.as_str();
    if !crate::git::on_a_remote(cwd, branch).await || crate::git::default_branch(cwd).await.as_deref() == Some(branch) {
        return false;
    }
    match github::shared_marks(cwd, FRESH_MARKS).await {
        Ok(marks) => marks.iter().any(|m| m.state == github::PrMarkState::Open && m.head_ref_name == branch),
        // Read off `gh`, which knows SSH host aliases and GitHub Enterprise.
        Err(why) if github::off_github(&why) => false,
        Err(why) => {
            eprintln!("[idle archive] kept {}, its pull request could not be read: {why}", item.session_id);
            true
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn now() -> DateTime<Utc> {
        "2026-12-23T12:00:00Z".parse().unwrap()
    }

    fn item(id: &str, edit: impl FnOnce(&mut SessionIndexItem)) -> SessionIndexItem {
        let mut item: SessionIndexItem = serde_json::from_value(serde_json::json!({
            "sessionId": id, "harness": "claude_code", "cwd": "/p", "projectPath": "/p", "branch": null,
            "worktreeName": null, "title": id, "model": "opus", "created": "2026-12-01T12:00:00Z",
            "modified": "2026-12-01T12:00:00Z", "archived": false, "pinned": false,
        }))
        .unwrap();
        edit(&mut item);
        item
    }

    fn archived(items: &[SessionIndexItem], held: &[&str]) -> Vec<String> {
        let held = held.iter().map(|id| id.to_string()).collect();
        due(items, &held, now(), 7).into_iter().map(|i| i.session_id.clone()).collect()
    }

    #[test]
    fn only_a_read_unpinned_thread_past_the_days_goes() {
        let items = [
            item("old", |_| {}),
            item("recent", |i| i.modified = "2026-12-20T12:00:00Z".into()),
            item("pinned", |i| i.pinned = true),
            item("unread", |i| i.status = SessionStatus::Completed),
            item("running", |i| i.status = SessionStatus::InProgress),
            item("archived", |i| i.archived = true),
            item("held", |_| {}),
            item("unreadable", |i| i.modified = "yesterday".into()),
        ];
        assert_eq!(archived(&items, &["held"]), ["old"]);
    }

    /// Reading an old thread, or bringing it back, starts its days again. Without
    /// that the next sweep would take it straight back.
    #[test]
    fn reading_or_bringing_back_a_thread_starts_its_days_again() {
        let items = [
            item("read", |i| i.seen_at = Some("2026-12-22T12:00:00Z".into())),
            item("read_long_ago", |i| i.seen_at = Some("2026-12-02T12:00:00Z".into())),
        ];
        assert_eq!(archived(&items, &[]), ["read_long_ago"]);
    }

    #[test]
    fn crew_still_going_holds_its_whole_chain() {
        let under = |parent: &str| { let parent = parent.to_string(); move |i: &mut SessionIndexItem| i.parent_session_id = Some(parent) };
        let items = [
            item("top", |_| {}),
            item("mid", under("top")),
            item("leaf", |i| { under("mid")(i); i.modified = "2026-12-22T12:00:00Z".into() }),
            item("idle_top", |_| {}),
            // Unread for good, since only the crew draws it, and never listed itself.
            item("reviewer", |i| { under("idle_top")(i); i.hidden = true; i.status = SessionStatus::Completed }),
            item("busy_top", |_| {}),
            item("busy_reviewer", |i| { under("busy_top")(i); i.hidden = true }),
        ];
        assert_eq!(archived(&items, &["busy_reviewer"]), ["idle_top"]);
    }

    #[test]
    fn an_index_pointing_at_itself_still_answers() {
        let items = [
            item("a", |i| i.parent_session_id = Some("b".into())),
            item("b", |i| i.parent_session_id = Some("a".into())),
        ];
        assert_eq!(archived(&items, &[]), ["a", "b"]);
    }
}
