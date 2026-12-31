use std::io::IsTerminal;

use carbon_proto::{AtomAction, AtomFields, AtomRequest, Request, Response};
use clap::{Args, Subcommand};
use serde_json::Value;

use super::automation::{print_json, str_of};
use super::{parent_session_id, send, unexpected};

#[derive(Subcommand)]
pub enum AtomCommand {
    /// Create an Atom: an always-on assistant with its own chat, folder and memory.
    New(NewAtom),
    /// List Atoms with their agent, session id and role.
    Ls(AtomLs),
    /// Give an Atom a new name.
    Rename(RenameAtom),
    /// Delete an Atom with its chat, folder and memory. From a terminal only.
    Rm(RemoveAtom),
}

#[derive(Args)]
pub struct NewAtom {
    /// Its name. No other Atom may have it.
    name: String,
    /// What it is for, in one line. Without one, it asks the user.
    #[arg(long)]
    role: Option<String>,
    /// Its first message. Without one, it greets the user.
    #[arg(long)]
    prompt: Option<String>,
    #[arg(long, value_parser = look, help = look_help())]
    look: Option<String>,
    /// Which agent runs it, as `carbon harness ls` names it. Defaults to the calling session's, or claude_code.
    #[arg(long)]
    harness: Option<String>,
    /// A model alias the agent knows. Defaults to the agent's own default.
    #[arg(long)]
    model: Option<String>,
    /// The new Atom as JSON.
    #[arg(long)]
    json: bool,
}

#[derive(Args)]
pub struct AtomLs {
    /// One JSON object, for reading with a program.
    #[arg(long)]
    json: bool,
}

#[derive(Args)]
pub struct RenameAtom {
    /// The Atom: its id, an id prefix or its name.
    atom: String,
    name: String,
    /// The Atom as JSON after the change.
    #[arg(long)]
    json: bool,
}

#[derive(Args)]
pub struct RemoveAtom {
    /// The Atom: its id, an id prefix or its name.
    atom: String,
    /// Delete without asking first.
    #[arg(long, short)]
    yes: bool,
    /// The deleted Atom as JSON.
    #[arg(long)]
    json: bool,
}

/// The app draws a look it doesn't know as the plain one, so it is refused here.
/// Kept to `looks.ts` by test.
const SHAPES: [&str; 12] =
    ["carbon", "pair", "elbow", "tripod", "tee", "compass", "spindle", "octa", "zigzag", "delta", "halo", "twin"];
const COLORS: [&str; 9] = ["blue", "teal", "green", "yellow", "orange", "red", "pink", "violet", "gray"];

fn look_help() -> String {
    format!(
        "Its look as <shape>-<color>, like halo-teal. Shapes: {}. Colors: {}. Defaults to a random shape",
        SHAPES.join(", "),
        COLORS.join(", ")
    )
}

fn look(text: &str) -> Result<String, String> {
    match text.split_once('-') {
        Some((shape, color)) if SHAPES.contains(&shape) && COLORS.contains(&color) => Ok(text.to_owned()),
        _ => Err(format!("use <shape>-<color>. Shapes: {}. Colors: {}", SHAPES.join(", "), COLORS.join(", "))),
    }
}

