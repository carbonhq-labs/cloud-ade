import { newLayer, pixels, uid, usesFlow, type Document, type Layer, type LayerKind } from "../document";
import { isShapeTool, newShape, type ShapeTool } from "../shapeTools";
import { resizePath } from "../vectorPath.js";

export type Point = { x: number; y: number };
export type Box = Point & { width: number; height: number };
export type Row = { key: string; depth: number };

/** Layers on a page, keyed by parent, in paint order. */
export function childrenOf(doc: Document, page: string) {
  const map = new Map<string | null, Layer[]>();
  for (const layer of doc.elements) {
    if (layer.page !== page) continue;
    const list = map.get(layer.parent);
    if (list) list.push(layer);
    else map.set(layer.parent, [layer]);
  }
  return map;
}

/** The layers panel's rows: depth-first, in paint order, as the real editor lists them. */
export function rowsOf(doc: Document, page: string): Row[] {
  const children = childrenOf(doc, page);
  const rows: Row[] = [];
  const visit = (parent: string | null, depth: number) => {
    for (const layer of children.get(parent) ?? []) {
      rows.push({ key: layer.id, depth });
      visit(layer.id, depth + 1);
    }
  };
  visit(null, 0);
  return rows;
}

/** Where a row sits: its parent, and its place among that parent's children, from 1. */
export function placeOfRow(rows: readonly Row[], key: string) {
  const at = rows.findIndex((r) => r.key === key),
    { depth } = rows[at];
  let from = at;
  while (from > 0 && rows[from - 1].depth >= depth) from--;
  let end = at + 1;
  while (end < rows.length && rows[end].depth >= depth) end++;
  const beside = rows.slice(from, end).filter((r) => r.depth === depth);
  return { parent: from ? rows[from - 1].key : undefined, level: depth + 1, position: beside.findIndex((r) => r.key === key) + 1, total: beside.length };
}

/**
 * A drag's rows with the `moving` block taken out to the nearest layer that may hold it. Out from
 * between the rows of one that may not, it goes above or below them all: the way `up` says it is
 * going, or the nearer side where only a pointer says.
 */
export function underFrames(rows: Row[], moving: readonly string[], holds: (key: string) => boolean, up?: boolean): Row[] {
  const at = rows.findIndex((r) => r.key === moving[0]);
  let depth = rows[at].depth,
    out = at;
  for (let i = at - 1; i >= 0 && depth > 0; i--) {
    if (rows[i].depth >= depth) continue;
    if (holds(rows[i].key)) break;
    depth = rows[i].depth;
    out = i;
  }
  const by = rows[at].depth - depth;
  if (!by) return rows;
  const after = at + moving.length;
  let end = after;
  while (end < rows.length && rows[end].depth > depth) end++;
  const block = rows.slice(at, after).map((r) => ({ ...r, depth: r.depth - by }));
  const above = at - out - 1,
    below = end - after;
  return below && (up ?? above < below)
    ? [...rows.slice(0, out), ...block, ...rows.slice(out, at), ...rows.slice(after)]
    : [...rows.slice(0, at), ...rows.slice(after, end), ...block, ...rows.slice(end)];
}

/** A row as the layers panel draws it: whether it has children to fold, and whether they show. `around` is a frame a search keeps for what it holds. */
export type ShownRow = Row & { parent: boolean; open: boolean; around?: boolean };

/** The rows a search leaves: every layer whose name holds `query`, and the frames round each. Nothing folds in a search. */
export function foundRows(doc: Document, rows: readonly Row[], query: string): ShownRow[] {
  const layers = byId(doc),
    wanted = query.trim().toLowerCase();
  const out: ShownRow[] = [];
  // Read upwards, so a match is met before the frames round it: the next row above that is less deep, each time.
  let inside = 0;
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    const found = !!layers.get(r.key)?.name.toLowerCase().includes(wanted);
    if (!found && r.depth >= inside) continue;
    inside = r.depth;
    out.push({ ...r, parent: false, open: false, ...(!found && { around: true }) });
  }
  return out.reverse();
}

/**
 * The rows left showing once closed layers hide what is under them. `moving` is the block a drag
 * holds, which shows wherever it is carried, even inside a closed frame: its row must keep an
 * element, or the drag loses it.
 */
