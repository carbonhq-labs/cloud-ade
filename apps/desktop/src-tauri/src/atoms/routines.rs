//! `carbon routine`: an Atom's own routines from the command line, over the same
//! store the Atoms page saves to.

use super::{board, BoardTrigger, Routine, RoutineSpec, Subject};
use crate::{
    automations::{describe, find_named, local_timezone, name_from, parse_schedule},
    events::ApprovalPolicy,
    Fail,
};
use anyhow::{anyhow, ensure, Context, Result};
use carbon_proto::{RoutineAction as A, RoutineFields, RoutineRequest};
use serde_json::{json, Value};

/// Answers `carbon routine`. `caller` is the session it runs under, `None` from a
/// terminal, and `mode` that session's permission ceiling, `None` where it has none.
pub(crate) async fn request(request: RoutineRequest, caller: Option<String>, mode: Option<ApprovalPolicy>) -> Result<Value> {
    let service = super::service()?;
    let subjects = super::subjects(service).await;
    let atom = target(&subjects, caller.as_deref(), request.atom.as_deref())?;
    let routines = service.atom(&atom.id).await?.routines;
    let found = |key: &str| find(&routines, key).cloned();
    let failed = |e: Fail| anyhow!("{}", e.0);

    let id = match request.action {
        A::List => {
            let rows: Vec<_> = routines.iter().map(|r| view(atom, r)).collect();
            return Ok(json!({ "atom": atom.name, "routines": rows }));
        }
        A::Create { fields } => {
            board_is_on(&fields)?;
            let spec = created(fields)?;
            allow_check(mode, &spec)?;
            super::save_routine(atom.id.clone(), None, spec).await.map_err(failed)?
        }
        A::Edit { id, fields } => {
            board_is_on(&fields)?;
            let routine = find(&routines, &id)?;
            let mut spec = routine.spec.clone();
            apply(&mut spec, fields)?;
            allow_check(mode, &spec)?;
            super::save_routine_if_current(atom.id.clone(), Some(routine.id.clone()), spec, Some(&routine.spec)).await.map_err(failed)?
        }
        A::Run { id } => {
            let routine = found(&id)?;
            super::run_routine_as(atom.id.clone(), routine.id.clone(), mode).await.map_err(failed)?;
            routine.id
        }
        A::Pause { id } => {
            let routine = found(&id)?;
            super::enable_routine(atom.id.clone(), routine.id.clone(), false).await.map_err(failed)?;
            routine.id
        }
        A::Resume { id } => {
            let routine = found(&id)?;
            super::enable_routine_as(atom.id.clone(), routine.id.clone(), true, mode).await.map_err(failed)?;
            routine.id
        }
        A::Remove { id } => {
            let routine = found(&id)?;
            super::delete_routine(atom.id.clone(), routine.id.clone()).await.map_err(failed)?;
            return Ok(view(atom, &routine));
        }
    };
    let now = service.atom(&atom.id).await?.routines;
    Ok(view(atom, find(&now, &id)?))
}

/// The Atom a caller may act on: its own from an Atom's chat, any one named from a
/// terminal, and none from another session.
fn target<'a>(subjects: &'a [Subject], caller: Option<&str>, named: Option<&str>) -> Result<&'a Subject> {
    let by_name = |key: &str| {
        let names: Vec<_> = subjects.iter().map(|s| s.name.as_str()).collect();
        let hint = if names.is_empty() { "there are none yet".to_owned() } else { format!("there are {}", names.join(", ")) };
        find_named(subjects, key, |s| (&s.id, &s.name), "Atom", &hint)
    };
    let Some(session) = caller else {
        return by_name(named.context("Name the Atom with --atom.")?);
    };
    let own = subjects.iter().find(|s| s.session_id == session).context(
        "Only an Atom can manage routines, from its own chat. Ask the Atom with `carbon session send`, \
         or tell the user to do it on the Atoms page.",
    )?;
    if let Some(key) = named {
        ensure!(
            by_name(key).is_ok_and(|s| s.id == own.id),
            "An Atom manages only its own routines. Ask {key} with `carbon session send`."
        );
    }
    Ok(own)
}

fn find<'a>(routines: &'a [Routine], key: &str) -> Result<&'a Routine> {
    find_named(routines, key, |r| (&r.id, &r.spec.name), "routine", "`carbon routine ls` lists them")
}

