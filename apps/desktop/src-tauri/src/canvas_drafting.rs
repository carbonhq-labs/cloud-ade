//! Who is still working on a canvas draft, so Keep and Discard wait for the agent to stop (#194).
//!
//! A draft's owner is a session id. For a session of this server its turn and its subagents say.
//! For any other, only its commands do, and [`QUIET`] after the last one it counts as stopped. The
//! server that runs it repeats every [`RENEW`] that it still works and says when it is done: that
//! server has just reached this one, while this one may have no way back to it. One that never
//! says so — older, gone, or asked from a terminal — leaves the quiet period to end the draft.
//!
//! The end is the one report that must arrive, or a stop of one turn covers the next: it is tried
//! again, and goes ahead of the owner's next command.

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

/// How long a stop outlasts the last word from its owner's server, which may only be cut off.
pub(crate) const VOUCHED: Duration = if cfg!(test) { Duration::from_millis(4500) } else { Duration::from_secs(30 * 60) };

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
    /// Another server has said that it runs this one.
    vouched: bool,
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
pub(crate) async fn at_work(owner: &str) -> bool {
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

pub(crate) fn vouched(owner: &str) -> bool {
    lock_owners().get(owner).is_some_and(|owner| owner.vouched)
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

/// The owner is done, whatever it starts next: every machine told of it is to hear so.
pub(crate) fn ended(_owner: &str) {
    #[cfg(any(feature = "serve", feature = "desktop"))]
    telling::mark_ended(_owner);
}

/// The other half: telling a machine whose canvas an agent of this one drafts on.
#[cfg(any(feature = "serve", feature = "desktop"))]
mod telling {
    use super::*;
    use carbon_proto::{canvas::CanvasCommand, Request};
    use serde_json::{json, Value};
    use std::sync::Arc;

    /// An end nobody heard is said again this often, for [`QUIET`]. After that the canvas's server
    /// has worked it out alone, and only a stop there is left for the next command to clear.
    const RETRY: Duration = if cfg!(test) { Duration::from_millis(300) } else { Duration::from_secs(5) };

    type Key = (String, String);

    /// What a machine was told of an owner. Kept once made: no entry means this server may have
    /// restarted before it could say that an earlier turn ended.
    #[derive(Default)]
    struct Told {
        commands: u64,
        /// An end still to be said, and since when.
        ended: Option<Instant>,
        running: bool,
        /// One report at a time, so that no command overtakes an end on its way.
        turn: Arc<tokio::sync::Mutex<()>>,
    }

    static TELLING: LazyLock<Mutex<HashMap<Key, Told>>> = LazyLock::new(Default::default);

    pub(super) fn mark_ended(owner: &str) {
        for (_, told) in TELLING.lock().unwrap().iter_mut().filter(|((_, told), _)| told == owner) {
            told.ended = Some(Instant::now());
        }
    }

    /// Before a command goes to `machine`: any end of its owner's still to be said there, or that
    /// would land on the draft the command makes. Answers the owner if this server runs it now.
    pub(crate) async fn say_first(machine: &str, request: &Request) -> anyhow::Result<Option<String>> {
        let Request::Canvas(canvas) = request else { return Ok(None) };
        let CanvasCommand::Preview { session: Some(owner), .. } = &canvas.command else { return Ok(None) };
        let working = at_work(owner).await;
        let key = (machine.to_owned(), owner.clone());
        if working {
            let unknown = || Told { ended: Some(Instant::now()), ..Told::default() };
            TELLING.lock().unwrap().entry(key.clone()).or_insert_with(unknown);
        }
        say_end(&key).await.map_err(anyhow::Error::msg)?;
        Ok(working.then_some(key.1))
    }

    async fn say_end(key: &Key) -> Result<(), String> {
        let Some(turn) = TELLING.lock().unwrap().get(key).map(|told| told.turn.clone()) else { return Ok(()) };
        let _turn = turn.lock().await;
        let Some(since) = TELLING.lock().unwrap()[key].ended else { return Ok(()) };
        tell(key, false).await?;
        let mut telling = TELLING.lock().unwrap();
        let ended = &mut telling.get_mut(key).unwrap().ended;
        // Not one marked meanwhile.
        ended.take_if(|ended| *ended == since);
        Ok(())
    }

    /// Keeps `machine` told of `owner` until it stops or has nothing left there.
    pub(crate) fn keep_told(machine: &str, owner: String) {
        let key = (machine.to_owned(), owner);
        let mut telling = TELLING.lock().unwrap();
        let told = telling.entry(key.clone()).or_default();
        told.commands += 1;
        if !std::mem::replace(&mut told.running, true) {
            tokio::spawn(report(key));
        }
    }

    async fn report(key: Key) {
        let mut renewed: Option<Instant> = None;
        loop {
            // Listening before the look, or a stop in between would wait for the next renewal.
            let stop = STOPPED_WORK.notified();
            tokio::pin!(stop);
            stop.as_mut().enable();
            let working = drafting(&key.1).await;
            let (commands, ended) = {
                let mut telling = TELLING.lock().unwrap();
                let told = telling.get_mut(&key).unwrap();
                if !working {
                    told.ended.get_or_insert_with(Instant::now);
                }
                (told.commands, told.ended)
            };
            let over = if let Some(since) = ended {
                if say_end(&key).await.is_err() && since.elapsed() < QUIET {
                    tokio::time::sleep(RETRY).await;
                    continue;
                }
                true
            } else if let Some(next) = renewed.map(|at| at + RENEW).filter(|next| *next > Instant::now()) {
                let _ = tokio::time::timeout_at(next, stop).await;
                continue;
            } else {
                let turn = TELLING.lock().unwrap()[&key].turn.clone();
                let _turn = turn.lock().await;
                renewed = Some(Instant::now());
                tell(&key, true).await == Ok(false)
            };
            let mut telling = TELLING.lock().unwrap();
            let told = telling.get_mut(&key).unwrap();
            // An end marked meanwhile is the next round's. One given up on is the next command's.
            if over && told.commands == commands && (told.ended.is_none() || told.ended == ended) {
                told.running = false;
                return;
            }
        }
    }

    /// Whether anything of the owner's is held there. A server from before this command has
    /// no use for it.
    async fn tell((machine, owner): &Key, working: bool) -> Result<bool, String> {
        let saved = crate::machines::on(machine).await?;
        let args = json!({ "sessionId": owner, "working": working });
        let answer = tokio::time::timeout(crate::machines::SWEEP, crate::machines::call(&saved, "canvas_owner_working", args)).await;
        match answer.unwrap_or_else(|_| Err(format!("{} did not answer in time", saved.name))) {
            Ok(held) => Ok(held != Value::Bool(false)),
            Err(error) if error.contains("unknown command") => Ok(false),
            Err(error) => Err(error),
        }
    }

    /// What another server says of an owner it runs. Whether anything of that owner's is held here.
    /// Never of one in this server's own index, whose work is known here.
    pub(crate) async fn told(owner: &str, working: bool) -> bool {
        if crate::store::get_session_index_item(owner).await.is_ok_and(|item| item.is_some()) {
            return false;
        }
        if !working {
            crate::canvas_commands::rest_previews(owner).await;
            return false;
        }
        let held = crate::canvas_commands::holds_for(owner).await;
        if held {
            hold(owner, QUIET);
            lock_owners().entry(owner.to_owned()).or_default().vouched = true;
            crate::canvas_commands::vouch_for_stops(owner);
        }
        held
    }
}
#[cfg(any(feature = "serve", feature = "desktop"))]
pub(crate) use telling::{keep_told, say_first, told};