export function shownRows(rows: readonly Row[], open: ReadonlySet<string>, moving: readonly string[] = []): ShownRow[] {
  const out: ShownRow[] = [];
  const carried = new Set(moving);
  // Rows deeper than `hideBelow` sit inside a closed layer. The moving block hides by its own
  // folds alone, so the depth outside it waits in `outside` until the block ends.
  let hideBelow = Infinity,
    outside = Infinity,
    inBlock = false;
  rows.forEach((r, i) => {
    if (carried.has(r.key) !== inBlock) {
      inBlock = !inBlock;
      [hideBelow, outside] = inBlock ? [Infinity, hideBelow] : [outside, Infinity];
    }
    if (r.depth > hideBelow) return;
    hideBelow = Infinity;
    const parent = (rows[i + 1]?.depth ?? -1) > r.depth;
    const shown = parent && open.has(r.key);
    out.push({ ...r, parent, open: shown });
    if (parent && !shown) hideBelow = r.depth;
  });
  return out;
}

const indexes = new WeakMap<Layer[], Map<string, Layer>>();

/**
 * The document's layers by id, built once per document. Every layer asks for its parent and
 * every store change asks for a layer's kind, so a fresh map each time cost n² on a big page.
 */
export function byId(doc: Document): ReadonlyMap<string, Layer> {
  let index = indexes.get(doc.elements);
  if (!index) indexes.set(doc.elements, (index = new Map(doc.elements.map((l) => [l.id, l]))));
  return index;
}

export function ancestorsOf(doc: Document, id: string): string[] {
  const layers = byId(doc);
  const out: string[] = [];
  for (let parent = layers.get(id)?.parent; parent; parent = layers.get(parent)?.parent) out.push(parent);
  return out;
}

/** Whether a layer is locked, itself or with a frame round it. */
export function isLocked(doc: Document, id: string) {
  const layers = byId(doc);
  for (let l = layers.get(id); l; l = layers.get(l.parent ?? "")) if (l.locked) return true;
  return false;
}

/** Drops keys whose ancestor is also listed, so a frame and its child never move twice. */
export function topmost(doc: Document, keys: string[]) {
  const set = new Set(keys);
  return keys.filter((k) => !ancestorsOf(doc, k).some((a) => set.has(a)));
}

export function inFlow(doc: Document, layer: Layer) {
  return !!layer.parent && usesFlow(byId(doc).get(layer.parent));
}

const px = (value: string | undefined) => (value?.trim().endsWith("px") ? pixels(value) : null);

/** A layer's box. Sizes the document leaves to CSS (`fit-content`) come from what the board measured. */
export function boxOf(layer: Layer, measured?: { width: number; height: number }): Box {
  return {
    x: layer.x,
    y: layer.y,
    width: px(layer.style.width) ?? measured?.width ?? 0,
    height: px(layer.style.height) ?? measured?.height ?? 0,
  };
}

export function sized(layer: Layer, axis: "width" | "height") {
  return px(layer.style[axis]) !== null;
}

export function update(doc: Document, id: string, patch: (layer: Layer) => Layer): Document {
  return { ...doc, elements: doc.elements.map((l) => (l.id === id ? patch(l) : l)) };
}

export function withPositions(doc: Document, positions: Record<string, Point>): Document {
  return {
    ...doc,
    elements: doc.elements.map((l) => {
      const p = positions[l.id];
      return p && (p.x !== l.x || p.y !== l.y) ? { ...l, x: Math.round(p.x), y: Math.round(p.y) } : l;
    }),
  };
}

export function withBoxes(doc: Document, boxes: Record<string, Box>, rebaseRatio = false): Document {
  return {
    ...doc,
    elements: doc.elements.map((l) => {
      const b = boxes[l.id];
      if (!b) return l;
      const precise = l.lockedRatio && !rebaseRatio;
      const w = precise ? Number(b.width.toPrecision(10)) : Math.max(1, Math.round(b.width));
      const h = precise ? Number(b.height.toPrecision(10)) : Math.max(1, Math.round(b.height));
      const width = w + "px", height = h + "px";
      if (b.x === l.x && b.y === l.y && width === l.style.width && height === l.style.height) return l;
      return { ...l, x: Math.round(b.x), y: Math.round(b.y), style: { ...l.style, width, height },
        ...(l.lockedRatio && rebaseRatio ? { lockedRatio: w / h } : {}) };
    }),
  };
}

