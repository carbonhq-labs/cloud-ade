import { degrees, newLayer, pixels, resolve, usesFlow, type Document, type Layer, type Token } from "./document";
import { pageLayers, union, type Bounds, type PageLayers } from "./pageLayers";
import { blendsOut, flowOf, joinSides, sizingOf } from "./layoutModel";
import { measureExport } from "./measureExport";

export function selectionRoots(layers: Layer[], tree: PageLayers) {
  const ids = new Set(layers.map(layer => layer.id));
  return layers.filter(layer => {
    for (let parent = layer.parent; parent; parent = tree.byId.get(parent)?.parent ?? null) {
      if (ids.has(parent)) return false;
    }
    return true;
  });
}

export function rotatedBounds(box: Bounds, angle: number): Bounds {
  const rad = angle * Math.PI / 180;
  const w = box.w * Math.abs(Math.cos(rad)) + box.h * Math.abs(Math.sin(rad));
  const h = box.w * Math.abs(Math.sin(rad)) + box.h * Math.abs(Math.cos(rad));
  return { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h };
}

/** Layers keep the sizing they have, except for what `sizes` writes over it. */
export function wrapLayers(doc: Document, layers: Layer[], boxes: Map<string, Bounds>, kind: "Group" | "Frame", sizes = new Map<string, Layer["style"]>()) {
  const siblings = new Map<string | null, Layer[]>();
  const ids = new Set(layers.map(l => l.id));
  for (const layer of doc.elements) {
    if (!ids.has(layer.id)) continue;
    const set = siblings.get(layer.parent);
    if (set) set.push(layer);
    else siblings.set(layer.parent, [layer]);
  }
  const before = new Map<string, Layer>();
  const children = new Map<string, Layer>();
  for (const [parent, set] of siblings) {
    let bounds: Bounds | undefined;
    for (const l of set) bounds = union(bounds, rotatedBounds(boxes.get(l.id)!, degrees(resolve(l.style.rotate, doc.tokens))));
    if (!bounds) continue;
    const wrapper = newLayer("Frame", set[0].page, parent, bounds.x, bounds.y);
    wrapper.name = kind;
    wrapper.effects = [];
    // Imported text can inherit typography through several containers.
    for (const key of ["fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "textAlign"]) delete wrapper.style[key];
    wrapper.style.width = Math.max(1, bounds.w) + "px";
    wrapper.style.height = Math.max(1, bounds.h) + "px";
    if (kind === "Group") wrapper.group = true;
    // A clip would cut off shadows and overflowing content.
    wrapper.style.overflow = "visible";
    if (set.some(l => blendsOut(l, doc.tokens))) wrapper.style.rotate = "none";
    before.set(set[0].id, wrapper);
    for (const l of set) {
      const b = boxes.get(l.id)!;
      children.set(l.id, { ...l, parent: wrapper.id, x: b.x - bounds.x, y: b.y - bounds.y, style: { ...l.style, ...sizes.get(l.id) } });
    }
  }
  const elements = doc.elements.flatMap(l => {
    const wrapper = before.get(l.id);
    const child = children.get(l.id) ?? l;
    return wrapper ? [wrapper, child] : [child];
  });
  return { doc: { ...doc, elements }, ids: [...before.values()].map(l => l.id) };
}

type Size = "width" | "height" | "padding";
type OnHug = (layer: Layer) => void;
/** What a wrap changed about a selected layer; `inside` is something it holds. */
type Change = { [K in Size | "inside"]?: boolean };

/** Whether an auto layout stretches the layer to a width of its own choosing, which a wrapper would not. */
function stretched(layer: Layer, parent: Layer | undefined, tokens: Token[]) {
  const flow = parent && usesFlow(parent) ? flowOf(parent.style) : "free";
  if (layer.kind === "React" || flow === "free" || flow === "horizontal" || (resolve(layer.style.width, tokens) || "auto") !== "auto") return false;
  return ["", "normal", "stretch"].includes(resolve(parent!.style[flow === "grid" ? "justifyItems" : "alignItems"], tokens) ?? "");
}

/**
 * Wraps layers of one page in a new group or frame, or throws where that would move or resize a layer.
 * A layer keeps the sizing it was given where that draws the same inside the wrapper. Where it does
 * not, the size it shows is written down.
 */
export function wrapSelection(doc: Document, page: string, ids: string[], board: HTMLElement, kind: "Group" | "Frame", onHug?: OnHug) {
  const tree = pageLayers(doc.elements, page);
  const roots = selectionRoots(ids.map(id => tree.byId.get(id)!).filter(Boolean), tree);
  const { boxes, drawn, paddings } = measureSelection(doc, roots, tree, board, onHug);
  const sizes = new Map<string, Layer["style"]>();
  /** Writes one more way to keep a size down, or answers false once none is left. */
  const write = (id: string, key: Size) => {
    const style = sizes.get(id) ?? {};
    const box = boxes.get(id)!;
    const shown = key === "padding" ? joinSides(paddings.get(id)!.split(" "), []) : (key === "width" ? box.w : box.h) + "px";
    // A percentage of a parent that hugs means the layer hugs too, and pixels would give its own children a size to fill.
    const value = style[key] === undefined ? shown : key !== "padding" && style[key] !== "fit-content" ? "fit-content" : undefined;
    if (value) sizes.set(id, { ...style, [key]: value });
    return !!value;
  };
  /** Writes down each size the wrapper changed. One that hugs may only be following another, so it waits for that. */
  const settle = (id: string, change: Change) => {
    const hugs = (axis: "width" | "height") => sizingOf({ ...tree.byId.get(id)!, style: { [axis]: resolve(tree.byId.get(id)!.style[axis], doc.tokens) ?? "" } }, axis, undefined) === "hug";
    let wrote = !!change.padding && write(id, "padding");
    for (const axis of ["width", "height"] as const)
      if (change[axis] && !(wrote && hugs(axis))) wrote = write(id, axis) || wrote;
    if (!change.inside || change.padding || change.width || change.height) return wrote;
    return write(id, "height") || write(id, "width");
  };
  // Shorter words would let go of a width that only the layout held, so it is written even where it draws the same.
  for (const l of roots) if (drawn.has(l.id) && stretched(l, tree.byId.get(l.parent ?? ""), doc.tokens)) write(l.id, "width");
  const inFlow = roots.some(l => l.parent && usesFlow(tree.byId.get(l.parent)));
  for (;;) {
    const wrapped = wrapLayers(doc, roots, boxes, kind, sizes);
    let differs = changedLayers(wrapped.doc, roots, tree, drawn, paddings, board, onHug);
    if (!differs && inFlow && sizes.size) {
      // A grid that hugs is sized by a child's percentage, so without it the layers would move once taken back out.
      const out = doc.elements.map(l => sizes.has(l.id) ? { ...l, style: { ...l.style, ...sizes.get(l.id) } } : l);
      if (changedLayers({ ...doc, elements: out }, roots, tree, drawn, paddings, board, onHug)) differs = new Map();
    }
    if (!differs) return wrapped;
    let again = false;
    for (const [id, change] of differs) again = settle(id, change) || again;
    if (again) continue;
    throw Error(inFlow
      ? "Wrapping would move layers in this auto layout. Select adjacent layers or switch the parent to Free."
      : "Wrapping would move or resize these layers. Give them fixed sizes first.");
  }
}

/** Sizes a React layer that hugs, for a copy that runs no component. */
export function runningSizes(board: HTMLElement, onHug?: OnHug) {
  return (layer: Layer) => {
    if (layer.kind !== "React") return;
    const style: Partial<CSSStyleDeclaration> = {};
    for (const axis of ["width", "height"] as const) {
      if (sizingOf(layer, axis, undefined) !== "hug") continue;
      if (onHug) {
        onHug(layer);
        continue;
      }
      const el = board.querySelector<HTMLElement>('[data-layer="' + CSS.escape(layer.id) + '"]');
      if (!el) throw Error("Bring the React layer into view so its content can be measured.");
      style[axis] = axis === "width" ? el.offsetWidth + "px" : el.offsetHeight + "px";
    }
    return style;
  };
}

/**
 * Every layer of the page-level layers holding `layers`, laid out as the board draws them. A React
 * layer that hugs is sized off the board's running copy. A board with none passes `onHug`, which
 * throws where that size matters.
 */
function drawnBoxes(doc: Document, layers: Layer[], board: HTMLElement, onHug?: OnHug, inspect?: (nodes: Map<string, HTMLElement>) => void) {
  const boxes = new Map<string, Bounds>();
  if (!layers.length) return boxes;
  const measured = measureExport(doc, layers, board, "padding", inspect, runningSizes(board, onHug));
  const byId = new Map(doc.elements.map(l => [l.id, l]));
  for (const [id, b] of measured) {
    const l = byId.get(id)!;
    boxes.set(id, { x: l.parent ? b.x : l.x, y: l.parent ? b.y : l.y, w: b.width, h: b.height });
  }
  return boxes;
}

/** The selected layers' boxes, every box a wrap must leave alone, and paddings in percent as the pixels they show. */
function measureSelection(doc: Document, layers: Layer[], tree: PageLayers, board: HTMLElement, onHug?: OnHug) {
  const boxes = new Map<string, Bounds>();
  const roots = new Set<Layer>();
  const relative = layers.filter(l => resolve(l.style.padding, doc.tokens)?.includes("%"));
  for (let layer of layers) {
    const w = pixels(resolve(layer.style.width, doc.tokens));
    const h = pixels(resolve(layer.style.height, doc.tokens));
    const parent = layer.parent ? tree.byId.get(layer.parent) : undefined;
    if (Number.isFinite(w) && Number.isFinite(h) && !usesFlow(parent) && !usesFlow(layer) && !relative.includes(layer)) {
      boxes.set(layer.id, { x: layer.x, y: layer.y, w, h });
      continue;
    }
    while (layer.parent) layer = tree.byId.get(layer.parent)!;
    roots.add(layer);
  }
  const paddings = new Map(relative.map(l => [l.id, ""]));
  const drawn = drawnBoxes(doc, [...roots], board, onHug, readPaddings(paddings));
  for (const { id } of layers) if (drawn.has(id)) boxes.set(id, drawn.get(id)!);
  return { boxes, drawn, paddings };
}

/** Fills in the padding each listed layer shows, all four sides in pixels. */
function readPaddings(paddings: Map<string, string>) {
  if (!paddings.size) return;
  return (nodes: Map<string, HTMLElement>) => {
    for (const id of paddings.keys()) {
      const css = getComputedStyle(nodes.get(id)!);
      paddings.set(id, [css.paddingTop, css.paddingRight, css.paddingBottom, css.paddingLeft].join(" "));
    }
  };
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.05;

/** What `next` draws differently, by the selected layer to put right, or undefined where nothing changed. */
function changedLayers(next: Document, selected: Layer[], tree: PageLayers, drawn: Map<string, Bounds>, paddings: Map<string, string>, board: HTMLElement, onHug?: OnHug) {
  const tops = [...drawn.keys()].map(id => tree.byId.get(id)!).filter(l => !l.parent);
  const layers = new Map(next.elements.map(l => [l.id, l]));
  const padded = new Map(paddings);
  const after = drawnBoxes(next, tops.map(l => layers.get(l.id)!), board, onHug, readPaddings(padded));
  const chosen = new Set(selected.map(l => l.id));
  const changed = new Map<string, Change>();
  let any = false;
  for (const [id, a] of drawn) {
    const b = after.get(id)!;
    const wrapper = layers.get(id)!.parent;
    const parent = wrapper && !tree.byId.has(wrapper) ? after.get(wrapper)! : { x: 0, y: 0 };
    const width = !near(a.w, b.w), height = !near(a.h, b.h);
    if (!width && !height && near(a.x, b.x + parent.x) && near(a.y, b.y + parent.y)) continue;
    any = true;
    let owner: string | null = id;
    while (owner && !chosen.has(owner)) owner = tree.byId.get(owner)!.parent;
    if (owner) changed.set(owner, { ...changed.get(owner), ...(owner === id ? { width, height } : { inside: true }) });
  }
  for (const [id, change] of changed) {
    const sides = padded.get(id)?.split(" ").map(parseFloat);
    if (sides && !paddings.get(id)!.split(" ").every((side, i) => near(parseFloat(side), sides[i]))) change.padding = true;
  }
  return any ? changed : undefined;
}