/// The server runs a check itself, with no permission card, so a chat that would
/// have had to ask for that command may not hand it over.
pub(super) fn allow_check(mode: Option<ApprovalPolicy>, spec: &RoutineSpec) -> Result<()> {
    if let (Some(mode), Some(_)) = (mode, &spec.check) {
        ensure!(
            mode.rank() >= ApprovalPolicy::Auto.rank(),
            "This routine has a check, a shell command that runs with no permission card. That needs auto \
             or bypassPermissions, and this chat runs in {}. Leave the check out, or ask the user to do \
             this on the Atoms page.",
            mode.as_arg(),
        );
    }
    Ok(())
}

/// Refused here, since a routine on a Board that is off saves fine and never runs.
fn board_is_on(fields: &RoutineFields) -> Result<()> {
    ensure!(fields.board.is_none() || board::backend().is_some(), "Carbon Board is off on this server.");
    Ok(())
}

fn created(fields: RoutineFields) -> Result<RoutineSpec> {
    ensure!(
        fields.schedule.is_some() || fields.board.is_some(),
        "Say when it runs: --schedule, like `daily 09:00`, or --board with a channel."
    );
    let prompt = fields.prompt.clone().context("a routine needs a prompt")?;
    let mut spec = RoutineSpec {
        name: name_from(&prompt),
        prompt,
        // What the editor starts from; a Board routine keeps it unused.
        schedule: parse_schedule("daily 09:00", local_timezone())?,
        check: None,
        board: None,
    };
    apply(&mut spec, fields)?;
    Ok(spec)
}

/// Changes only what `fields` names. Naming a schedule or a channel moves the
/// routine onto it, and drops what only the other kind carries.
fn apply(spec: &mut RoutineSpec, fields: RoutineFields) -> Result<()> {
    ensure!(
        fields.schedule.is_none() || fields.board.is_none(),
        "A routine runs on a schedule or on Board messages, not both."
    );
    if let Some(name) = fields.name {
        spec.name = name;
    }
    if let Some(prompt) = fields.prompt {
        spec.prompt = prompt;
    }
    if let Some(channel) = fields.board {
        spec.board = Some(BoardTrigger { channel, ..spec.board.take().unwrap_or_default() });
        spec.check = None;
    } else if fields.schedule.is_some() {
        spec.board = None;
    }
    let check = fields.check.map(|c| Some(c).filter(|c| !c.trim().is_empty()));
    let filtered = fields.messages.is_some()
        || fields.labels.is_some()
        || fields.schema.is_some()
        || fields.mention.is_some()
        || fields.reply.is_some();
    let Some(trigger) = &mut spec.board else {
        ensure!(!filtered, "Message filters and replies need a Board routine: pass --board with a channel.");
        if let Some(timezone) = fields.timezone {
            spec.schedule.timezone = timezone;
        }
        if let Some(text) = fields.schedule {
            spec.schedule = parse_schedule(&text, spec.schedule.timezone.clone())?;
        }
        if let Some(check) = check {
            spec.check = check;
        }
        return Ok(());
    };
    ensure!(
        !matches!(check, Some(Some(_))) && fields.timezone.is_none(),
        "This routine runs on Board messages. A check or a timezone needs --schedule."
    );
    if let Some(messages) = fields.messages {
        trigger.messages = serde_json::from_value(json!(messages.to_lowercase()))
            .map_err(|_| anyhow!("--messages takes any, threads or replies."))?;
    }
    if let Some(labels) = fields.labels {
        trigger.labels = labels;
    }
    // `normalized` reads an empty one as none, on the save.
    if let Some(schema) = fields.schema {
        trigger.schema = Some(schema);
    }
    if let Some(mention) = fields.mention {
        trigger.mention = Some(mention);
    }
    if let Some(reply) = fields.reply {
        trigger.reply = reply;
    }
    Ok(())
}

