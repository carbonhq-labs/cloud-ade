import { checkDocument, readDocument } from "./model.js";
import type { Document, Layer } from "./document";

const DAMAGE = ["Duplicate canvas identifiers.", "Invalid layer hierarchy."];
export const isLayerDamage = (error: unknown) => error instanceof Error && DAMAGE.includes(error.message);

/**
 * A saved canvas, repaired where the layers list damaged it (#223), and what was repaired. Any other
 * file reads as `readDocument` reads it, and is refused with the same error.
 */
export function openDocument(raw: string): { doc: Document; repairs: string[] } {
  try {
    return { doc: readDocument(raw), repairs: [] };
  } catch (error) {
    const repaired = isLayerDamage(error) && repair(JSON.parse(raw));
    if (!repaired) throw error;
    try {
      return { doc: readDocument(JSON.stringify(repaired.doc)), repairs: repaired.repairs };
    } catch {
      throw error;
    }
  }
}

const named = (layer: Layer) => `“${layer.name}”`;
const withoutPlace = (layer: Layer) => JSON.stringify({ ...layer, parent: null, x: 0, y: 0 });

/** Undoes what a drag in the layers list did wrong. Null where the file shows other damage. */
function repair(doc: Document) {
  const repairs: string[] = [];
  const ids = new Set(doc.elements.map((l) => l.id));
  const layers = new Map<string, Layer>();
  const twice = new Set<Layer>();
  // Dragging a frame stored after its child wrote the moved frame over the child. The first copy
  // is thus the moved one, and the second the frame from before the drag.
  for (const layer of doc.elements) {
    const moved = layers.get(layer.id);
    if (!moved) {
      layers.set(layer.id, layer);
      continue;
    }
    if (moved.kind !== "Frame" || layer.kind !== "Frame" || moved.page !== layer.page) return null;
    if (!twice.has(moved)) repairs.push(`${named(moved)} was stored twice, over a layer inside it that is no longer in the file.`);
    twice.add(moved);
    if (withoutPlace(moved) === withoutPlace(layer)) continue;
    // Edited since, so each copy holds something the other lacks.
    let n = 2;
    while (ids.has(`${layer.id}-${n}`)) n++;
    const id = `${layer.id}-${n}`;
    ids.add(id);
    layers.set(id, { ...layer, id });
    repairs.push(`The two copies of ${named(moved)} differ, so both are kept.`);
  }

  const beside = new Map<string, Layer[]>();
  const kept: Layer[] = [];
  for (const layer of layers.values()) {
    let { x, y, parent } = layer;
    const passed = new Set<Layer>();
    let holder = parent === null ? undefined : layers.get(parent);
    const direct = holder;
    while (holder && holder.kind !== "Frame") {
      if (passed.has(holder) || holder.page !== layer.page) return null;
      passed.add(holder);
      x += holder.x;
      y += holder.y;
      parent = holder.parent;
      holder = parent === null ? undefined : layers.get(parent);
    }
    if (parent !== null && !holder) {
      // Its parent is the layer a frame was written over. Nothing else loses one, so without such a frame this is other damage.
      if (!twice.size) return null;
      const homes = [...twice].filter((frame) => frame.page === layer.page);
      const home = homes.length === 1 ? homes[0] : null;
      parent = home?.id ?? null;
      if (!passed.size) repairs.push(`${named(layer)} was inside the missing layer and is now ${home ? "in " + named(home) : "on the page"}.`);
    }
    const placed = parent === layer.parent ? layer : { ...layer, parent, x, y };
    if (!direct || !passed.size) {
      kept.push(placed);
      continue;
    }
    repairs.push(`${named(layer)} was inside ${named(direct)}, which is not a frame, and is now in front of it.`);
    const list = beside.get(direct.id);
    if (list) list.push(placed);
    else beside.set(direct.id, [placed]);
  }
  // Right after what held it, so it still paints over that and under what came next.
  const withBeside = (layer: Layer): Layer[] => [layer, ...(beside.get(layer.id) ?? []).flatMap(withBeside)];
  return { doc: { ...doc, elements: kept.flatMap(withBeside) }, repairs };
}

/** A value as its file holds it, without the keys an edit left undefined. Text is shared, since media runs to megabytes. */
function saved<T>(value: T): T {
  if (Array.isArray(value)) return value.map(saved) as T;
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).flatMap(([key, v]) => (v === undefined ? [] : [[key, saved(v)]]))) as T;
}

/** Throws where `doc` could not be opened once saved. Only the layers in `changed` are checked one by one. */
export function checkOpens(doc: Document, changed: readonly Layer[] = doc.elements) {
  const { elements, ...rest } = doc;
  checkDocument({ ...saved(rest), elements }, saved(changed));
}

/** Why `next` could not be opened once saved, where it was edited from the sound `before`; empty where it could. */
export function editRefusal(before: Document, next: Document) {
  const old = new Set(before.elements);
  try {
    checkOpens(next, next.elements.filter((l) => !old.has(l)));
    return "";
  } catch (error) {
    return `That edit was not made, because the canvas could not be opened again after it. (${error instanceof Error ? error.message : error})`;
  }
}
