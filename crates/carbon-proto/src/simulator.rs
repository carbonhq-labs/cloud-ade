//! `carbon simulator`: one step on a session's own iOS simulator.

use serde::{Deserialize, Serialize};

/// The session is the address, as it is for its browser: whose simulator this is
/// for, which is not a claim of who is asking.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimulatorRequest {
    pub session_id: String,
    pub action: SimulatorAction,
}

/// Where on the screen. `Ref` is `@e12` from the last snapshot; a point is in
/// the points a snapshot's frames are in.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "by", rename_all = "snake_case")]
pub enum Spot {
    Ref { id: String },
    Text { text: String },
    Point { x: f64, y: f64 },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum SimulatorAction {
    /// Starts the simulator, making one the first time.
    Open,
    Status,
    /// Shuts it down. Its apps and data stay for the next open.
    Close,
    /// What is on screen, each control with a ref.
    Snapshot {
        /// Every element, labelled or not.
        #[serde(default)]
        all: bool,
    },
    /// The screen as a PNG: to `path`, under the session's checkout, or to a
    /// file of its own.
    Screenshot {
        #[serde(default)]
        path: Option<String>,
    },
    Tap {
        at: Spot,
        #[serde(default)]
        hold_ms: Option<u64>,
        #[serde(default)]
        double: bool,
    },
    /// Types into the focused field, or into `at` after tapping it.
    Type {
        text: String,
        #[serde(default)]
        at: Option<Spot>,
    },
    /// A key (`enter`, `backspace`) or a button (`home`, `lock`).
    Press { key: String },
    /// Moves a finger `up`, `down`, `left` or `right`, from the middle or `at`.
    Swipe {
        direction: String,
        #[serde(default)]
        at: Option<Spot>,
    },
    Drag { from: Spot, to: Spot },
    /// `portrait`, `landscape-left`, `landscape-right` or `upside-down`.
    Rotate { to: String },
    /// Waits for text to be on screen.
    Wait {
        text: String,
        #[serde(default)]
        ms: Option<u64>,
    },
    /// The apps in this checkout that can run.
    Apps,
    /// Builds, installs and opens the app.
    Run {
        /// One from `apps`, where there is more than one.
        #[serde(default)]
        app: Option<String>,
    },
    /// The app's output, or the last build's with `build`.
    Logs {
        #[serde(default)]
        build: bool,
        #[serde(default)]
        lines: Option<usize>,
    },
    Launch { bundle: String },
    Url { url: String },
}
