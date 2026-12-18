import type { Viewport } from "@ui-sdk/core";

/** One wheel event, in CSS pixels, with the pointer measured from the board's top left. */
export type WheelStep = { dx: number; dy: number; zoom: boolean; x: number; y: number };

/**
 * Where a run of wheel steps leaves the view, each step taken exactly as the SDK's `wheel` takes
 * one event: a pan by the deltas, or with Ctrl or ⌘ (how a trackpad pinch arrives) a zoom about
 * the pointer, clamped at every step so a pinch past the limit stops where one event at a time would.
 */
export function foldWheel(view: Viewport, steps: readonly WheelStep[], minZoom: number, maxZoom: number): Viewport {
  let { x, y, zoom } = view;
  for (const s of steps) {
    if (!s.zoom) {
      x -= s.dx;
      y -= s.dy;
      continue;
    }
    const delta = Math.max(-50, Math.min(50, s.dy));
    const next = Math.min(maxZoom, Math.max(minZoom, zoom * Math.exp(-delta * 0.01)));
    const k = next / zoom;
    x = s.x - (s.x - x) * k;
    y = s.y - (s.y - y) * k;
    zoom = next;
  }
  return { x, y, zoom };
}

/**
 * Holds wheel events until the next frame and hands them over together, so the view is written
 * once a frame rather than once an event: a trackpad sends several a frame, and each write
 * restyled the world and the overlays and woke every camera listener.
 */
export function wheelFrame(
  write: (events: WheelEvent[]) => void,
  frame: (run: () => void) => number = requestAnimationFrame,
  cancelFrame: (id: number) => void = cancelAnimationFrame,
) {
  let held: WheelEvent[] = [];
  let pending = 0;
  const flush = () => {
    pending = 0;
    const events = held;
    held = [];
    if (events.length) write(events);
  };
  return {
    push(event: WheelEvent) {
      held.push(event);
      pending ||= frame(flush);
    },
    /** Writes whatever is held now, as a view change that must not wait for the frame needs. */
    flush() {
      if (pending) cancelFrame(pending);
      flush();
    },
    cancel() {
      if (pending) cancelFrame(pending);
      pending = 0;
      held = [];
    },
  };
}
