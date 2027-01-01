use std::path::Path;

use carbon_proto::{
    canvas::{arguments, CanvasCommand, CanvasRequest},
    Request, Response,
};
use serde_json::Value;

#[derive(clap::Args)]
pub struct CanvasArgs {
    /// Attached project path on the target machine. Defaults to the current Git project or directory.
    #[arg(long, global = true)]
    project: Option<String>,
    /// Folder within the project's canvas library.
    #[arg(long, global = true, default_value = "")]
    folder: String,
    /// Canvas name returned by create or list.
    #[arg(long, global = true)]
    canvas: Option<String>,
    /// Work on a canvas the signed-in person's Cloud workspace shares, by its name or ID.
    #[arg(long, global = true, conflicts_with_all = ["project", "folder"])]
    workspace: bool,
    #[command(subcommand)]
    command: CanvasCliCommand,
}

#[derive(clap::Subcommand)]
enum CanvasCliCommand {
    /// Read how to design on a canvas, or one topic of it.
    Guide { topic: Option<Topic> },
    #[command(flatten)]
    Server(CanvasCommand),
}

#[derive(Clone, Copy, clap::ValueEnum)]
enum Topic { Start, Tools, Craft, Authoring, Schema, Workflows, Assets, Prototypes, Examples }

impl Topic {
    fn text(self) -> &'static str {
        match self {
            Self::Start => include_str!("../guide/start.md"),
            Self::Tools => include_str!("../guide/tools.md"),
            Self::Craft => include_str!("../guide/craft.md"),
            Self::Authoring => include_str!("../guide/authoring.md"),
            Self::Schema => include_str!("../guide/schema.md"),
            Self::Workflows => include_str!("../guide/workflows.md"),
            Self::Assets => include_str!("../guide/assets.md"),
            Self::Prototypes => include_str!("../guide/prototypes.md"),
            Self::Examples => include_str!("../guide/examples.md"),
        }
    }
}

/// The request line may be 11 MiB, escapes and all.
const LARGEST: u64 = 10 << 20;

fn read(from: &str) -> Result<String, String> {
    use std::io::Read;
    let mut text = String::new();
    let read = if from == "-" {
        std::io::stdin().take(LARGEST + 1).read_to_string(&mut text)
    } else {
        std::fs::File::open(from).and_then(|file| file.take(LARGEST + 1).read_to_string(&mut text))
    };
    read.map_err(|e| format!("{from}: {e}"))?;
    if text.len() as u64 > LARGEST {
        return Err("The tool's fields exceed 10 MB".into());
    }
    Ok(text)
}

/// Stages beside the destination, so a failed write leaves its previous contents intact.
fn save_picture(bytes: &[u8], suffix: &str, destination: Option<&Path>) -> std::io::Result<std::path::PathBuf> {
    use std::io::Write;
    let mut builder = tempfile::Builder::new();
    builder.prefix("carbon-canvas-").suffix(suffix);
    let parent = destination.map(|path| path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new(".")));
    let mut file = match parent {
        Some(parent) => builder.tempfile_in(parent)?,
        None => builder.tempfile()?,
    };
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    match destination {
        Some(path) => {
            file.persist(path)?;
            Ok(path.to_owned())
        }
        None => Ok(file.keep()?.1),
    }
}

/// Prints a tool's answer: its text as it is, and a path for each picture in it.
fn print_answer(answer: &Value, out: Option<&str>) -> Result<(), String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let parts = answer["content"].as_array().map(Vec::as_slice).unwrap_or_default();
    let mut text = String::new();
    let mut pictures = 0;
    for part in parts {
        if let Some(words) = part["text"].as_str() {
            text.push_str(words);
            text.push('\n');
        } else if let Some(data) = part["data"].as_str() {
            let bytes = STANDARD.decode(data).map_err(|e| e.to_string())?;
            let suffix = if part["mimeType"] == "image/jpeg" { ".jpg" } else { ".png" };
            // Only one picture can be the one asked for by name.
            let named = out.filter(|_| pictures == 0).map(Path::new);
            let path = save_picture(&bytes, suffix, named).map_err(|e| format!("Could not save the picture: {e}"))?;
            text.push_str(&format!("{}\n", path.display()));
            pictures += 1;
        }
    }
    if answer["isError"] == true {
        return Err(text.trim_end().to_owned());
    }
    if out.is_some() && pictures == 0 {
        eprintln!("This tool returned no picture, so nothing was saved to --out.");
    }
    print!("{text}");
    Ok(())
}

pub fn run(args: CanvasArgs) -> Result<(), String> {
    let mut command = match args.command {
        CanvasCliCommand::Guide { topic } => {
            print!("{}", topic.unwrap_or(Topic::Start).text());
            return Ok(());
        }
        CanvasCliCommand::Server(command) => command,
    };
    let project = match args.project {
        _ if args.workspace => String::new(),
        Some(path) => path,
        None => {
            let cwd = std::env::current_dir().map_err(|e| e.to_string())?;
            super::repo_root(&cwd).unwrap_or_else(|| cwd.display().to_string())
        }
    };
    let mut picture = None;
    if let CanvasCommand::Tool { arguments: fields, file, stdin, html, out, .. } = &mut command {
        if let Some(from) = file.take().or(std::mem::take(stdin).then(|| "-".to_owned())) {
            *fields = arguments(&read(&from)?).map_err(|e| format!("{from}: {e}"))?;
        }
        if let Some(from) = html.take() {
            fields["html"] = read(&from)?.into();
        }
        picture = out.take();
    }
    let is_tool = matches!(command, CanvasCommand::Tool { .. });
    let listing = matches!(command, CanvasCommand::Tools { name: None });
    let request = CanvasRequest { session_id: super::parent_session_id(), project, folder: args.folder, canvas: args.canvas, workspace: args.workspace, command };
    match super::send(Request::Canvas(request))? {
        Response::Canvas { data } if is_tool => print_answer(&data, picture.as_deref()),
        Response::Canvas { data } if listing => {
            for tool in data["tools"].as_array().into_iter().flatten() {
                println!("{}: {}\n", tool["name"].as_str().unwrap_or_default(), tool["description"].as_str().unwrap_or_default());
            }
            println!("Print one tool's fields with `carbon canvas tools NAME`. Run it with `carbon canvas --canvas CANVAS tool NAME '{{…}}'`.");
            Ok(())
        }
        Response::Canvas { data } => {
            println!("{}", serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?);
            Ok(())
        }
        Response::Error { message } => Err(message),
        _ => Err("Unexpected response from Carbon".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::Topic;
    use clap::ValueEnum;

    #[test]
    fn the_guide_never_sends_an_agent_to_something_carbon_refuses() {
        let start = Topic::Start.text();
        for topic in Topic::value_variants() {
            let name = topic.to_possible_value().unwrap().get_name().to_owned();
            assert!(name == "start" || start.contains(&format!("`{name}`")), "start does not name {name}");
            for gone in ["listDesigns", "createDesign", "deleteDesign", "shareDesign", "stopSharing", "createHandOffLink", "Mcp-Session", "127.0.0.1", "](references", ".md)", ".md#"] {
                assert!(!topic.text().contains(gone), "{name} still mentions {gone}");
            }
        }
    }
}