pub fn run(command: AtomCommand) -> Result<(), String> {
    match command {
        AtomCommand::New(new) => {
            let fields = AtomFields {
                name: new.name,
                role: new.role,
                prompt: new.prompt,
                look: new.look,
                harness: new.harness,
                model: new.model,
            };
            let row = ask(AtomAction::Create { fields })?;
            if new.json {
                print_json(&row);
                return Ok(());
            }
            println!("{}", str_of(&row, "id"));
            eprintln!(
                "Created \"{}\" on {}. Its chat is session {}.",
                str_of(&row, "name"),
                str_of(&row, "harness"),
                str_of(&row, "sessionId")
            );
            Ok(())
        }
        AtomCommand::Ls(ls) => {
            let data = ask(AtomAction::List)?;
            if ls.json {
                print_json(&data);
                return Ok(());
            }
            let rows = data["atoms"].as_array().cloned().unwrap_or_default();
            if rows.is_empty() {
                eprintln!("No Atoms.");
            }
            for row in &rows {
                println!("{}", line(row));
            }
            Ok(())
        }
        AtomCommand::Rename(args) => {
            let row = ask(AtomAction::Rename { id: args.atom, name: args.name })?;
            say(&row, args.json, format!("Renamed it \"{}\".", str_of(&row, "name")))
        }
        AtomCommand::Rm(args) => {
            // Asked about by name and deleted by id, so the answer is about this one.
            let id = match args.yes {
                true => args.atom,
                false => {
                    if !std::io::stdin().is_terminal() {
                        return Err("Deleting an Atom removes its chat, folder and memory for good. Pass --yes to confirm.".into());
                    }
                    let row = ask(AtomAction::Show { id: args.atom })?;
                    confirm(&row)?;
                    str_of(&row, "id").to_owned()
                }
            };
            let row = ask(AtomAction::Remove { id })?;
            say(&row, args.json, format!("Deleted \"{}\".", str_of(&row, "name")))
        }
    }
}

fn ask(action: AtomAction) -> Result<Value, String> {
    match send(Request::Atom(AtomRequest { session_id: parent_session_id(), action }))? {
        Response::Atom { data } => Ok(data),
        Response::Error { message } => Err(message),
        other => Err(unexpected(other)),
    }
}

fn say(row: &Value, json: bool, text: String) -> Result<(), String> {
    match json {
        true => print_json(row),
        false => eprintln!("{text}"),
    }
    Ok(())
}

fn confirm(row: &Value) -> Result<(), String> {
    eprintln!("{}", line(row));
    eprint!("Delete \"{}\" with its chat, folder and memory? This can't be undone. [y/N] ", str_of(row, "name"));
    let mut answer = String::new();
    std::io::stdin().read_line(&mut answer).map_err(|e| format!("could not read the answer: {e}"))?;
    match answer.trim().to_lowercase().as_str() {
        "y" | "yes" => Ok(()),
        _ => Err("Nothing deleted.".into()),
    }
}

/// One Atom per line: id, session id, agent, name, role.
fn line(row: &Value) -> String {
    let role = match str_of(row, "role") {
        "" => "No role yet",
        role => role,
    };
    format!(
        "{}  session: {}  {}  {}: {role}",
        str_of(row, "id"),
        str_of(row, "sessionId"),
        str_of(row, "harness"),
        str_of(row, "name"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn listed<'a>(source: &'a str, start: &str, end: &str) -> &'a str {
        let from = source.split_once(start).expect(start).1;
        from.split_once(end).expect(end).0
    }

    #[test]
    fn looks_match_the_ones_the_app_draws() {
        let source = include_str!("../../desktop/src/components/atoms/looks.ts");
        let shapes: Vec<_> = listed(source, "ATOM_LOOKS = [", "]").split('"').skip(1).step_by(2).collect();
        assert_eq!(shapes, SHAPES);
        let colors: Vec<_> = listed(source, "ATOM_COLORS = {", "}")
            .split(',')
            .filter_map(|pair| pair.split_once(':').map(|(name, _)| name.trim()))
            .collect();
        assert_eq!(colors, COLORS);
        assert_eq!(look("halo-teal").unwrap(), "halo-teal");
        for bad in ["halo", "teal-halo", "halo-teal-x", ""] {
            assert!(look(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_row_says_when_an_atom_has_no_role() {
        let mut row = json!({ "id": "a1", "sessionId": "s1", "harness": "codex", "name": "Scout", "role": "Watches PRs" });
        assert_eq!(line(&row), "a1  session: s1  codex  Scout: Watches PRs");
        row["role"] = json!("");
        assert!(line(&row).ends_with("Scout: No role yet"));
    }
}
