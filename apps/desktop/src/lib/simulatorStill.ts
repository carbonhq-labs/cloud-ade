import type { AskHit } from "@/lib/askOverlay.js";
import { shorten } from "@/lib/shorten";
import type { AnnotationRect } from "@/types/events";
import type { SimulatorElement, SimulatorStill } from "@/types/simulator";

/// Where the still is drawn on the board: its corner, and how many of the
/// board's pixels a point on the device's screen takes.
export type Placed = { x: number; y: number; scale: number };

export const toBoard = (rect: AnnotationRect, { x, y, scale }: Placed): AnnotationRect =>
  ({ x: x + rect.x * scale, y: y + rect.y * scale, width: rect.width * scale, height: rect.height * scale });

/// The part of `rect` that is on the screen, or `null` where none of it is.
export function onScreen(rect: AnnotationRect, { width, height }: Pick<SimulatorStill, "width" | "height">): AnnotationRect | null {
  const x = Math.max(0, rect.x), y = Math.max(0, rect.y);
  const right = Math.min(width, rect.x + rect.width), bottom = Math.min(height, rect.y + rect.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

const says = (element: SimulatorElement) => element.label || element.value;

/// What is under a point, in the device's own points: the smallest element
/// there, and of two the same size the one that says something.
export function elementUnder(still: SimulatorStill, x: number, y: number): SimulatorElement | null {
  let best: SimulatorElement | null = null;
  const area = (e: SimulatorElement) => e.frame[2] * e.frame[3];
  for (const element of still.elements) {
    const [left, top, width, height] = element.frame;
    if (width <= 0 || height <= 0 || x < left || y < top || x >= left + width || y >= top + height) continue;
    const smaller = !best || area(element) < area(best);
    if (smaller || (best && area(element) === area(best) && !says(best) && says(element))) best = element;
  }
  return best;
}

/// The element as an annotation names it, spelled the way `carbon simulator
/// snapshot` does so the agent finds the same one.
export function hitFor(element: SimulatorElement, placed: Placed): AskHit {
  const [x, y, width, height] = element.frame;
  const text = shorten(says(element), 200);
  return {
    rect: toBoard({ x, y, width, height }, placed),
    target: { kind: "element", tag: element.role, text, selector: text ? `${element.role} "${text}"` : element.role },
  };
}
