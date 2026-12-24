import { duplicateLayer, pixels, readDocument, uid, type Document, type Effect, type Layer, type Token } from "./document";
import type { Rect } from "./sdk/guides";

/** Layers on the clipboard, as a custom type so a text field never receives them. */
export const LAYERS_TYPE = "application/x-carbon-canvas-layers";
const PAGE = "clipboard";
// The canvas document's own limit; a clipboard can hold no more than a file could.
const MAX_BYTES = 256 * 1024 * 1024;
const LAYER_KEYS = ["id", "page", "parent", "kind", "group", "lockedRatio", "name", "text", "runs", "x", "y", "style",
  "shape", "video", "poster", "code", "css", "path", "effects"] as const;
const EFFECT_KEYS = ["id", "kind", "enabled", "fields", "stops"] as const;
const PATH_KEYS = ["d", "width", "height", "fillRule", "network"] as const;

/** Layers copied off one canvas: a one-page document whose top-level layers sit where they were on their page. */
export type Clip = Document & { carbon: "layers" };

const pick = <T extends object>(from: T, keys: readonly string[]) =>
  Object.fromEntries(keys.filter((k) => Object.hasOwn(from, k)).map((k) => [k, from[k as keyof T]])) as T;

/** Every string a token can be bound through: styles, run styles, effect fields and gradient stops. */
function mapValues(layer: Layer, map: (value: string) => string): Layer {
  const record = (r: Record<string, string>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, map(v)]));
  return {
    ...layer,
    style: record(layer.style),
    ...(layer.runs && { runs: layer.runs.map((run) => ({ ...run, style: record(run.style) })) }),
    effects: layer.effects.map((e: Effect) => ({
      ...e,
      fields: record(e.fields),
      ...(e.stops && { stops: e.stops.map((s) => ({ ...s, color: map(s.color) })) }),
    })),
  };
}

/**
 * The layers `ids` name, with their children, effects, images and the tokens they use, as clipboard
 * text. `at` says where each top-level layer sits on its page; the document's own position is
 * relative to a parent, and an auto layout child's is not drawn at all.
 */
export function copyLayers(doc: Document, ids: string[], at: (id: string) => { x: number; y: number }): string {
  const chosen = new Set(ids);
  const all = new Map(doc.elements.map((l) => [l.id, l]));
  const ancestors = (l: Layer) => {
    const out: string[] = [];
    for (let p = l.parent; p; p = all.get(p)?.parent ?? null) out.push(p);
    return out;
  };
  const roots = new Set(doc.elements.filter((l) => chosen.has(l.id) && !ancestors(l).some((a) => chosen.has(a))).map((l) => l.id));
  const family = new Set(roots);
  for (const l of doc.elements) if (!family.has(l.id) && ancestors(l).some((a) => roots.has(a))) family.add(l.id);
  const used = new Set<string>();
  const note = (v: string) => {
    if (v.startsWith("@")) used.add(v.slice(1));
    return v;
  };
  const elements = doc.elements
    .filter((l) => family.has(l.id))
    .map((l) => {
      mapValues(l, note);
      return roots.has(l.id) ? { ...l, page: PAGE, parent: null, ...at(l.id) } : { ...l, page: PAGE };
    });
  const clip: Clip = {
    carbon: "layers",
    version: 1,
    pages: [{ id: PAGE, name: "Clipboard", background: "transparent" }],
    tokens: doc.tokens.filter((t) => used.has(t.id)),
    elements,
  };
  return JSON.stringify(clip);
}

/**
 * Reads clipboard text back into layers. Anything can write this type, so it passes the same
 * checks a canvas file does, and keys the editor does not know are dropped.
 */
