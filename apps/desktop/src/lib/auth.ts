import type { AgentEvent, Harness } from "@/types/events";

/// The turn that died for want of a login, if that is where the session
/// currently stands, named by its own event id.
///
/// A failure belongs to the agent that reported it. Switching agents clears
/// its block even before the destination has completed a turn.
///
/// The id rather than a boolean, because it is also the key the notice's
/// dismissal is held under. One piece of state answers both "is there a
/// failure" and "is it the one the reader already acted on", so a second
/// failure raises the notice again without anything having to reset a flag.
export function authFailedTurn(events: AgentEvent[], harness: Harness): string | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.subagent || event.payload.type !== "turn_completed") continue;
    return event.harness === harness && event.payload.authFailed ? event.id : null;
  }
  return null;
}