/** The one layer selected, or none when there are several or none. */
export function soleLayer(doc: Document, selected: string[]): Layer | undefined {
  return selected.length === 1 ? byId(doc).get(selected[0]) : undefined;
}

/**
 * Resizes the path of every vector whose box an edit changed, so the drawing scales with the
 * box. The loader refuses a vector whose path disagrees with its layer's size, so a resize that
 * left the path alone saved a file that would not open again. Layers `base` already held are skipped.
 */
export function fitPaths(next: Document, base: Document): Document {
  let changed = false;
  // By position, not a set of the old layers: building one cost a walk of the page per edit.
  // A layer that moved position is only re-measured, which leaves it alone when it fits.
  const elements = next.elements.map((l, i) => {
    if (!l.path || l === base.elements[i]) return l;
    const width = pixels(l.style.width),
      height = pixels(l.style.height);
    if (!(width > 0) || !(height > 0) || (width === l.path.width && height === l.path.height)) return l;
    changed = true;
    return { ...l, path: resizePath(l.path, width, height) };
  });
  return changed ? { ...next, elements } : next;
}

export function subtree(doc: Document, ids: string[]) {
  const out = new Set(ids);
  for (let grew = true; grew; ) {
    grew = false;
    for (const l of doc.elements)
      if (l.parent && out.has(l.parent) && !out.has(l.id)) {
        out.add(l.id);
        grew = true;
      }
  }
  return out;
}

export function remove(doc: Document, ids: string[]): Document {
  const gone = subtree(doc, ids);
  return { ...doc, elements: doc.elements.filter((l) => !gone.has(l.id)) };
}

/** Copies each layer with its children, offset by 16px, placed right after the original. */
export function duplicate(doc: Document, ids: string[]): { doc: Document; copies: string[] } {
  const copies: string[] = [];
  let elements = doc.elements;
  for (const id of topmost(doc, ids)) {
    const family = subtree({ ...doc, elements }, [id]);
    const fresh = new Map([...family].map((k) => [k, uid()]));
    const cloned = elements
      .filter((l) => family.has(l.id))
      .map((l) => ({
        ...structuredClone(l),
        id: fresh.get(l.id)!,
        parent: l.id === id ? l.parent : fresh.get(l.parent!)!,
        ...(l.id === id && { x: l.x + 16, y: l.y + 16, name: l.name + " copy" }),
      }));
    const last = elements.reduce((at, l, i) => (family.has(l.id) ? i : at), -1);
    elements = [...elements.slice(0, last + 1), ...cloned, ...elements.slice(last + 1)];
    copies.push(fresh.get(id)!);
  }
  return { doc: { ...doc, elements }, copies };
}

export type Order = "front" | "forward" | "backward" | "back";

/**
 * Restacks layers among their siblings, each with its children; later siblings paint in front. A step
 * passes one unchosen sibling, so layers chosen together keep their own order. Answers `doc` itself
 * when nothing moves, so a layer already in front makes no undo step.
 */
export function reorder(doc: Document, ids: string[], to: Order): Document {
  const chosen = new Set(topmost(doc, ids));
  let elements = doc.elements;
  const layers = byId(doc);
  // One of the chosen layers for each parent they sit in.
  const groups = new Map<string, Layer>();
  for (const id of chosen) {
    const l = layers.get(id);
    if (l) groups.set(l.parent ?? "page:" + l.page, l);
  }
  for (const { page, parent } of groups.values()) {
    const siblings = elements.filter((l) => l.page === page && l.parent === parent);
    const next = restacked(siblings, (l) => chosen.has(l.id), to);
    if (next.every((l, i) => l === siblings[i])) continue;
    // Each sibling moves with everything inside it, so a parent still comes before its children.
    const blocks = new Map<string, Layer[]>(siblings.map((l) => [l.id, []]));
    const owners = new Map<string, string | undefined>(siblings.map((l) => [l.id, l.id]));
    const owner = (id: string): string | undefined => {
      if (!owners.has(id)) {
        const above = layers.get(id)?.parent;
        owners.set(id, above ? owner(above) : undefined);
      }
      return owners.get(id);
    };
    for (const l of elements) blocks.get(owner(l.id) ?? "")?.push(l);
    const at = elements.findIndex((l) => owner(l.id));
    const rest = elements.filter((l) => !owner(l.id));
    elements = [...rest.slice(0, at), ...next.flatMap((l) => blocks.get(l.id)!), ...rest.slice(at)];
  }
  return elements === doc.elements ? doc : { ...doc, elements };
}

