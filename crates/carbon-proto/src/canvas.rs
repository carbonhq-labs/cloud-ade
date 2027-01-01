//! `carbon canvas`: the project's canvas files, and the design tools that work on one.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CanvasRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub project: String,
    pub folder: String,
    pub canvas: Option<String>,
    /// On what the signed-in person's Cloud workspace shares, where `project` and `folder` say nothing.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub workspace: bool,
    pub command: CanvasCommand,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "clap", derive(clap::Subcommand))]
#[serde(tag = "group", content = "args", rename_all = "kebab-case")]
pub enum CanvasCommand {
    /// List attached projects that can own canvases.
    Projects,
    /// Attach the selected project to Carbon.
    Attach,
    /// List canvases and folders in the attached project.
    List {
        #[cfg_attr(feature = "clap", arg(long))]
        archived: bool,
    },
    /// Find canvases by name or folder.
    Search {
        query: String,
        #[cfg_attr(feature = "clap", arg(long))]
        archived: bool,
    },
    /// Create a canvas in the target folder. `--canvas` names it, or it gets a name of its own.
    Create,
    /// Create a child folder.
    Folder { name: String },
    /// Move the target canvas into a folder.
    Move { destination: String },
    /// Give the target canvas a new name. Its file is renamed on disk.
    Rename { name: String },
    /// Archive the target canvas.
    Archive,
    /// Restore the target canvas to its original folder.
    Restore,
    /// Show the target canvas in the open Carbon desktop window.
    #[cfg_attr(feature = "clap", command(subcommand))]
    View(ViewAction),
    /// List the design tools, or print one tool's fields.
    Tools { name: Option<String> },
    /// Run a design tool on the target canvas and save what it changes.
    Tool {
        name: String,
        /// The tool's fields as one JSON object. The canvas is filled in for you.
        #[cfg_attr(feature = "clap", arg(value_parser = arguments, default_value = "{}", hide_default_value = true, conflicts_with_all = ["file", "stdin"]))]
        arguments: serde_json::Value,
        /// Read the fields from a JSON file.
        #[serde(skip)]
        #[cfg_attr(feature = "clap", arg(long))]
        file: Option<String>,
        /// Read the fields as JSON from stdin.
        #[serde(skip)]
        #[cfg_attr(feature = "clap", arg(long, conflicts_with = "file"))]
        stdin: bool,
        /// Send this file's text as the `html` field, so markup needs no JSON escapes.
        #[serde(skip)]
        #[cfg_attr(feature = "clap", arg(long))]
        html: Option<String>,
        /// Save a returned picture here instead of in a temporary file.
        #[serde(skip)]
        #[cfg_attr(feature = "clap", arg(long))]
        out: Option<String>,
    },
}

/// What a tool's fields may be typed as: one JSON object.
#[cfg(feature = "clap")]
pub fn arguments(text: &str) -> Result<serde_json::Value, String> {
    match serde_json::from_str(text) {
        Ok(value @ serde_json::Value::Object(_)) => Ok(value),
        Ok(_) => Err("pass the fields as one JSON object, like '{\"op\":\"listPages\"}'".into()),
        Err(e) => Err(format!("not valid JSON: {e}")),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "clap", derive(clap::Subcommand))]
#[serde(tag = "op", content = "args", rename_all = "kebab-case")]
pub enum ViewAction {
    /// Open the canvas beside the conversation it is linked to, or in Design.
    Open,
}

impl CanvasCommand {
    /// The oldest protocol whose servers can answer this.
    pub fn version(&self) -> u32 {
        match self {
            Self::Tool { name, .. } if matches!(name.as_str(), "writeHtml" | "applyWebTransaction" | "editLayer") => 54,
            Self::Tools { .. } | Self::Tool { .. } => 53,
            Self::Rename { .. } => 32,
            _ => 23,
        }
    }
}
