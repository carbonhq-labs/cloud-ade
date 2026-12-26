import { checkDocument, readDocument } from "./model.js";
import type { Document, Layer } from "./document";

type Page = Document["pages"][number];

const TWICE = "Duplicate canvas identifiers.";
const DAMAGE = [TWICE, "Invalid layer hierarchy.", "This canvas contains unsupported data."];
/** Whether the layers list may be behind a refused read. Only `openDocument` can tell. */
export const maybeLayerDamage = (error: unknown) => error instanceof Error && DAMAGE.includes(error.message);

/**
 * A saved canvas, repaired where the layers list damaged it (#223), and what was repaired. Any other
 * file reads as `readDocument` reads it, and is refused with the same error.
 */
export function openDocument(raw: string): { doc: Document; repairs: string[] } {
  try {
    return { doc: readDocument(raw), repairs: [] };
  } catch (error) {
    if (!maybeLayerDamage(error)) throw error;
    try {
      const repaired = repair(JSON.parse(raw));
      if (repaired) return { doc: readDocument(JSON.stringify(repaired.doc)), repairs: repaired.repairs };
    } catch {
      // The first error says what is wrong with the file.
    }
    throw error;
  }
}

const LAYERS = '\n  "elements": [\n', END = "\n  ]", HERE = "layers go here";

/**
 * Versions of one canvas, each opened as `openDocument` opens it. A layer whose text is in several is
 * read and checked once, and is the same object in all of them. `sound` are the versions an earlier
 * read by this very check found sound, whose layers are not checked again.
 */
export function openVersions(raws: string[], sound: boolean[] = []): { doc: Document; repairs: string[] }[] {
  const read = new Map<string, Layer>();
  return raws.map((raw, i) => sharingLayers(raw, read, !!sound[i]) ?? openDocument(raw));
}

/** Null for a file in another layout than `canvasContent` writes, and for any that is not sound. */
function sharingLayers(raw: string, read: Map<string, Layer>, sound: boolean) {
  const from = raw.indexOf(LAYERS) + LAYERS.length, to = raw.indexOf(END, from);
  if (from < LAYERS.length || to < 0) return null;
  try {
    // No string holds a raw line break. So where the file reads without its layers and each of them
    // reads by itself, the two together are the file.
    const doc = JSON.parse(raw.slice(0, from) + JSON.stringify(HERE) + raw.slice(to));
    if (doc.elements.length !== 1 || doc.elements[0] !== HERE) return null;
    const unread = new Map<string, Layer>();
    doc.elements = raw.slice(from, to).split("\n,").map((text) => {
      let layer = read.get(text) ?? unread.get(text);
      if (!layer) unread.set(text, (layer = JSON.parse(text) as Layer));
      return layer;
    });
    checkDocument(doc, sound ? [] : [...unread.values()]);
    for (const [text, layer] of unread) read.set(text, layer);
    return { doc: doc as Document, repairs: [] };
  } catch {
    // `openDocument` repairs it, or says what is wrong.
    return null;
  }
}

const named = (layer: Layer) => `“${layer.name}”`;
/** What a copy looks like: all but its place, and the effect ids an ⌥ drag draws anew. */
const look = (layer: Layer) =>
  JSON.stringify({ ...layer, parent: undefined, x: undefined, y: undefined }, (key, value) =>
    key === "effects" || key === "stops" ? value.map((item: object) => ({ ...item, id: "" })) : value);
const unplaced = (layer: Layer) => layer.parent === undefined;
const minted = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * Whether two layers with one id are copies the layers list left, rather than two layers or two
 * edits of one. It moved a copy without shifting it on the page, and a rename or a move went to both.
 */
function sameLayer(a: Layer, b: Layer) {
  if (a.kind !== b.kind || a.page !== b.page || a.name !== b.name || a.group !== b.group) return false;
  // Copying a frame that held one copy of a layer left the other with no parent, under an id made for both.
  if (unplaced(a) || unplaced(b)) return minted.test(a.id);
  const together = a.parent === b.parent;
  if (together && Math.hypot(a.x - b.x, a.y - b.y) > 0.01) return false;
  if (!a.effects.length && !b.effects.length) return true;
  // The same copying gave each its own effect ids.
  return a.effects.some((e) => b.effects.some((o) => o.id === e.id)) || (minted.test(a.id) && (together || look(a) === look(b)));
}