function restacked(siblings: Layer[], chosen: (l: Layer) => boolean, to: Order) {
  const out = [...siblings];
  if (to === "front" || to === "back") {
    const moving = out.filter(chosen), rest = out.filter((l) => !chosen(l));
    return to === "front" ? [...rest, ...moving] : [...moving, ...rest];
  }
  const step = to === "forward" ? 1 : -1;
  for (let i = to === "forward" ? out.length - 2 : 1; out[i]; i -= step)
    if (chosen(out[i]) && !chosen(out[i + step])) [out[i], out[i + step]] = [out[i + step], out[i]];
  return out;
}

/** Moves a layer under `parent` at `index` among its siblings. `placed` is the layer as it reads there, which only the board can say. */
export function reparent(doc: Document, id: string, parent: string | null, index: number, placed = byId(doc).get(id)!): Document {
  const family = subtree(doc, [id]);
  // By id, not by place: an agent can store a layer ahead of the frame that holds it.
  const moving = doc.elements.filter((l) => family.has(l.id)).map((l) => (l.id === id ? { ...placed, parent } : l));
  const rest = doc.elements.filter((l) => !family.has(l.id));
  const siblings = rest.filter((l) => l.page === placed.page && l.parent === parent);
  // Paint order only counts among siblings, so landing beside them is enough.
  const last = siblings.at(-1);
  const at = index < siblings.length ? rest.indexOf(siblings[index]) : last ? rest.indexOf(last) + 1 : rest.length;
  return { ...doc, elements: [...rest.slice(0, at), ...moving, ...rest.slice(at)] };
}

/**
 * The topmost frame on the page holding a point, which a new layer made there goes into. A locked
 * or hidden one takes none. `turnedBack` undoes a frame's turn on the point.
 */
function hostAt(doc: Document, page: string, point: Point, turnedBack?: (frame: Layer, at: Point) => Point) {
  const frames = doc.elements.filter((l) => l.page === page && l.kind === "Frame" && !l.parent && !l.locked && l.style.visibility !== "hidden");
  return [...frames].reverse().find((f) => {
    const b = boxOf(f), at = turnedBack ? turnedBack(f, point) : point;
    return at.x >= b.x && at.y >= b.y && at.x <= b.x + b.width && at.y <= b.y + b.height;
  });
}

/**
 * A layer made by a drawing tool pressed at `at`: the default size on a click, or `size` when
 * dragged, which may point any way. Shapes are vectors, named after the tool. In a frame it counts
 * from the frame's own corner, as if the frame had no border and no turn.
 */
export function drawnLayer(doc: Document, page: string, tool: "Frame" | "Rectangle" | "Text" | ShapeTool, at: Point, size?: Point, turnedBack?: (frame: Layer, at: Point) => Point): Layer {
  if (!isShapeTool(tool)) {
    const layer = place(doc, page, tool, at, size, turnedBack);
    if (size) {
      layer.style.width = Math.max(1, Math.abs(size.x)) + "px";
      layer.style.height = Math.max(1, Math.abs(size.y)) + "px";
    }
    return layer;
  }
  const host = hostAt(doc, page, at, turnedBack);
  const layer = newShape(tool, page, host?.id ?? null, { x: at.x - (host?.x ?? 0), y: at.y - (host?.y ?? 0) }, size);
  layer.name = `${tool} ${doc.elements.filter((l) => l.name.startsWith(tool + " ")).length + 1}`;
  return layer;
}

/** A new layer at a page point, inside the topmost frame under it; `size` is a drag, which may point up or left. */
export function place(doc: Document, page: string, kind: LayerKind, at: Point, size?: Point, turnedBack?: (frame: Layer, at: Point) => Point): Layer {
  const host = hostAt(doc, page, at, turnedBack);
  // A drag up or left starts the layer where it ended.
  if (size) at = { x: at.x + Math.min(0, size.x), y: at.y + Math.min(0, size.y) };
  const layer = newLayer(kind, page, host?.id ?? null, Math.round(at.x - (host?.x ?? 0)), Math.round(at.y - (host?.y ?? 0)));
  const count = doc.elements.filter((l) => l.kind === kind).length + 1;
  layer.name = `${kind} ${count}`;
  return layer;
}
