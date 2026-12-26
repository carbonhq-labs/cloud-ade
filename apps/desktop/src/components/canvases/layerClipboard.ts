import { degrees, duplicateLayer, pixels, readDocument, resolve, uid, type Document, type Effect, type Layer, type Token } from "./document";
import { rotatedBounds } from "./layerSelection";
import type { Rect } from "./sdk/guides";
import { localDelta, turnedIn, turnedOut, type Turn } from "./sdk/transform";

/** Layers on the clipboard, as a custom type so a text field never receives them. */
export const LAYERS_TYPE = "application/x-carbon-canvas-layers";
const PAGE = "clipboard";
// The canvas document's own limit; a clipboard can hold no more than a file could.
const MAX_BYTES = 256 * 1024 * 1024;
const LAYER_KEYS = ["id", "page", "parent", "kind", "group", "lockedRatio", "locked", "name", "text", "runs", "x", "y", "style",
  "shape", "video", "poster", "code", "css", "path", "effects"] as const;
const EFFECT_KEYS = ["id", "kind", "enabled", "fields", "stops"] as const;
const PATH_KEYS = ["d", "width", "height", "fillRule", "network"] as const;
// Past these the board overflows the stack or a check walks for minutes. No drawn canvas comes near them.
export const MAX_DEPTH = 100;
export const MAX_LAYERS = 20_000;

/**
 * Where a top-level layer came from, and the size it showed there, which a size in % says nothing
 * about. `turned` says a rotated or flipped frame held it, or one with a border part of a pixel
 * wide, so its place is not on whole pixels.
 */
type Source = { parent: string | null; width: number; height: number; turned?: true };
/** Layers copied off one canvas: a one-page document whose top-level layers sit where they were on their page. */
export type Clip = Document & { carbon: "layers"; from: Record<string, Source> };

/** Refuses more layers, or deeper ones, than a canvas can draw. One walk down from the top, so a hostile clip costs no more. */
function checkShape(elements: Pick<Layer, "id" | "parent">[]) {
  if (elements.length > MAX_LAYERS) throw Error(`More than ${MAX_LAYERS.toLocaleString("en")} layers are too many to copy and paste at once.`);
  const children = new Map<string | null, string[]>();
  for (const { id, parent } of elements) {
    const siblings = children.get(parent);
    if (siblings) siblings.push(id);
    else children.set(parent, [id]);
  }
  let level = children.get(null) ?? [];
  for (let depth = 1; level.length; depth++) {
    if (depth > MAX_DEPTH) throw Error(`Layers nested more than ${MAX_DEPTH} deep can't be copied and pasted.`);
    level = level.flatMap((id) => children.get(id) ?? []);
  }
}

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
 * text. `at` says where each top-level layer sits on its page, before its own rotation, how big it
 * shows, how the frames round it turn it, and whether their borders put it off whole pixels
 * (`fine`); the document's own position is relative to a parent, and an auto layout child's is not
 * drawn at all.
 */
export function copyLayers(doc: Document, ids: string[], at: (id: string) => { x: number; y: number; width: number; height: number; turn?: Turn; fine?: boolean }): string {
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
  const from: Clip["from"] = {};
  const used = new Set<string>();
  const note = (v: string) => {
    if (v.startsWith("@")) used.add(v.slice(1));
    return v;
  };
  const elements = doc.elements
    .filter((l) => family.has(l.id))
    .map((l) => {
      mapValues(l, note);
      if (!roots.has(l.id)) return { ...l, page: PAGE };
      const { x, y, width, height, turn, fine } = at(l.id);
      from[l.id] = { parent: l.parent, width, height, ...((turn || fine) && { turned: true }) };
      return { ...(turn ? turnedOut(l, turn) : l), page: PAGE, parent: null, x, y };
    });
  checkShape(elements);
  const clip: Clip = {
    carbon: "layers",
    version: 1,
    pages: [{ id: PAGE, name: "Clipboard", background: "transparent" }],
    tokens: doc.tokens.filter((t) => used.has(t.id)),
    elements,
    from,
  };
  return JSON.stringify(clip);
}

/**
 * Reads clipboard text back into layers. Anything can write this type, so it passes the same
 * checks a canvas file does, and keys the editor does not know are dropped.
 */
