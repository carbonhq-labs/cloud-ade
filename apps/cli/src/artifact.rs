use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use base64::{engine::general_purpose::STANDARD, Engine};
use carbon_proto::{ArtifactRequest, Request, Response, MAX_ARTIFACT_HTML as MAX_HTML};
use clap::{Args, Subcommand};

use super::{parent_session_id, send, unexpected};

#[derive(Subcommand)]
pub enum ArtifactCommand {
    /// Render HTML privately and check it: saves a PNG, prints its height and
    /// what the page logged. Offline, with no file access. Nothing is kept or
    /// shown to the user.
    Preview(PreviewArgs),
    /// Keep HTML for this session's reply and print the block to include in
    /// your final reply verbatim. The chat draws it there, sandboxed.
    Render(RenderArgs),
}

#[derive(Args)]
pub struct PreviewArgs {
    /// A self-contained UTF-8 HTML file, or - for stdin.
    file: PathBuf,
    /// Width in CSS pixels, 240 to 1600.
    #[arg(long, default_value_t = 720)]
    width: u32,
    /// Where to save the PNG. Defaults to a new private file in the temp folder.
    #[arg(long)]
    out: Option<PathBuf>,
    /// Render with the dark theme rather than the light one.
    #[arg(long)]
    dark: bool,
    /// The answer as JSON, without the picture's bytes.
    #[arg(long)]
    json: bool,
}

#[derive(Args)]
pub struct RenderArgs {
    /// A self-contained UTF-8 HTML file, or - for stdin.
    file: PathBuf,
    /// What the visual shows, in a few words.
    #[arg(long)]
    title: String,
    /// The answer as JSON.
    #[arg(long)]
    json: bool,
}

/// Sends a session visual or requests a private preview.
pub fn run(command: ArtifactCommand) -> Result<(), String> {
    match command {
        ArtifactCommand::Preview(args) => preview(args),
        ArtifactCommand::Render(args) => render(args),
    }
}

fn preview(args: PreviewArgs) -> Result<(), String> {
    let html = read_html(&args.file)?;
    let request = Request::Artifact(ArtifactRequest::Preview { html, width: args.width, dark: args.dark });
    let mut data = match send(request)? {
        Response::Artifact { data } => data,
        Response::Error { message } => return Err(message),
        other => return Err(unexpected(other)),
    };
    let png = data["png"].as_str().ok_or("Carbon answered no picture")?;
    let png = STANDARD.decode(png).map_err(|e| format!("could not read the picture: {e}"))?;
    let path = save_png(args.out.as_deref(), &png)?;
    if let Some(fields) = data.as_object_mut() {
        fields.remove("png");
        fields.insert("path".into(), path.to_string_lossy().into_owned().into());
    }
    if args.json {
        println!("{}", serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?);
        return Ok(());
    }
    let (width, height) = (data["width"].as_u64().unwrap_or_default(), data["height"].as_u64().unwrap_or_default());
    println!("{}", path.display());
    if data["clipped"].as_bool() == Some(true) {
        println!("Height: {height}px at {width}px wide. The picture stops at {}px.", data["maxHeight"]);
    } else {
        println!("Height: {height}px at {width}px wide.");
    }
    let console = data["console"].as_array().cloned().unwrap_or_default();
    if console.is_empty() {
        println!("Console: nothing logged.");
    } else {
        println!("Console:");
        for line in console {
            println!("  [{}] {}", line["level"].as_str().unwrap_or("log"), line["text"].as_str().unwrap_or_default());
        }
    }
    for warning in data["warnings"].as_array().into_iter().flatten() {
        println!("Warning: {}", warning.as_str().unwrap_or_default());
    }
    Ok(())
}

/// Stdout is the fence alone, so an agent can paste it whole; warnings go to stderr.
fn render(args: RenderArgs) -> Result<(), String> {
    let session_id = parent_session_id().ok_or(
        "run this from inside a Carbon session: CARBON_SESSION_ID is not set, and an artifact belongs to the session whose reply shows it",
    )?;
    let html = read_html(&args.file)?;
    let request = Request::Artifact(ArtifactRequest::Render { session_id, title: args.title, html });
    let data = match send(request)? {
        Response::Artifact { data } => data,
        Response::Error { message } => return Err(message),
        other => return Err(unexpected(other)),
    };
    if args.json {
        println!("{}", serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?);
        return Ok(());
    }
    for warning in data["warnings"].as_array().into_iter().flatten() {
        eprintln!("Warning: {}", warning.as_str().unwrap_or_default());
    }
    println!("{}", data["fence"].as_str().ok_or("Carbon answered no artifact")?);
    Ok(())
}

/// Reads at most one byte past the limit, so a huge file or stream is refused without being held.
fn read_html(file: &Path) -> Result<String, String> {
    let mut bytes = Vec::new();
    let read = if file.as_os_str() == "-" {
        std::io::stdin().lock().take(MAX_HTML as u64 + 1).read_to_end(&mut bytes)
    } else {
        std::fs::File::open(file).and_then(|f| f.take(MAX_HTML as u64 + 1).read_to_end(&mut bytes))
    };
    read.map_err(|e| format!("{}: {e}", file.display()))?;
    if bytes.len() > MAX_HTML {
        return Err(format!("{}: an artifact holds at most {} KiB of HTML", file.display(), MAX_HTML / 1024));
    }
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&bytes);
    String::from_utf8(bytes.to_vec()).map_err(|_| format!("{}: the HTML is not UTF-8", file.display()))
}

/// A new file readable by this user alone, since the page may show private data.
fn save_png(out: Option<&Path>, png: &[u8]) -> Result<PathBuf, String> {
    let path = match out {
        Some(path) => path.to_path_buf(),
        None => std::env::temp_dir().join(format!("carbon-artifact-{}.png", uuid::Uuid::new_v4())),
    };
    let mut options = std::fs::OpenOptions::new();
    options.write(true);
    if out.is_some() {
        options.create(true).truncate(true);
    } else {
        options.create_new(true);
    }
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    file.write_all(png).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(std::path::absolute(&path).unwrap_or(path))
}
