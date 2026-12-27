import type { Viewport } from "@ui-sdk/core";
import type { Area } from "./paintBounds";

export type PreviewSample = Viewport & { timeMs: number; pageId?: string };
export type PreviewFrame = Area & { id: string };
type Size = { width: number; height: number };

const LOOKAHEAD_MS = 200;
const IDLE_MS = 150;
const MAX_CANDIDATES = 4;
// Match the editor's viewport limits in primitive.ts without loading the editor.
const MIN_ZOOM = 0.05, MAX_ZOOM = 16;

/** The board under the viewport, before any overscan for drawing layers. */
export function previewArea({ x, y, zoom }: Viewport, { width, height }: Size): Area {
  return { left: -x / zoom, top: -y / zoom, right: (width - x) / zoom, bottom: (height - y) / zoom };
}

function overlaps(a: Area, b: Area) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

/** A pinch alone can't move both edges in the same direction with the pointer on screen. */
function sharedPan(a: number, b: number) {
  return a * b > 0 ? Math.sign(a) * Math.min(Math.abs(a), Math.abs(b)) : 0;
}

/** All four edges must overlap the frame at the same time, even on a diagonal pan. */
function firstEntry(view: Area, step: Area, frame: Area, limit: number) {
  let enter = 0, leave = limit;
  function cross(gap: number, speed: number) {
    if (speed > 0) enter = Math.max(enter, gap / speed);
    else if (speed < 0) leave = Math.min(leave, gap / speed);
    else if (gap >= 0) leave = 0;
  }
  cross(frame.left - view.right, step.right);
  cross(view.left - frame.right, -step.left);
  cross(frame.top - view.bottom, step.bottom);
  cross(view.top - frame.bottom, -step.top);
  return enter < leave ? enter : Infinity;
}

/**
 * Offscreen IDs in order of arrival. Replace the previous guesses on each call and request
 * these after visible work in the same queue. Pass samples oldest first, scoped to one page
 * or tagged with pageId. A repeated position marks a stop.
 */
export function predictPreviews(samples: readonly PreviewSample[], viewport: Size, frames: readonly PreviewFrame[]): string[] {
  // A single interval lets a reversal retire the old path on the very first step.
  const prev = samples.at(-2), now = samples.at(-1);
  if (!prev || !now || prev.pageId !== now.pageId) return [];
  const elapsed = now.timeMs - prev.timeMs;
  if (!(elapsed > 0 && elapsed < IDLE_MS && viewport.width > 0 && viewport.height > 0)) return [];
  const scale = now.zoom / prev.zoom;
  if (!(now.zoom > 0 && scale > 0.5 && scale < 2)) return [];
  const before = previewArea(prev, viewport), view = previewArea(now, viewport);
  if (!overlaps(before, view)) return [];

  // Each edge's distance from a fixed pointer scales with 1/zoom. All four edges
  // therefore travel the same multiple of their last step, even for an off-centre pinch.
  const step = {
    left: view.left - before.left, right: view.right - before.right,
    top: view.top - before.top, bottom: view.bottom - before.bottom,
  };
  const dx = Math.max(Math.abs(step.left), Math.abs(step.right));
  const dy = Math.max(Math.abs(step.top), Math.abs(step.bottom));
  if (Math.max(dx, dy) * now.zoom < 0.5) return [];
  const intervals = LOOKAHEAD_MS / elapsed;
  const target = now.zoom * scale ** intervals;
  const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, target));
  const travel = scale === 1 ? intervals : (now.zoom / zoom - 1) / (1 - scale);
  const width = view.right - view.left, height = view.bottom - view.top;
  const limit = Math.min(travel, width / dx, height / dy);

  // Wheel pans continue after zoom clamps, spending only the remaining time and distance.
  let pan: { view: Area; step: Area; limit: number } | undefined;
  if (zoom !== target && scale !== 1 && limit === travel && travel >= 0) {
    const remaining = intervals - Math.log(zoom / now.zoom) / Math.log(scale);
    const x = sharedPan(step.left, step.right) * prev.zoom / zoom;
    const y = sharedPan(step.top, step.bottom) * prev.zoom / zoom;
    if (x || y) {
      pan = {
        view: {
          left: view.left + step.left * limit, right: view.right + step.right * limit,
          top: view.top + step.top * limit, bottom: view.bottom + step.bottom * limit,
        },
        step: { left: x, right: x, top: y, bottom: y },
        limit: Math.min(remaining,
          x ? (width - dx * limit) / Math.abs(x) : Infinity,
          y ? (height - dy * limit) / Math.abs(y) : Infinity,
        ),
      };
    }
  }
  if (!(limit > 0) && !pan) return [];

  const best: { id: string; entry: number }[] = [];
  for (const frame of frames) {
    if (overlaps(view, frame) || !(frame.left < frame.right && frame.top < frame.bottom)) continue;
    let entry = firstEntry(view, step, frame, limit);
    if (entry === Infinity && pan) entry = limit + firstEntry(pan.view, pan.step, frame, pan.limit);
    if (entry === Infinity) continue;
    let index = best.length;
    while (index && entry < best[index - 1].entry) index--;
    if (index === MAX_CANDIDATES) continue;
    best.splice(index, 0, { id: frame.id, entry });
    if (best.length > MAX_CANDIDATES) best.pop();
  }
  return best.map(({ id }) => id);
}

/** For change-only camera subscriptions. Reset on teardown or an explicit jump to a saved view. */
export function createPreviewPrediction(replace: (ids: string[]) => void) {
  let previous: PreviewSample | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  function reset() {
    clearTimeout(idle);
    previous = undefined;
    replace([]);
  }
  return {
    update(sample: PreviewSample & { pageId: string }, viewport: Size, frames: readonly PreviewFrame[]) {
      clearTimeout(idle);
      const ids = previous ? predictPreviews([previous, sample], viewport, frames) : [];
      previous = sample;
      if (ids.length) idle = setTimeout(reset, IDLE_MS);
      replace(ids);
    },
    reset,
  };
}

type Candidate = { id: string; width: number; height: number; bounds?: Area };

/** While moving, spend only spare capacity on the forecast. At rest warm the remaining drawn area. */
export function previewPriorities(
  frames: readonly Candidate[], view: Area, predicted: readonly string[] | null, maxCount: number, maxBytes: number,
) {
  const priorities = new Map<string, number>();
  const add = ({ id, width, height }: Candidate) => {
    const bytes = 4 * width * height;
    if (priorities.size >= maxCount || bytes > maxBytes || priorities.has(id)) return;
    maxBytes -= bytes;
    priorities.set(id, priorities.size);
  };
  for (const frame of frames) {
    if (!frame.bounds || overlaps(view, frame.bounds)) add(frame);
  }
  const visibleCount = priorities.size;
  if (predicted) {
    for (const id of predicted) {
      const frame = frames.find(f => f.id === id);
      if (frame) add(frame);
    }
  } else {
    for (const frame of frames) add(frame);
  }
  return { priorities, visibleCount };
}
