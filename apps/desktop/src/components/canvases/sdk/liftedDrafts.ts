import type { Document } from "@/components/canvases/document";
import { subtree } from "./doc";

/**
 * Most layers a drag lifts onto compositing layers of their own. Past it, a select-all drag on a big
 * page would hold hundreds of backing stores at once, so it moves on the shared layer as before.
 */
export const MAX_LIFTED = 20;

/**
 * An offset in canvas units, rounded so it moves the layer by whole device pixels at this zoom. A
 * lifted layer's bitmap is drawn where it rests; moved by a fraction of a device pixel, it would be
 * resampled and its text go soft.
 */
export function onDevicePixels(d: number, zoom: number, dpr: number): number {
  const scale = zoom * dpr;
  return scale > 0 ? Math.round(d * scale) / scale : d;
}

const isolated = new WeakMap<Document["elements"], Map<string, boolean>>();

/**
 * Whether a layer's subtree paints the same inside a stacking context of its own, which lifting it
 * (and a `translate`) makes. A blend mode or a z-index below it would stop reaching what lies behind
 * the layer, and a backdrop filter would stop seeing it. Kept per document, since a resize asks per step.
 */
export function keepsStacking(doc: Document, key: string): boolean {
  let known = isolated.get(doc.elements);
  if (!known) isolated.set(doc.elements, (known = new Map()));
  let keeps = known.get(key);
  if (keeps === undefined) {
    const inside = subtree(doc, [key]);
    keeps = !doc.elements.some((l) => {
      if (!inside.has(l.id)) return false;
      const style = l.style as Record<string, string | undefined>;
      const set = (v: string | undefined, none: string) => !!v && v !== none;
      if (l.effects.some((e) => e.enabled && e.kind === "Backdrop filter")) return true;
      if (set(style.backdropFilter, "none") || set(style.WebkitBackdropFilter, "none")) return true;
      if (l.id === key) return false;
      const blend = style.mixBlendMode,
        z = style.zIndex;
      return set(blend, "normal") || set(z, "auto");
    });
    known.set(key, keeps);
  }
  return keeps;
}
