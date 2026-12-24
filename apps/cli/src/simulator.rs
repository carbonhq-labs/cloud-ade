use carbon_proto::{Request, Response, SimulatorAction, SimulatorRequest, Spot};
use clap::{Args, Subcommand};

use super::{parent_session_id, send, unexpected};

/// A SPOT is `@e12` from the last `snapshot`, the words on a control, or `x,y`
/// in the points a snapshot's frames are in.
#[derive(Args)]
pub struct SimulatorCommand {
    #[command(subcommand)]
    verb: Verb,

    /// The session whose simulator to drive. Defaults to the session running
    /// this command.
    #[arg(long, global = true)]
    session: Option<String>,

    /// Answer as JSON rather than text.
    #[arg(long, global = true)]
    json: bool,
}

#[derive(Subcommand)]
enum Verb {
    /// Build the app in this checkout, install it and open it.
    Run {
        /// Which one, as `apps` names it, where there are several.
        app: Option<String>,
    },
    /// List the iOS apps in this checkout.
    Apps,
    /// Start the simulator, making one the first time.
    Open,
    /// Say what the simulator and its app are doing.
    Status,
    /// Print what is on screen, each control with a @ref.
    Snapshot {
        /// Every element, labelled or not.
        #[arg(long)]
        all: bool,
    },
    /// Save the screen as a PNG and print its path.
    Screenshot { path: Option<String> },
    /// Tap a control or a point.
    Tap {
        spot: String,
        /// Tap twice.
        #[arg(long)]
        double: bool,
        /// Hold the finger down this long.
        #[arg(long, value_name = "MS")]
        hold: Option<u64>,
    },
    /// Type into the focused field.
    Type {
        #[arg(allow_hyphen_values = true)]
        text: String,
        /// Tap this field first.
        #[arg(long, value_name = "SPOT")]
        into: Option<String>,
    },
    /// Press a key (enter, backspace, escape, arrow-up) or a button (home,
    /// lock, app-switcher, volume-up, volume-down).
    Press { key: String },
    /// Move a finger up, down, left or right. `up` scrolls down.
    Swipe {
        direction: String,
        /// Where the finger starts, rather than the middle.
        #[arg(long, value_name = "SPOT")]
        from: Option<String>,
    },
    /// Drag from one spot to another.
    Drag { from: String, to: String },
    /// Turn the device: portrait, landscape-left, landscape-right, upside-down.
    Rotate { to: String },
    /// Wait for text to be on screen.
    Wait {
        text: String,
        /// How long, 15000 unless said.
        #[arg(long)]
        ms: Option<u64>,
    },
    /// Print the running app's output, or the last build's.
    Logs {
        #[arg(long)]
        build: bool,
        #[arg(long)]
        lines: Option<usize>,
    },
    /// Open an installed app by its bundle id.
    Launch { bundle: String },
    /// Open a web page or a deep link.
    Url { url: String },
    /// Shut the simulator down. Its apps and data are kept.
    Close,
}

fn spot(text: String) -> Spot {
    if let Some(id) = text.strip_prefix('@') {
        return Spot::Ref { id: id.to_string() };
    }
    let point = text.split_once(',').and_then(|(x, y)| Some((x.trim().parse().ok()?, y.trim().parse().ok()?)));
    match point {
        Some((x, y)) => Spot::Point { x, y },
        None => Spot::Text { text },
    }
}

fn action(verb: Verb) -> SimulatorAction {
    use SimulatorAction as A;
    match verb {
        Verb::Run { app } => A::Run { app },
        Verb::Apps => A::Apps,
        Verb::Open => A::Open,
        Verb::Status => A::Status,
        Verb::Snapshot { all } => A::Snapshot { all },
        Verb::Screenshot { path } => A::Screenshot { path },
        Verb::Tap { spot: at, double, hold } => A::Tap { at: spot(at), hold_ms: hold, double },
        Verb::Type { text, into } => A::Type { text, at: into.map(spot) },
        Verb::Press { key } => A::Press { key },
        Verb::Swipe { direction, from } => A::Swipe { direction, at: from.map(spot) },
        Verb::Drag { from, to } => A::Drag { from: spot(from), to: spot(to) },
        Verb::Rotate { to } => A::Rotate { to },
        Verb::Wait { text, ms } => A::Wait { text, ms },
        Verb::Logs { build, lines } => A::Logs { build, lines },
        Verb::Launch { bundle } => A::Launch { bundle },
        Verb::Url { url } => A::Url { url },
        Verb::Close => A::Close,
    }
}

pub fn run(command: SimulatorCommand) -> Result<(), String> {
    let session_id = command.session.or_else(parent_session_id).ok_or(
        "which session's simulator? Pass --session <id>, or run this from inside a Carbon session.",
    )?;
    match send(Request::Simulator(SimulatorRequest { session_id, action: action(command.verb) }))? {
        Response::Simulator { output, data } => {
            if command.json {
                println!("{}", serde_json::to_string_pretty(&data).unwrap_or_default());
            } else {
                println!("{output}");
            }
            Ok(())
        }
        Response::Error { message } => Err(message),
        other => Err(unexpected(other)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_spot_is_a_ref_a_point_or_words() {
        assert_eq!(spot("@e4".into()), Spot::Ref { id: "e4".into() });
        assert_eq!(spot("120, 300.5".into()), Spot::Point { x: 120.0, y: 300.5 });
        assert_eq!(spot("Yes, please".into()), Spot::Text { text: "Yes, please".into() });
    }
}
