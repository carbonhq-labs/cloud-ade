/// How many of the newest turns a transcript draws on its first commit. The
/// transcript opens pinned to the bottom, so these are the turns on screen;
/// older ones mount in steps of `MOUNT_STEP` as the reader scrolls toward them.
///
/// Why not all of them: each collapsed turn renders its answer through
/// Streamdown, and that parse is the whole cost of opening a long session —
/// measured at 150–260ms for 53 answers before the DOM was even committed,
/// against under 100ms for reading, transferring and parsing the 11MB log they
/// came from. Eight covers a full pane at any height this app runs at.
export const FIRST_MOUNT = 8;

/// Turns mounted per step. Small enough that a step never holds the main thread
/// for more than a few frames.
export const MOUNT_STEP = 8;

/// How many turns a crew strip draws, and it never mounts anything above them.
///
/// A different question from `FIRST_MOUNT`, which is a *cost* window — it holds
/// the open cheap and fills the rest in as the reader scrolls, because the reader asked
/// for the whole conversation. A crew strip is a look in on work happening
/// elsewhere, in a 320px column beside the one the reader is actually in, so the
/// whole conversation is not what they asked for: scrolling somebody else's
/// transcript back through an afternoon is what ⌘-click and full view are for.
///
/// Two, which is the smallest number that can hold an exchange — the prompt and
/// what came back — where one would cut between them on every other reading. A
/// turn still running counts as one, so a strip watching a live session shows
/// the work landing under the prompt that asked for it.
///
/// Counting *rows* instead was built and cut. It reads better on paper: a turn
/// is unbounded, so two of them is no cap at all on a session that ran forty
/// tool calls. But the cut then lands mid-turn, and a fragment of somebody
/// else's work with no prompt over it answers none of the question a strip is
/// there for.
export const CREW_TAIL = 2;

/// The most turns a transcript keeps mounted. Past it, turns at the far end
/// from the reader unmount as new ones mount near them, so a scroll costs what
/// the screen holds rather than what the conversation holds: measured in WebKit
/// on a 583-turn Atom with every turn mounted, CPU per scroll frame was ~41ms,
/// against ~10ms at 50 turns.
export const MOUNT_CAP = 40;

/// The mounted turns, `[start, end)` into the transcript's turns.
export type Span = { start: number; end: number };

/// The first `FIRST_MOUNT` turns from the end. Held by the caller as turn keys,
/// not these indices: an index would move with every turn the live session
/// appends, or every older page landing above, and remount what is on screen.
export function firstMount(total: number): number {
  return Math.max(0, total - FIRST_MOUNT);
}

/// What a transcript opens on: its newest turns, joined to the live end.
export function newest(total: number): Span {
  return { start: firstMount(total), end: total };
}

/// One step older, for a reader nearing the top. The newest turns past
/// `MOUNT_CAP` unmount, except while the transcript follows its live end, which
/// must stay mounted for the pin to hold.
export function stepOlder(span: Span, keepEnd: boolean): Span {
  const start = Math.max(0, span.start - MOUNT_STEP);
  return { start, end: keepEnd ? span.end : Math.min(span.end, start + MOUNT_CAP) };
}

/// One step newer, for a reader nearing the bottom of a window cut off from
/// the live end. The oldest turns past `MOUNT_CAP` unmount.
export function stepNewer(span: Span, total: number, measured = true): Span {
  // After a rail jump, unmeasured replies each move the scroll origin.
  // Mount one at a time so their corrections do not add up in one frame.
  const end = Math.min(total, span.end + (measured ? MOUNT_STEP : 1));
  return { start: Math.max(span.start, end - MOUNT_CAP), end };
}

/// A window holding `index` near its top, for a rail jump to a turn that is not
/// mounted. Two turns above it, so the reader lands with context to scroll into.
export function around(index: number, total: number): Span {
  const start = Math.max(0, index - 2);
  return { start, end: Math.min(total, start + MOUNT_CAP) };
}

/// A window held as turn keys, so it stays on the same turns when a page of
/// older ones lands above or the live session appends one. `end: null` is the
/// live end.
export type HeldSpan = { start: string | null; end: string | null };

/// Where a held window sits in `turns` now. A start no longer there falls
/// back to the newest `FIRST_MOUNT`, an end no longer there to the live end.
export function resolveSpan(held: HeldSpan, turns: readonly { key: string }[]): Span {
  const start = held.start == null ? -1 : turns.findIndex((turn) => turn.key === held.start);
  const last = held.end == null ? -1 : turns.findIndex((turn) => turn.key === held.end);
  const end = last < 0 ? turns.length : last + 1;
  return { start: Math.min(start < 0 ? firstMount(turns.length) : start, end), end };
}

/// `span` as the keys to hold it by, or null when it holds no turn.
export function holdSpan(span: Span, turns: readonly { key: string }[]): HeldSpan | null {
  if (span.start >= turns.length) return null;
  return { start: turns[span.start].key, end: span.end >= turns.length ? null : turns[span.end - 1].key };
}

/// A shorter transcript can clamp the scroll position before the resize observer
/// runs. Apply the shift from the original position only when that clamp occurred.
export function anchoredScrollTop(previous: number, current: number, minimum: number, shift: number): number {
  const clamped = previous < minimum && current <= minimum + 1;
  return (clamped ? previous : current) + shift;
}
