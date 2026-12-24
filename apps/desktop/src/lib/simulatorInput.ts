import type { SimulatorState } from "@/types/simulator";

export type Orientation = SimulatorState["orientation"];
export type Point = { x: number; y: number };

/// What the simulator's own connection takes. Points are 0–1 on the panel.
export type SimulatorInput =
  | { op: "touch"; phase: "down" | "move" | "up"; x: number; y: number; x2?: number; y2?: number; edge?: number }
  | { op: "scroll"; x: number; y: number; dx: number; dy: number }
  | { op: "key"; usage: number; down: boolean }
  | { op: "text"; text: string }
  | { op: "button"; name: "home" | "lock" | "app-switcher" | "siri" | "keyboard" }
  | { op: "rotate"; orientation: Orientation }
  | { op: "keyframe" };

/// Whether the device is held on its side, so its width is the panel's height.
export const onSide = (orientation: Orientation) => orientation > 2;

/// A point on the screen as the reader sees it, on the panel, which never
/// turns. `to_panel` in act.rs is the same table.
export function toPanel({ x, y }: Point, orientation: Orientation): Point {
  switch (orientation) {
    case 2: return { x: 1 - x, y: 1 - y };
    case 3: return { x: 1 - y, y: x };
    case 4: return { x: y, y: 1 - x };
    default: return { x, y };
  }
}

/// A movement as the reader sees it, on the panel.
export function movedOnPanel({ x, y }: Point, orientation: Orientation): Point {
  switch (orientation) {
    case 2: return { x: -x, y: -y };
    case 3: return { x: -y, y: x };
    case 4: return { x: y, y: -x };
    default: return { x, y };
  }
}

/// How far to turn the panel's picture so it reads upright.
export const TURN: Record<Orientation, number> = { 1: 0, 2: 180, 3: -90, 4: 90 };

/// The next way to hold the device, a quarter turn to the left as the
/// Simulator app's ⌘← does. An iPhone app rarely draws upside down, so that
/// one is skipped.
export function turned(orientation: Orientation): Orientation {
  return orientation === 1 ? 3 : orientation === 3 ? 4 : 1;
}

/// The band along the foot of the screen where a finger is the Home swipe
/// rather than a touch on the app.
const HOME_BAND = 0.025;
/// Which physical edge of the phone is at the foot, held each way: 1 top,
/// 2 left, 3 bottom, 4 right.
const FOOT: Record<Orientation, number> = { 1: 3, 2: 1, 3: 2, 4: 4 };

export function edgeAt(seen: Point, orientation: Orientation): number | undefined {
  return seen.y > 1 - HOME_BAND ? FOOT[orientation] : undefined;
}

/// Keys that are not text, as USB HID usages.
const KEYS: Record<string, number> = {
  Enter: 0x28, Escape: 0x29, Backspace: 0x2a, Tab: 0x2b, Delete: 0x4c,
  ArrowRight: 0x4f, ArrowLeft: 0x50, ArrowDown: 0x51, ArrowUp: 0x52, Home: 0x4a, End: 0x4d,
};
const CONTROL = 0xe0, SHIFT = 0xe1, OPTION = 0xe2, COMMAND = 0xe3;

/// The ⌘ chords an app's text field answers. Every other one stays Carbon's,
/// or the reader could not leave the simulator from the keyboard. ⌘V is a
/// paste, which arrives as text from this Mac's own clipboard.
const CHORDS: Record<string, number> = { a: 0x04, c: 0x06, x: 0x1b, z: 0x1d };

type Stroke = Pick<KeyboardEvent, "key" | "metaKey" | "shiftKey" | "altKey" | "ctrlKey" | "isComposing">;

/// What a key press holds down, modifiers first, or `null` where it is text or
/// Carbon's own.
export function strokeOf(event: Stroke): number[] | null {
  if (event.isComposing) return null;
  const chord = event.metaKey && !event.ctrlKey && !event.altKey ? CHORDS[event.key.toLowerCase()] : undefined;
  if (chord !== undefined) return [...(event.shiftKey ? [SHIFT] : []), COMMAND, chord];
  const key = KEYS[event.key];
  // ⇧Tab is the way out for a reader without a pointer.
  if (key === undefined || (event.key === "Tab" && event.shiftKey)) return null;
  const caret = event.key.startsWith("Arrow") || event.key === "Backspace";
  if ((event.metaKey || event.ctrlKey) && !caret) return null;
  return [
    ...(event.ctrlKey ? [CONTROL] : []),
    ...(event.shiftKey ? [SHIFT] : []),
    ...(event.altKey ? [OPTION] : []),
    ...(event.metaKey ? [COMMAND] : []),
    key,
  ];
}

/// The largest the screen can be drawn in a box, never past its own pixels.
export function fit(screen: { width: number; height: number }, box: { width: number; height: number }, density: number) {
  const scale = Math.min(box.width / screen.width, box.height / screen.height, 1 / density);
  return { width: Math.max(0, Math.floor(screen.width * scale)), height: Math.max(0, Math.floor(screen.height * scale)) };
}