/** Undoes what the layers list did wrong. Null where the file shows other damage. */
function repair(doc: Document) {
  if (doc.elements.some(unplaced)) {
    const placed = { ...doc, elements: doc.elements.map((l) => (unplaced(l) ? { ...l, parent: null } : l)) };
    try {
      checkDocument(placed);
      return null;
    } catch (error) {
      if (!(error instanceof Error) || error.message !== TWICE) return null;
    }
  }
  const copies = new Map<string, { all: Layer[]; first: number; last: number }>();
  doc.elements.forEach((layer, i) => {
    const seen = copies.get(layer.id);
    if (!seen) copies.set(layer.id, { all: [layer], first: i, last: i });
    else {
      seen.all.push(layer);
      seen.last = i;
    }
  });
  // What the board drew: every copy whose parents reach the page.
  const under = new Map<string | null, string[]>();
  for (const { id, parent } of doc.elements) {
    const list = under.get(parent);
    if (list) list.push(id);
    else under.set(parent, [id]);
  }
  const drawn = new Set<string | null>([null]);
  for (const id of drawn) for (const child of under.get(id) ?? []) drawn.add(child);

  // Dragging a frame stored after its child wrote the moved frame over that child and left the frame
  // where it was, and restacking such a frame repeated it with all it held. The last copy is the one
  // to keep: it was drawn where the frame had been, and every later edit went to it.
  const doubled = [...copies.values()].filter(({ all }) => all.length > 1 && all[0].kind === "Frame");
  const layers = new Map<string, Layer>();
  const apart = new Map<string, Layer[]>();
  for (const [id, { all }] of copies) {
    let kept = all.at(-1)!;
    const text = JSON.stringify(kept);
    const others = all.filter((copy) => copy !== kept && JSON.stringify(copy) !== text);
    if (others.length && !doubled.length) return null;
    if (!others.every((copy) => sameLayer(copy, kept))) return null;
    if (!drawn.has(kept.parent)) {
      const placed = others.filter((copy) => drawn.has(copy.parent)).at(-1) ?? [...others, kept].filter((copy) => !unplaced(copy)).at(-1);
      if (!placed) return null;
      kept = { ...kept, parent: placed.parent, x: placed.x, y: placed.y };
    }
    layers.set(id, kept);
    apart.set(id, others);
  }

  const children = new Map<string | null, Layer[]>();
  for (const layer of layers.values()) {
    const list = children.get(layer.parent);
    if (list) list.push(layer);
    else children.set(layer.parent, [layer]);
  }
  const repairs: string[] = [];
  const holderOf = (id: string | null) => (id === null ? "on the page" : layers.has(id) ? "in " + named(layers.get(id)!) : "in a layer that is gone from the file");
  for (const [id, { all }] of copies) {
    if (all.length === 1) continue;
    const kept = layers.get(id)!, others = apart.get(id)!;
    const within = kept.parent !== null && copies.get(kept.parent);
    if (!others.length && within && within.all.length > 1) continue;
    const holders = new Set([...all.filter((copy) => !unplaced(copy)), kept].map((copy) => copy.parent));
    const held = children.get(id)?.some((l) => copies.get(l.id)!.all.length > 1);
    const times = all.length === 2 ? "twice" : all.length + " times";
    const where = holders.size > 1 ? `, ${[...holders].map(holderOf).join(" and ")}` : held ? ", with layers inside it" : "";
    const differs = others.some((copy) => look(copy) !== look(kept));
    repairs.push(`${named(kept)} was in the file ${times}${where}. The copy ${holders.size > 1 || all.some(unplaced) ? holderOf(kept.parent) : "in front"} is kept${differs ? ", with the look of the last one" : ""}.`);
  }

  /** The doubled frame whose layers are stored round place `i`, for one whose own parent is gone. */
  const spans = doubled.map(({ all: [frame] }) => {
    const inside = new Set([frame.id]);
    let from = Infinity, to = 0;
    for (const id of inside) {
      from = Math.min(from, copies.get(id)!.first);
      to = Math.max(to, copies.get(id)!.last);
      for (const l of children.get(id) ?? []) inside.add(l.id);
    }
    return { frame, from, to };
  }).sort((a, b) => a.to - a.from - (b.to - b.from));
  const frameAround = (i: number, page: string) => spans.find((s) => s.frame.page === page && s.from < i && i < s.to)?.frame.id ?? null;
  const beside = new Map<string, Layer[]>();
  const kept: Layer[] = [];
  for (const [i, { id }] of doc.elements.entries()) {
    if (copies.get(id)!.last !== i) continue;
    const layer = layers.get(id)!;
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
      // Its parent is a layer a frame was written over. Nothing else loses one, so without such a frame this is other damage.
      if (!doubled.length) return null;
      parent = frameAround(i, layer.page);
      if (!passed.size) repairs.push(`${named(layer)} was inside a layer that is gone from the file, and is now ${holderOf(parent)}.`);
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
  if (doubled.length) repairs.push("An older version of Carbon could lose a layer when it saved a frame twice, so one may be missing.");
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

/**
 * Throws where `doc` could not be opened once saved. Only `layers` and `pages`, those an edit
 * changed, are looked into: a page can hold thousands of pencil strokes, and every edit waits here.
 */
export function checkOpens(doc: Document, layers: readonly Layer[] = doc.elements, pages: readonly Page[] = doc.pages) {
  const { elements, pages: all, ...rest } = doc;
  const changed = new Set(pages);
  const seen = all.map((page) => (changed.has(page) ? saved(page) : { id: page.id, name: page.name, background: page.background }));
  checkDocument({ ...saved(rest), pages: seen, elements }, saved(layers));
}

/** Why `next` could not be opened once saved, where it was edited from the sound `before`; empty where it could. */
export function editRefusal(before: Document, next: Document) {
  const layers = new Set(before.elements), pages = new Set(before.pages);
  try {
    checkOpens(next, next.elements.filter((l) => !layers.has(l)), next.pages.filter((p) => !pages.has(p)));
    return "";
  } catch (error) {
    return `That edit was not made, because the canvas could not be opened again after it. (${error instanceof Error ? error.message : error})`;
  }
}