fn view(atom: &Subject, r: &Routine) -> Value {
    let clocked = r.spec.board.is_none();
    json!({
        "id": r.id,
        "atom": atom.name,
        "name": r.spec.name,
        "prompt": r.spec.prompt,
        "enabled": r.enabled,
        "pausedFor": r.paused_for,
        "schedule": clocked.then(|| describe(&r.spec.schedule)),
        "timezone": clocked.then_some(&r.spec.schedule.timezone),
        "nextRun": r.next_run,
        "check": r.spec.check,
        "board": r.spec.board,
        "lastRun": r.last,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fields(value: Value) -> RoutineFields {
        serde_json::from_value(value).unwrap()
    }

    fn refusal<T>(result: Result<T>) -> String {
        result.err().expect("refused").to_string()
    }

    #[test]
    fn an_atom_reaches_its_own_routines_and_a_terminal_any_it_names() {
        let subjects = [Subject::test("aaaa1", "Nova"), Subject::test("bbbb2", "Scout")];
        let reached = |caller, named| target(&subjects, caller, named).map(|s| s.name.clone());
        assert_eq!(reached(Some("s-aaaa1"), None).unwrap(), "Nova");
        assert_eq!(reached(Some("s-aaaa1"), Some("nova")).unwrap(), "Nova");
        assert!(refusal(reached(Some("s-aaaa1"), Some("Scout"))).contains("only its own"));
        // A task an Atom started is a session like any other.
        for named in [None, Some("Nova")] {
            assert!(refusal(reached(Some("some-task"), named)).contains("Only an Atom"));
        }
        assert_eq!(reached(None, Some("scout")).unwrap(), "Scout");
        assert_eq!(reached(None, Some("bbbb")).unwrap(), "Scout");
        assert!(refusal(reached(None, None)).contains("--atom"));
        assert!(refusal(reached(None, Some("Milo"))).contains("Nova, Scout"));
    }

    #[test]
    fn a_check_needs_a_chat_that_could_have_run_it_unasked() {
        let checked = created(fields(json!({ "prompt": "Look", "schedule": "every 30m", "check": "gh pr list" }))).unwrap();
        let plain = created(fields(json!({ "prompt": "Look", "schedule": "every 30m", "check": " " }))).unwrap();
        assert_eq!(plain.check, None);
        for mode in [ApprovalPolicy::Plan, ApprovalPolicy::Manual, ApprovalPolicy::DontAsk] {
            assert!(refusal(allow_check(Some(mode), &checked)).contains(mode.as_arg()));
            allow_check(Some(mode), &plain).unwrap();
        }
        allow_check(Some(ApprovalPolicy::Auto), &checked).unwrap();
        allow_check(None, &checked).unwrap();
    }

    #[test]
    fn a_new_routine_says_when_it_runs_and_takes_its_name_from_the_prompt() {
        assert!(refusal(created(fields(json!({ "prompt": "Look" })))).contains("--schedule"));
        assert!(refusal(created(fields(json!({ "prompt": "Look", "schedule": "daily 9:00", "board": "dev" })))).contains("not both"));
        let spec = created(fields(json!({ "prompt": "Sum up my mail\nBriefly", "schedule": "weekly mon 09:00", "timezone": "Europe/Paris" }))).unwrap();
        assert_eq!((spec.name.as_str(), describe(&spec.schedule).as_str()), ("Sum up my mail", "weekly mon 09:00"));
        assert_eq!(spec.schedule.timezone, "Europe/Paris");
    }

    #[test]
    fn an_edit_changes_what_it_names_and_moves_between_clock_and_board() {
        let mut spec = created(fields(json!({ "prompt": "Look", "schedule": "every 6h", "timezone": "UTC", "check": "date" }))).unwrap();
        apply(&mut spec, fields(json!({ "timezone": "Asia/Tokyo" }))).unwrap();
        assert_eq!((describe(&spec.schedule).as_str(), spec.schedule.timezone.as_str(), spec.check.as_deref()), ("every 6h", "Asia/Tokyo", Some("date")));
        assert!(refusal(apply(&mut spec.clone(), fields(json!({ "labels": ["kind=bug"] })))).contains("--board"));

        apply(&mut spec, fields(json!({ "board": "deploys", "messages": "threads", "labels": ["kind=bug"], "mention": "me", "reply": true }))).unwrap();
        assert_eq!(spec.check, None, "a Board routine runs no check");
        // Moving channel keeps the filters.
        apply(&mut spec, fields(json!({ "board": "dev", "mention": "" }))).unwrap();
        let trigger = spec.board.clone().unwrap().normalized().unwrap();
        assert_eq!((trigger.channel.as_str(), trigger.labels.len(), trigger.mention, trigger.reply), ("dev", 1, None, true));
        assert!(refusal(apply(&mut spec.clone(), fields(json!({ "check": "date" })))).contains("--schedule"));
        assert!(refusal(apply(&mut spec.clone(), fields(json!({ "messages": "some" })))).contains("threads"));

        apply(&mut spec, fields(json!({ "schedule": "daily 08:00", "check": "date" }))).unwrap();
        assert!(spec.board.is_none() && spec.check.is_some());
    }
}