export function readLayers(raw: string): Clip {
  if (typeof raw !== "string" || raw.length > MAX_BYTES) throw Error("The clipboard holds too much to paste.");
  const unreadable = () => Error("The clipboard holds layers this canvas cannot read.");
  let doc: Clip;
  let shape: Pick<Layer, "id" | "parent">[];
  try {
    shape = JSON.parse(raw).elements.map((l: Layer) => ({ id: l.id, parent: l.parent }));
  } catch {
    throw unreadable();
  }
  // Before the canvas checks, whose walk up from every layer is what a deep clip makes slow.
  checkShape(shape);
  try {
    doc = readDocument(raw) as Clip;
  } catch {
    throw unreadable();
  }
  if (doc.carbon !== "layers" || doc.pages.length !== 1 || !doc.elements.some((l) => l.parent === null)) throw unreadable();
  const from: Clip["from"] = Object.create(null);
  const size = (n: unknown): n is number => typeof n === "number" && n > 0 && n < 1e6;
  for (const l of doc.elements) {
    const source = l.parent === null && doc.from && Object.hasOwn(doc.from, l.id) ? doc.from[l.id] : null;
    if (source && size(source.width) && size(source.height))
      from[l.id] = { parent: typeof source.parent === "string" ? source.parent : null, width: source.width, height: source.height, ...(source.turned === true && { turned: true }) };
  }
  return {
    carbon: "layers",
    version: 1,
    pages: [{ id: doc.pages[0].id, name: "Clipboard", background: "transparent" }],
    tokens: doc.tokens.map((t) => pick(t, ["id", "kind", "name", "value"])),
    elements: doc.elements.map((l) => {
      const layer = pick(l, LAYER_KEYS);
      // A pasted layer is there to be placed; what it holds keeps its locks.
      if (l.parent === null) delete layer.locked;
      layer.effects = l.effects.map((e) => ({ ...pick(e, EFFECT_KEYS), ...(e.stops && { stops: e.stops.map((s) => pick(s, ["id", "color", "at"])) }) }));
      if (l.runs) layer.runs = l.runs.map((run) => pick(run, ["start", "end", "style"]));
      if (l.path) layer.path = pick(l.path, PATH_KEYS);
      return layer;
    }),
    from,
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

const sizeOf = (l: Layer, shown?: Pick<Source, "width" | "height">) => ({
  w: pixels(l.style.width) || shown?.width || 0,
  h: pixels(l.style.height) || shown?.height || 0,
});

/** The box a layer covers, its own rotation included. */
const boxOf = (l: Layer, shown?: Source): Rect => {
  const { x, y, w, h } = rotatedBounds({ x: l.x, y: l.y, ...sizeOf(l, shown) }, degrees(l.style.rotate));
  return { left: x, top: y, right: x + w, bottom: y + h };
};

/**
 * Where a paste goes. `origin` is where `parent`'s own coordinates start on the page, and `turn`
 * how it and the frames round it turn what they hold; `fine` says their borders put `origin` off
 * whole pixels, and `flow` that `parent` is an auto layout. `area` is the view, or the parent's box
 * inside its border, from `origin` as if nothing turned it.
 */
export type PasteTarget = { page: string; parent: string | null; flow?: boolean; area?: Rect; origin: { x: number; y: number }; turn?: Turn; fine?: boolean };

const hundredths = (n: number) => Math.round(n * 100) / 100;

/** A layer on the page, in the coordinates of a frame whose children start at `origin` turned by `turn`, and drawn the same there. */
export function placeIn({ origin, turn }: Pick<PasteTarget, "origin" | "turn">, l: Layer, shown?: Pick<Source, "width" | "height">): Layer {
  if (!turn) return { ...l, x: l.x - origin.x, y: l.y - origin.y };
  const { w, h } = sizeOf(l, shown);
  const centre = localDelta(turn, l.x + w / 2 - origin.x, l.y + h / 2 - origin.y);
  return { ...turnedIn(l, turn), x: centre.x - w / 2, y: centre.y - h / 2 };
}

/**
 * A size its parent gave the layer, `100%` or a stretched `auto`, written as the pixels it showed.
 * With no such parent it would draw at nothing.
 */
export function ownSize(l: Layer, shown: Pick<Source, "width" | "height" | "turned">, tokens: Token[]): Layer {
  const style = { ...l.style };
  for (const axis of ["width", "height"] as const) {
    const value = resolve(style[axis], tokens) || "auto";
    if (value === "auto" || value.includes("%")) style[axis] = Math.max(1, shown.turned ? hundredths(shown[axis]) : Math.round(shown[axis])) + "px";
  }
  return { ...l, style };
}

/**
 * A clip's layers made ready for a canvas, with new ids from `duplicateLayer`. They keep their
 * place on the page while any of them would show in `area` (the view, or the parent's box);
 * otherwise they land centred in it. `ids` are the top-level ones, in the clip's order.
 */
export function pasteLayers(clip: Clip, target: Token[], into: PasteTarget): { layers: Layer[]; ids: string[] } {
  const { page, parent, flow, origin, turn, fine } = into;
  const area = into.area && { left: into.area.left - origin.x, top: into.area.top - origin.y, right: into.area.right - origin.x, bottom: into.area.bottom - origin.y };
  const roots = clip.elements.filter((l) => l.parent === null).map((l) => {
    const shown = clip.from[l.id];
    return placeIn(into, shown && !flow && shown.parent !== parent ? ownSize(l, shown, clip.tokens) : l, shown);
  });
  const ready = new Map(roots.map((l) => [l.id, l]));
  // Folded rather than spread: Math.min(...) overflows on a big page.
  const bounds = roots.map((l) => boxOf(l, clip.from[l.id])).reduce((a, b) => ({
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
  const held = clip.elements.map((l) => (l.parent === null ? { ...ready.get(l.id)!, parent: all.id } : l));
  const { elements, copies: [{ id: allCopy, idMap }] } = duplicateLayer({ ...clip, elements: [all, ...held] }, { id: all.id });
  const fresh = new Set(Object.values(idMap));
  // A turned layer moves by up to half a pixel each way on whole ones, and out of line with its neighbours.
  const exact = new Set(roots.filter((l) => turn || fine || clip.from[l.id]?.turned).map((l) => idMap[l.id]));
  const tokens = tokenMap(target, clip.tokens);
  const layers = elements
    .filter((l) => fresh.has(l.id) && l.id !== allCopy)
    .map((l) => {
      const layer = mapValues({ ...l, page }, (v) => tokens.get(v) ?? v);
      const round = exact.has(l.id) ? hundredths : Math.round;
      return l.parent === allCopy ? { ...layer, parent, x: round(l.x + dx), y: round(l.y + dy) } : layer;
    });
  // A value written in can break a rule its token did not, and a file holding it would not open again.
  readDocument(JSON.stringify({ version: 1, pages: [{ ...clip.pages[0], id: page }], elements: layers.map((l) => (l.parent === parent ? { ...l, parent: null } : l)) }));
  return { layers, ids: roots.map((l) => idMap[l.id]) };
}
