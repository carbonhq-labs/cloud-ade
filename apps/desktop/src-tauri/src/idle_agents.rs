//! Stops an agent process nobody has used for an hour, with its MCP servers.
//!
//! A process outlives its turn so the next prompt starts at once, and nothing
//! else ever ended it: sessions left for days kept half a gigabyte each. The
//! next prompt resumes one from its transcript, as after a restart.
//!
//! Claude Code alone, since it alone reports its background tasks, and a process
//! ended under one takes the task with it.

use crate::session::{manager, IdleMarks};
use std::time::Duration;

const SWEEP: Duration = Duration::from_secs(5 * 60);
/// About 1 follow-up in 25 comes later than this, and pays a resume.
const IDLE: Duration = Duration::from_secs(60 * 60);

/// Starts the one sweep on this server.
pub(crate) fn start() {
    let set = |name| std::env::var(name).ok().and_then(|ms| ms.parse().ok()).map(Duration::from_millis);
    let (every, idle) = (set("CARBON_IDLE_AGENT_SWEEP_MS").unwrap_or(SWEEP), set("CARBON_IDLE_AGENT_MS").unwrap_or(IDLE));
    tokio::spawn(async move {
        let mut marks = IdleMarks::default();
        loop {
            tokio::time::sleep(every).await;
            let stopped = manager().stop_idle(&mut marks, idle).await;
            if stopped > 0 {
                eprintln!("[idle agents] stopped {stopped}");
            }
        }
    });
}
