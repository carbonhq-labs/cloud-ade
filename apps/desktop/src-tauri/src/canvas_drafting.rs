//! Who is still working on a canvas draft, so Keep and Discard wait for the agent to stop (#194).
//!
//! A draft's owner is a session id. For a session of this server its turn and its subagents say.
//! For any other, only its commands do, and [`QUIET`] after the last one it counts as stopped. The
//! server that runs it repeats every [`RENEW`] that it still works and says when it is done: that
//! server has just reached this one, while this one may have no way back to it. One that never
//! says so — older, gone, or asked from a terminal — leaves the quiet period to end the draft.

use crate::events::{AgentEvent, AgentEventPayload, BackgroundTask};
use crate::harness::Harness;
use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::Duration;
use tokio::sync::Notify;
use tokio::time::Instant;

/// Long enough for an agent to write its next command, which can take a minute or two for a page of HTML. The
/// board offers Stop meanwhile, which brings the buttons at once.
pub(crate) const QUIET: Duration = if cfg!(test) { Duration::from_millis(1500) } else { Duration::from_secs(120) };

/// One of these can go missing before [`QUIET`] is over.
const RENEW: Duration = Duration::from_secs(40);

/// Claude Code opens a turn as soon as a subagent ends, to report on it. This spans the gap.
const REPORT_BACK: Duration = if cfg!(test) { Duration::from_millis(500) } else { Duration::from_secs(10) };

#[derive(Default)]
struct Owner {
    /// The child the next two belong to, by its status: what a replaced one left says nothing.
    child: usize,
    /// Claude Code lists a subagent that still runs, so one listed holds the draft until it ends.
    agents: bool,
    /// Subagents other harnesses started and have not reported done. They can go unreported, so at
    /// a turn's end these only buy a quiet period.
    helpers: HashSet<String>,
    quiet_at: Option<Instant>,
}

static OWNERS: LazyLock<Mutex<HashMap<String, Owner>>> = LazyLock::new(Default::default);

/// Rung when an owner may have stopped, for the reports to other machines.
static STOPPED_WORK: Notify = Notify::const_new();

fn lock_owners() -> MutexGuard<'static, HashMap<String, Owner>> {
    OWNERS.lock().unwrap_or_else(|e| e.into_inner())
}

/// Never a shell: a dev server does not end, and one that drafts is held by its commands.
fn is_agent(task: &BackgroundTask) -> bool {
    matches!(task.task_type.as_str(), "local_agent" | "local_workflow")
}

/// Follows an owner's subagents. `child` tells one child of a session from the next.
pub(crate) fn observe(event: &AgentEvent, child: usize) {
    let mut owners = lock_owners();
    let mut owner = owners.get_mut(&event.session_id);
    if let Some(owner) = owner.as_mut().filter(|owner| owner.child != child) {
        (owner.child, owner.agents) = (child, false);
        owner.helpers.clear();
    }
    let started = match (&event.payload, &event.subagent) {
        (AgentEventPayload::BackgroundTasksChanged { tasks }, _) => {
            let agents = tasks.iter().any(is_agent);
            match owner {
                Some(owner) => {
                    let ended = std::mem::replace(&mut owner.agents, agents) && !agents;
                    for task in tasks {
                        owner.helpers.remove(&task.task_id);
                    }
                    if ended {
                        drop(owners);
                        hold(&event.session_id, REPORT_BACK);
                    }
                }
                None if agents => {
                    owners.insert(event.session_id.clone(), Owner { child, agents, ..Owner::default() });
                }
                None => {}
            }
            return;
        }
        (AgentEventPayload::SubagentCompleted { .. }, Some(run)) => {
            if let Some(owner) = owner {
                owner.helpers.remove(&run.id);
            }
            return;
        }
        (AgentEventPayload::SubagentStarted { .. } | AgentEventPayload::ToolCallStarted { .. }, Some(run))
            if event.harness != Harness::ClaudeCode => run.id.clone(),
        _ => return,
    };
    let owner = owners.entry(event.session_id.clone()).or_default();
    owner.child = child;
    owner.helpers.insert(started);
}

/// A child that exited took its subagents along.
pub(crate) fn child_gone(owner: &str, child: usize) {
    let mut owners = lock_owners();
    let Some(held) = owners.get_mut(owner).filter(|held| held.child == child) else { return };
    held.helpers.clear();
    if std::mem::take(&mut held.agents) {
        drop(owners);
        // For a session that already has its next child, whose turn may never come to an end here.
        hold(owner, REPORT_BACK);
    }
}

/// Whether a turn or a listed subagent of `owner` runs here, which will end the draft itself.
/// Read off the index: a turn's end holds the session's own lock while it waits on the draft's.
async fn at_work(owner: &str) -> bool {
    subagents(owner)
        || crate::store::get_session_index_item(owner)
            .await
            .ok()
            .flatten()
            .is_some_and(|item| item.status == crate::store::SessionStatus::InProgress)
}

pub(crate) fn subagents(owner: &str) -> bool {
    lock_owners().get(owner).is_some_and(|owner| owner.agents)
}

pub(crate) async fn drafting(owner: &str) -> bool {
    lock_owners().get(owner).is_some_and(|owner| owner.quiet_at.is_some()) || at_work(owner).await
}

