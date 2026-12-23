use carbon_proto::{Request, Response, RoutineAction, RoutineFields, RoutineRequest};
use clap::{ArgAction, Args, Subcommand};
use serde_json::Value;

use super::automation::{next, print_json, str_of, SCHEDULE_HELP};
use super::{parent_session_id, send, unexpected};

#[derive(Args)]
pub struct RoutineArgs {
    #[command(subcommand)]
    command: RoutineCommand,
    /// The Atom, from a terminal: its name, id or an id prefix. An Atom acts on its own routines and needs none.
    #[arg(long, global = true, value_name = "ATOM")]
    atom: Option<String>,
}

#[derive(Subcommand)]
enum RoutineCommand {
    /// Add a routine: a prompt sent into the Atom's own chat, on a schedule or on Board messages.
    New(NewRoutine),
    /// List the Atom's routines with their trigger and last result. Use --json for the next run.
    Ls(RoutineLs),
    /// Change a routine. Only the flags given change.
    Edit(EditRoutine),
    /// Start a run now, its check included. The schedule is left alone.
    Run(RoutineRef),
    /// Stop a routine running until resumed.
    Pause(RoutineRef),
    /// Run it again, from the next occurrence after now.
    Resume(RoutineRef),
    /// Delete a routine.
    Rm(RoutineRef),
}

#[derive(Args)]
struct NewRoutine {
    /// What the Atom is asked on each run.
    prompt: String,
    /// Its name on the Atoms page. Defaults to the prompt's first line.
    #[arg(long)]
    name: Option<String>,
    #[command(flatten)]
    trigger: Trigger,
}

#[derive(Args)]
struct EditRoutine {
    /// The routine: its id, an id prefix or its name.
    id: String,
    #[arg(long)]
    prompt: Option<String>,
    #[arg(long)]
    name: Option<String>,
    /// Remove its check, so every run wakes the Atom.
    #[arg(long, conflicts_with = "check")]
    no_check: bool,
    #[command(flatten)]
    trigger: Trigger,
}

#[derive(Args)]
struct Trigger {
    #[arg(long, conflicts_with = "board", help = format!("When it runs: {SCHEDULE_HELP}"))]
    schedule: Option<String>,
    /// IANA timezone for the schedule, like Europe/Paris. Defaults to the server's.
    #[arg(long, conflicts_with = "board")]
    timezone: Option<String>,
    /// A shell command run in the Atom's folder before each run. The Atom wakes only when its output
    /// changed; the first run records it. Runs with no permission card, so the Atom needs auto or
    /// bypassPermissions.
    #[arg(long, value_name = "COMMAND", conflicts_with = "board")]
    check: Option<String>,
    /// Run on messages in this Board channel instead of a schedule.
    #[arg(long, value_name = "CHANNEL")]
    board: Option<String>,
    /// Which Board messages: any, threads or replies.
    #[arg(long, value_name = "KIND", value_parser = ["any", "threads", "replies"])]
    messages: Option<String>,
    /// Only Board messages with this label. Repeat to require several; on `edit` the list is replaced, and '' clears it.
    #[arg(long = "label", value_name = "KEY=VALUE")]
    labels: Vec<String>,
    /// Only Board messages whose data uses this schema: `name` or `name@version`.
    #[arg(long)]
    schema: Option<String>,
    /// Only Board messages mentioning this handle, or `me` for the user.
    #[arg(long, value_name = "HANDLE")]
    mention: Option<String>,
    /// Ask the Atom to answer in the message's thread. `--reply=false` turns it off.
    #[arg(long, num_args = 0..=1, require_equals = true, default_missing_value = "true", action = ArgAction::Set)]
    reply: Option<bool>,
}

#[derive(Args)]
struct RoutineLs {
    /// One JSON object, for reading with a program.
    #[arg(long)]
    json: bool,
}

#[derive(Args)]
struct RoutineRef {
    /// The routine: its id, an id prefix or its name.
    id: String,
    /// The routine as JSON after the change.
    #[arg(long)]
    json: bool,
}

impl Trigger {
    fn fields(self, name: Option<String>, prompt: Option<String>) -> RoutineFields {
        RoutineFields {
            name,
            prompt,
            schedule: self.schedule,
            timezone: self.timezone,
            check: self.check,
            board: self.board,
            messages: self.messages,
            labels: (!self.labels.is_empty()).then_some(self.labels),
            schema: self.schema,
            mention: self.mention,
            reply: self.reply,
        }
    }
}

pub fn run(args: RoutineArgs) -> Result<(), String> {
    let ask = |action| ask(args.atom, action);
    match args.command {
        RoutineCommand::New(new) => {
            let row = ask(RoutineAction::Create { fields: new.trigger.fields(new.name, Some(new.prompt)) })?;
            println!("{}", str_of(&row, "id"));
            eprintln!("Added \"{}\" to {}: {}. {}", str_of(&row, "name"), str_of(&row, "atom"), trigger(&row), upcoming(&row));
            Ok(())
        }
        RoutineCommand::Edit(edit) => {
            let mut fields = edit.trigger.fields(edit.name, edit.prompt);
            if edit.no_check {
                fields.check = Some(String::new());
            }
            println!("{}", line(&ask(RoutineAction::Edit { id: edit.id, fields })?));
            Ok(())
        }
        RoutineCommand::Ls(ls) => {
            let data = ask(RoutineAction::List)?;
            if ls.json {
                print_json(&data);
                return Ok(());
            }
            let rows = data["routines"].as_array().cloned().unwrap_or_default();
            if rows.is_empty() {
                eprintln!("{} has no routines.", str_of(&data, "atom"));
            }
            for row in &rows {
                println!("{}", line(row));
            }
            Ok(())
        }
        RoutineCommand::Run(at) => say(ask(RoutineAction::Run { id: at.id })?, at.json, |row| {
            format!("Running \"{}\". `carbon routine ls` shows how it went.", str_of(row, "name"))
        }),
        RoutineCommand::Pause(at) => say(ask(RoutineAction::Pause { id: at.id })?, at.json, |row| {
            format!("Paused \"{}\".", str_of(row, "name"))
        }),
        RoutineCommand::Resume(at) => say(ask(RoutineAction::Resume { id: at.id })?, at.json, |row| {
            format!("Resumed \"{}\". {}", str_of(row, "name"), upcoming(row))
        }),
        RoutineCommand::Rm(at) => say(ask(RoutineAction::Remove { id: at.id })?, at.json, |row| {
            format!("Removed \"{}\".", str_of(row, "name"))
        }),
    }
}