export function readLayers(raw: string): Clip {
  if (typeof raw !== "string" || raw.length > MAX_BYTES) throw Error("The clipboard holds too much to paste.");
  let doc: Clip;
  try {
    doc = readDocument(raw) as Clip;
  } catch {
    throw Error("The clipboard holds layers this canvas cannot read.");
  }
  if (doc.carbon !== "layers" || doc.pages.length !== 1 || !doc.elements.length || !doc.elements.some((l) => l.parent === null))
    throw Error("The clipboard holds layers this canvas cannot read.");
  return {
    carbon: "layers",
    version: 1,
    pages: [{ id: doc.pages[0].id, name: "Clipboard", background: "transparent" }],
    tokens: doc.tokens.map((t) => pick(t, ["id", "kind", "name", "value"])),
    elements: doc.elements.map((l) => {
      const layer = pick(l, LAYER_KEYS);
      layer.effects = l.effects.map((e) => pick(e, EFFECT_KEYS));
      if (l.path) layer.path = pick(l.path, PATH_KEYS);
      return layer;
    }),
  };
}

/**
 * What a copied token reads as here: the same token when this canvas has it, else one of the same
 * kind and name, else its value written in. Pasting never adds tokens to a canvas.
 */
function tokenMap(target: Token[], copied: Token[]) {
  const ids = new Map(target.map((t) => [t.id, t]));
  const map = new Map<string, string>();
  for (const t of copied) {
    if (ids.get(t.id)?.kind === t.kind) continue;
    const same = target.find((x) => x.kind === t.kind && x.name === t.name);
    map.set("@" + t.id, same ? "@" + same.id : t.value);
  }
  return map;
}

const boxOf = (l: Layer): Rect => ({
  left: l.x,
  top: l.y,
  right: l.x + (pixels(l.style.width) || 0),
  bottom: l.y + (pixels(l.style.height) || 0),
});

/** Where a paste goes. `origin` is where `parent`'s own coordinates start on the page. */
export type PasteTarget = { page: string; parent: string | null; area?: Rect; origin: { x: number; y: number } };

/**
 * A clip's layers made ready for a canvas, with new ids from `duplicateLayer`. They keep their
 * place on the page while any of them would show in `area` (the view, or the parent's box);
 * otherwise they land centred in it. `ids` are the top-level ones, in the clip's order.
 */
export function pasteLayers(clip: Clip, target: Token[], { page, parent, area, origin }: PasteTarget): { layers: Layer[]; ids: string[] } {
  const roots = clip.elements.filter((l) => l.parent === null);
  // Folded rather than spread: Math.min(...) overflows on a big page.
  const bounds = roots.map(boxOf).reduce((a, b) => ({
    left: Math.min(a.left, b.left),
    top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom),
  }));
  let dx = 0,
    dy = 0;
  if (area && !(bounds.left <= area.right && bounds.right >= area.left && bounds.top <= area.bottom && bounds.bottom >= area.top)) {
    dx = (area.left + area.right - bounds.left - bounds.right) / 2;
    dy = (area.top + area.bottom - bounds.top - bounds.bottom) / 2;
  }
  // One frame round them all, so many layers are one copy rather than a walk of the clip each.
  const all: Layer = { ...roots[0], id: uid(), kind: "Frame", effects: [] };
  const held = clip.elements.map((l) => (l.parent === null ? { ...l, parent: all.id } : l));
  const { elements, copies: [{ id: allCopy, idMap }] } = duplicateLayer({ ...clip, elements: [all, ...held] }, { id: all.id });
  const fresh = new Set(Object.values(idMap));
  const tokens = tokenMap(target, clip.tokens);
  const layers = elements
    .filter((l) => fresh.has(l.id) && l.id !== allCopy)
    .map((l) => {
      const layer = mapValues({ ...l, page }, (v) => tokens.get(v) ?? v);
      return l.parent === allCopy ? { ...layer, parent, x: Math.round(l.x + dx - origin.x), y: Math.round(l.y + dy - origin.y) } : layer;
    });
  // A value written in can break a rule its token did not, and a file holding it would not open again.
  readDocument(JSON.stringify({ version: 1, pages: [{ ...clip.pages[0], id: page }], elements: layers.map((l) => (l.parent === parent ? { ...l, parent: null } : l)) }));
  return { layers, ids: roots.map((l) => idMap[l.id]) };
}