/// Whether `owner` only counts as drafting for what it does without a turn.
pub(crate) fn past_its_turn(owner: &str) -> bool {
    lock_owners().get(owner).is_some_and(|owner| owner.agents || owner.quiet_at.is_some())
}

/// A sign of an owner that may have nothing here to say when it is done.
pub(crate) async fn seen(owner: &str) {
    if !at_work(owner).await {
        hold(owner, QUIET);
    }
}

/// Counts `owner` as drafting for `time` more, then leaves its drafts to the reader.
fn hold(owner: &str, time: Duration) {
    let until = Instant::now() + time;
    let mut owners = lock_owners();
    let held = owners.entry(owner.to_owned()).or_default();
    if held.quiet_at.replace(held.quiet_at.map_or(until, |before| before.max(until))).is_some() {
        return;
    }
    drop(owners);
    let owner = owner.to_owned();
    tokio::spawn(async move {
        loop {
            let until = {
                let mut owners = lock_owners();
                let Some(held) = owners.get_mut(&owner) else { return };
                match held.quiet_at {
                    Some(until) if until > Instant::now() => until,
                    Some(_) => {
                        held.quiet_at = None;
                        break;
                    }
                    None => return,
                }
            };
            tokio::time::sleep_until(until).await;
        }
        crate::canvas_commands::rest_quiet(&owner).await;
        STOPPED_WORK.notify_waiters();
    });
}

/// The turn is over. Whether something it started may still be drafting.
pub(crate) fn outlived(owner: &str) -> bool {
    let mut owners = lock_owners();
    let Some(held) = owners.get_mut(owner) else { return false };
    if held.agents {
        return true;
    }
    if !held.helpers.is_empty() {
        drop(owners);
        hold(owner, QUIET);
        return true;
    }
    owners.remove(owner);
    false
}

/// Nothing has been heard of `owner` for a quiet period: neither has any helper it left.
pub(crate) fn forget_helpers(owner: &str) {
    let mut owners = lock_owners();
    let Some(held) = owners.get_mut(owner) else { return };
    held.helpers.clear();
    if !held.agents && held.quiet_at.is_none() {
        owners.remove(owner);
    }
}

pub(crate) fn stopped_work() {
    STOPPED_WORK.notify_waiters();
}

/// The other half: telling a machine whose canvas an agent of this one drafts on.
#[cfg(any(feature = "serve", feature = "desktop"))]
mod telling {
    use super::*;
    use carbon_proto::{canvas::CanvasCommand, Request};
    use serde_json::{json, Value};

    /// The machines being told, by owner, with how many commands went there.
    static TELLING: LazyLock<Mutex<HashMap<(String, String), u64>>> = LazyLock::new(Default::default);

    /// The owner a forwarded command drafts for, where this server will know when it is done.
    pub(crate) async fn owner_of(request: &Request) -> Option<String> {
        let Request::Canvas(canvas) = request else { return None };
        let CanvasCommand::Preview { session: Some(owner), .. } = &canvas.command else { return None };
        at_work(owner).await.then(|| owner.clone())
    }

    /// Keeps `machine` told of `owner` until it stops or has nothing left there.
    pub(crate) fn keep_told(machine: &str, owner: String) {
        let key = (machine.to_owned(), owner);
        let mut telling = TELLING.lock().unwrap();
        if let Some(commands) = telling.get_mut(&key) {
            *commands += 1;
            return;
        }
        telling.insert(key.clone(), 0);
        tokio::spawn(async move {
            let mut told = Instant::now();
            loop {
                // Listening before the look, or a stop in between would wait for the next renewal.
                let stop = STOPPED_WORK.notified();
                tokio::pin!(stop);
                stop.as_mut().enable();
                let working = drafting(&key.1).await;
                if working && told.elapsed() < RENEW {
                    let _ = tokio::time::timeout_at(told + RENEW, stop).await;
                    continue;
                }
                let commands = TELLING.lock().unwrap()[&key];
                let answer = tell(&key.0, &key.1, working).await;
                told = Instant::now();
                let nothing_there = match answer {
                    Ok(held) => held == Value::Bool(false),
                    Err(error) => error.contains("unknown command"),
                };
                let mut telling = TELLING.lock().unwrap();
                if (!working || nothing_there) && telling[&key] == commands {
                    telling.remove(&key);
                    return;
                }
            }
        });
    }

    async fn tell(machine: &str, owner: &str, working: bool) -> Result<Value, String> {
        let saved = crate::machines::on(machine).await?;
        let args = json!({ "sessionId": owner, "working": working });
        tokio::time::timeout(crate::machines::SWEEP, crate::machines::call(&saved, "canvas_owner_working", args))
            .await
            .unwrap_or_else(|_| Err("no answer".into()))
    }

    /// What another server says of an owner it runs. Whether anything of that owner's is held here.
    pub(crate) async fn told(owner: &str, working: bool) -> bool {
        if !working {
            crate::canvas_commands::rest_previews(owner).await;
            return false;
        }
        let held = crate::canvas_commands::holds_for(owner).await;
        if held {
            hold(owner, QUIET);
        }
        held
    }
}
#[cfg(any(feature = "serve", feature = "desktop"))]
pub(crate) use telling::{keep_told, owner_of, told};