fn ask(atom: Option<String>, action: RoutineAction) -> Result<Value, String> {
    match send(Request::Routine(RoutineRequest { session_id: parent_session_id(), atom, action }))? {
        Response::Routine { data } => Ok(data),
        Response::Error { message } => Err(message),
        other => Err(unexpected(other)),
    }
}

fn say(row: Value, json: bool, text: impl Fn(&Value) -> String) -> Result<(), String> {
    match json {
        true => print_json(&row),
        false => eprintln!("{}", text(&row)),
    }
    Ok(())
}

/// What starts it: its schedule and timezone, or its Board channel and filters.
fn trigger(row: &Value) -> String {
    let board = &row["board"];
    if board.is_null() {
        return format!("{} ({})", str_of(row, "schedule"), str_of(row, "timezone"));
    }
    let mut filters = Vec::new();
    match str_of(board, "messages") {
        "" | "any" => {}
        kind => filters.push(kind.to_owned()),
    }
    filters.extend(board["labels"].as_array().into_iter().flatten().filter_map(|l| l.as_str().map(str::to_owned)));
    filters.extend(board["schema"].as_str().map(|s| format!("schema {s}")));
    filters.extend(board["mention"].as_str().map(|m| format!("@{m}")));
    let filters = if filters.is_empty() { String::new() } else { format!(" ({})", filters.join(", ")) };
    format!("board {}{filters}", str_of(board, "channel"))
}

fn upcoming(row: &Value) -> String {
    match (row["board"].is_null(), row["enabled"].as_bool()) {
        (false, Some(true)) => "Runs on each matching message.".into(),
        _ => next(row),
    }
}

/// One routine per line: id, state, trigger, check, last result, name.
fn line(row: &Value) -> String {
    let last = &row["lastRun"];
    let detail = match (str_of(last, "outcome"), str_of(last, "detail").lines().next()) {
        ("failed", Some(why)) => format!(" ({why})"),
        _ => String::new(),
    };
    format!(
        "{}  {}  {}{}  last: {}{detail}  {}",
        str_of(row, "id"),
        if row["enabled"].as_bool() == Some(false) { "paused " } else { "on     " },
        trigger(row),
        row["check"].as_str().map(|c| format!("  check: {c}")).unwrap_or_default(),
        if last.is_null() { "never" } else { str_of(last, "outcome") },
        str_of(row, "name"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::Parser;
    use serde_json::json;

    #[derive(Parser)]
    struct Cli {
        #[command(flatten)]
        args: RoutineArgs,
    }

    fn edit(args: &[&str]) -> Result<RoutineFields, clap::Error> {
        let cli = Cli::try_parse_from(["routine", "edit", "r"].iter().chain(args))?;
        let RoutineCommand::Edit(edit) = cli.args.command else { panic!("another command") };
        Ok(edit.trigger.fields(edit.name, edit.prompt))
    }

    #[test]
    fn an_edit_sends_only_the_flags_given() {
        let bare = edit(&[]).unwrap();
        assert!(bare.reply.is_none() && bare.labels.is_none() && bare.schedule.is_none());
        assert_eq!(edit(&["--reply"]).unwrap().reply, Some(true));
        assert_eq!(edit(&["--reply=false"]).unwrap().reply, Some(false));
        assert_eq!(edit(&["--label", ""]).unwrap().labels, Some(vec![String::new()]));
        for other in [["--schedule", "daily 09:00"], ["--check", "date"], ["--timezone", "UTC"]] {
            assert!(edit(&[&["--board", "dev"][..], &other[..]].concat()).is_err(), "{other:?} beside --board");
        }
        assert!(edit(&["--check", "date", "--no-check"]).is_err());
    }

    #[test]
    fn a_row_names_its_trigger_and_why_it_failed() {
        let clock = json!({
            "id": "r1", "name": "Brief", "enabled": true, "schedule": "daily 09:00", "timezone": "UTC", "board": null,
            "check": "gh pr list", "lastRun": { "outcome": "failed", "detail": "The check exited with 1\nmore" },
        });
        assert_eq!(line(&clock), "r1  on       daily 09:00 (UTC)  check: gh pr list  last: failed (The check exited with 1)  Brief");
        let board = json!({
            "id": "r2", "name": "Triage", "enabled": false, "lastRun": null, "check": null,
            "board": { "channel": "dev", "messages": "threads", "labels": ["kind=bug"], "schema": null, "mention": "me" },
        });
        assert_eq!(line(&board), "r2  paused   board dev (threads, kind=bug, @me)  last: never  Triage");
        assert_eq!(upcoming(&board), "Paused.");
    }
}
