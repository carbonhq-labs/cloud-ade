//! Settings → Threads' "Archive idle threads": archives a thread nobody has
//! touched for the days the reader picked, exactly as the sidebar would, except
//! that its worktree always stays.
//!
//! In the server rather than the app, so it runs with no window open and on a
//! headless machine. Kept, so nothing goes that somebody is waiting on:
//! - a pinned or unread thread, and one on screen, which the app keeps stamping
//! - one mid-turn, holding a card, due an automatic `continue`, cut off mid-turn,
//!   with mail on its way or in an unfinished delegated task
//! - one whose branch has an open pull request, or that watches one
//! - one with crew that any of these keep, and crew whose parent is still in use
//! - an Atom's own chat
//!
//! A dev server left running does not count, since none ever ends.

use crate::{
    github,
    orchestration::{inbox, tasks},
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

/// When a thread counts as idle.
struct Idle {
    now: DateTime<Utc>,
    days: u32,
    /// When archiving was turned on. Days count from no earlier, since nothing
    /// recorded when a thread was last looked at before then.
    since: Option<DateTime<Utc>>,
}

fn at(stamp: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(stamp).ok().map(|t| t.to_utc())
}

impl Idle {
    /// Whether nothing has happened in `item` for the days. A time that will not
    /// parse is no reason to archive.
    fn covers(&self, item: &SessionIndexItem) -> bool {
        let Some(modified) = at(&item.modified) else { return false };
        let last = [item.seen_at.as_deref().and_then(at), self.since].into_iter().flatten().fold(modified, DateTime::max);
        self.now - last > chrono::Duration::days(self.days.into())
    }
}

async fn sweep(sink: &Sink) -> Result<()> {
    let settings = crate::settings::read().await;
    let days = settings.threads.archive_days;
    if days == 0 {
        return Ok(());
    }
    let idle = Idle { now: Utc::now(), days, since: settings.idle_archive_since.as_deref().and_then(at) };
    let items = store::cached_index().await?;
    let waiting = waiting(items.iter().filter(|i| !i.archived && idle.covers(i))).await?;

    // Asked last, since each repo costs a `gh` call, and of a thread's whole crew:
    // a member's open pull request keeps its parent.
    let mut open_prs = HashSet::new();
    let family: HashSet<&str> = due(&items, &waiting, &open_prs, &idle).into_iter().flat_map(|i| below(&items, i)).map(|i| i.session_id.as_str()).collect();
    for item in items.iter().filter(|i| family.contains(i.session_id.as_str())) {
        if has_open_pr(item).await {
            open_prs.insert(item.session_id.clone());
        }
    }

    for item in due(&items, &waiting, &open_prs, &idle) {
        let id = item.session_id.as_str();
        // The reads above take seconds, and a prompt, a pin or a view may have
        // landed in them. With sends held, what is read now still stands below.
        let Some(_held) = crate::session::SendsHeld::once_quiet().await else { continue };
        let items = store::cached_index().await?;
        let Some(item) = items.iter().find(|i| i.session_id == id) else { continue };
        let waiting = self::waiting(below(&items, item).into_iter().chain(above(&items, item))).await?;
        if !due(&items, &waiting, &open_prs, &idle).iter().any(|i| i.session_id == id) {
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

/// `item` and the unarchived crew under it, at any depth. An index pointing at
/// itself ends the walk.
fn below<'a>(items: &'a [SessionIndexItem], item: &'a SessionIndexItem) -> Vec<&'a SessionIndexItem> {
    let mut crew: HashMap<&str, Vec<&SessionIndexItem>> = HashMap::new();
    for item in items.iter().filter(|i| !i.archived) {
        if let Some(parent) = &item.parent_session_id {
            crew.entry(parent).or_default().push(item);
        }
    }
    let (mut seen, mut found, mut left) = (HashSet::new(), Vec::new(), vec![item]);
    while let Some(next) = left.pop() {
        if seen.insert(next.session_id.as_str()) {
            found.push(next);
            left.extend(crew.get(next.session_id.as_str()).into_iter().flatten());
        }
    }
    found
}

/// The unarchived threads `item` was started from, nearest first.
fn above<'a>(items: &'a [SessionIndexItem], item: &'a SessionIndexItem) -> Vec<&'a SessionIndexItem> {
    let (mut seen, mut found, mut next) = (HashSet::from([item.session_id.as_str()]), Vec::new(), item);
    while let Some(parent) = items.iter().find(|i| !i.archived && Some(&i.session_id) == next.parent_session_id.as_ref()) {
        if !seen.insert(parent.session_id.as_str()) {
            break;
        }
        found.push(parent);
        next = parent;
    }
    found
}

/// The threads to archive.
///
/// A hidden crew member is never listed, since it goes with its parent, and being
/// unread or pinned does not hold it: nobody reads one on its own.
fn due<'a>(
    items: &'a [SessionIndexItem],
    waiting: &HashSet<String>,
    open_prs: &HashSet<String>,
    idle: &Idle,
) -> Vec<&'a SessionIndexItem> {
    let in_use = |i: &SessionIndexItem| {
        !idle.covers(i) || i.status == SessionStatus::InProgress || waiting.contains(&i.session_id)
    };
    let ready = |i: &SessionIndexItem| {
        !in_use(i)
            && !open_prs.contains(&i.session_id)
            && (i.hidden || (!i.pinned && i.status != SessionStatus::Completed))
    };
    // A parent this index never held is on another machine, and may message its
    // crew any day. Deleting one here detaches its crew, so none is merely gone.
    let ids: HashSet<&str> = items.iter().map(|i| i.session_id.as_str()).collect();
    let parent_elsewhere = |i: &SessionIndexItem| i.parent_session_id.as_deref().is_some_and(|p| !ids.contains(p));
    items
        .iter()
        .filter(|i| !i.archived && !i.hidden && ready(i) && !parent_elsewhere(i))
        .filter(|i| below(items, i).into_iter().all(ready) && !above(items, i).into_iter().any(in_use))
        .collect()
}

/// Which of `items` something is still to come in, that their index entries
/// alone may not say.
async fn waiting(items: impl Iterator<Item = &SessionIndexItem>) -> Result<HashSet<String>> {
    // Every Atom's chat runs in `<home>/atoms/<id>`, a reset one's old chat too.
    let atoms = store::get_home_app_dir().await?.join("atoms");
    let mut busy = tasks::unfinished_sessions().await?;
    busy.extend(inbox::recipients_waiting().await?);
    busy.extend(crate::pr_watch::watching().await?);
    let mut found = HashSet::new();
    for item in items {
        let id = item.session_id.as_str();
        let cut_off = match &item.interruption {
            Some(i) if i.resumed_at.is_none() => !crate::recovery::is_acknowledged(id, &i.id).await,
            _ => false,
        };
        if cut_off
            || busy.contains(id)
            || (item.continue_at.is_some() && !item.continue_off)
            || Path::new(&item.project_path).starts_with(&atoms)
            || crate::atoms::is_atom(id).await
            || crate::serve::HUB.awaiting_input(id)
            || manager().turn_in_flight(id).await
        {
            found.insert(id.to_string());
        }
    }
    Ok(found)
}

/// Whether the thread's branch has an open pull request, a list that cannot be
/// read counting as yes. A branch no remote has cannot have one, which spares `gh`.
async fn has_open_pr(item: &SessionIndexItem) -> bool {
    let cwd = item.project_path.as_str();
    let mut branches: Vec<String> = item.branch.iter().cloned().collect();
    // The record keeps a worktree's first branch, where its agent may have
    // switched to another and opened the pull request from there.
    if item.worktree_name.is_some() && !item.worktree_removed {
        branches.extend(crate::git::head_branch(&item.cwd).await.filter(|head| Some(head) != item.branch.as_ref()));
    }
    let default = crate::git::default_branch(cwd).await;
    for branch in branches.iter().filter(|b| default.as_ref() != Some(b)) {
        if !crate::git::on_a_remote(cwd, branch).await {
            continue;
        }
        match github::branch_has_open_pr(cwd, branch, FRESH_MARKS).await {
            Ok(false) => {}
            Ok(true) => return true,
            // Read off `gh`, which knows SSH host aliases and GitHub Enterprise.
            Err(why) if github::off_github(&why) => return false,
            Err(why) => {
                eprintln!("[idle archive] kept {}, its pull request could not be read: {why}", item.session_id);
                return true;
            }
        }
    }
    false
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

    fn week() -> Idle {
        Idle { now: now(), days: 7, since: None }
    }

    fn set(ids: &[&str]) -> HashSet<String> {
        ids.iter().map(|id| id.to_string()).collect()
    }

    fn archived(items: &[SessionIndexItem], waiting: &[&str]) -> Vec<String> {
        due(items, &set(waiting), &set(&[]), &week()).into_iter().map(|i| i.session_id.clone()).collect()
    }

    fn under(parent: &str) -> impl Fn(&mut SessionIndexItem) {
        let parent = parent.to_string();
        move |i| i.parent_session_id = Some(parent.clone())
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

    #[test]
    fn a_members_open_pull_request_keeps_its_parent_and_not_its_siblings() {
        let items = [
            item("top", |_| {}),
            item("with_pr", under("top")),
            item("merged", under("top")),
            item("lone", |_| {}),
            item("hidden_pr", |i| { under("lone")(i); i.hidden = true }),
        ];
        let ids: Vec<_> = due(&items, &set(&[]), &set(&["with_pr", "hidden_pr"]), &week()).iter().map(|i| i.session_id.as_str()).collect();
        assert_eq!(ids, ["merged"]);
    }

    /// Mail to an archived member waits until somebody brings it back.
    #[test]
    fn crew_stays_while_its_parent_is_in_use() {
        let items = [
            item("daily", |i| i.modified = "2026-12-22T12:00:00Z".into()),
            item("its_crew", under("daily")),
            item("asked", |_| {}),
            item("asked_crew", under("asked")),
            item("remote_crew", under("on another machine")),
            item("archived_top", |i| i.archived = true),
            item("left_behind", under("archived_top")),
        ];
        assert_eq!(archived(&items, &["asked"]), ["left_behind"]);
    }

    #[test]
    fn days_count_from_when_archiving_was_turned_on() {
        let items = [item("old", |_| {})];
        let on = |since: &str| Idle { since: at(since), ..week() };
        assert!(due(&items, &set(&[]), &set(&[]), &on("2026-12-20T12:00:00Z")).is_empty());
        assert_eq!(due(&items, &set(&[]), &set(&[]), &on("2026-12-10T12:00:00Z")).len(), 1);
    }
}
