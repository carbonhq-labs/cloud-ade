import type { Area } from "./paintBounds";

/** The drawn area, marked when a pan grew it past what the screen needs, so it shrinks once still. */
export type DrawnArea = Area & { grown?: true };

/**
 * The part of the page worth drawing after a camera move: `visible` plus half a screen past each
 * edge, kept or grown rather than replaced where replacing would unmount layers for nothing.
 * `zoomed` says the move changed the zoom; `settled` that the camera has since been still.
 */
export function nextArea(area: DrawnArea | null, visible: Area, { zoomed, settled }: { zoomed: boolean; settled: boolean }): DrawnArea {
  const w = visible.right - visible.left,
    h = visible.bottom - visible.top;
  const fresh = { left: visible.left - w / 2, top: visible.top - h / 2, right: visible.right + w / 2, bottom: visible.bottom + h / 2 };
  if (!area) return fresh;
  const tooLarge = (a: Area) => a.right - a.left > 3 * w || a.bottom - a.top > 3 * h;
  const covers = area.left <= visible.left && area.top <= visible.top && area.right >= visible.right && area.bottom >= visible.bottom;
  // Far larger than needed, as after zooming in from a fitted view: let go, or nothing is ever
  // culled. Not mid-zoom: unmounting thousands of layers took a frame of 100ms or more per zoom
  // step, for layers already off screen, so a zoom lets go once the camera is still (CBN-352).
  // A pan lets go at once, since a huge page drawn whole pans at a few frames a second.
  // What a pan grew is let go of once the camera is still, in one commit after the gesture.
  if (covers) return (settled || !zoomed) && tooLarge(area) ? fresh : settled && area.grown ? fresh : area;
  const overlaps = area.left < fresh.right && fresh.left < area.right && area.top < fresh.bottom && fresh.top < area.bottom;
  const spanned: DrawnArea = {
    left: Math.min(area.left, fresh.left),
    top: Math.min(area.top, fresh.top),
    right: Math.max(area.right, fresh.right),
    bottom: Math.max(area.bottom, fresh.bottom),
  };
  // A zoom keeps what it drew while it grows, so a fast out-and-in mounts each layer once. Not a
  // jump to a view elsewhere, such as a saved view on reopen or an agent's `view`: the box round
  // both would mount every layer between them, the freeze huge pages open at 100% to avoid.
  if (zoomed && overlaps) return area.grown ? { ...spanned, grown: true } : spanned;
  // A pan mounts only what comes into view and unmounts nothing until it stops: a mid-pan commit
  // that also took the layers behind it off cost a long frame, and panning back mounted them again.
  // It stays within the size a pan lets go of, so a long pan still replaces the area as it goes.
  if (!zoomed && !settled && overlaps && !tooLarge(spanned)) return { ...spanned, grown: true };
  return fresh;
}
