import { pixels, type Document, type Layer } from "../document";
import { byId, inFlow, type Box } from "./doc";
import { union, type Rect } from "./guides";
import { boardAngle, localDelta, parentTransform } from "./transform";

/** Stands for the box round several selected layers where a resize names one layer. Never a layer's id. */
export const SHARED = " selection";

/** One of the layers resized together: its centre on the page, and its own size before any rotation. */
export type Part = { x: number; y: number; width: number; height: number };
/** Several layers as they were when a resize of the box round them began. */
export type Shared = { box: Box; parts: Map<string, Part> };

const hundredths = (n: number) => Math.round(n * 100) / 100;

/** The shared box of `looks`, each a layer's bounds on the page and its own size. */
export function shareBox(looks: Map<string, { rect: Rect; width: number; height: number }>): Shared | undefined {
  const all = union([...looks.values()].map((l) => l.rect));
  if (!all) return;
  const x = hundredths(all.left),
    y = hundredths(all.top);
  return {
    box: { x, y, width: hundredths(all.right) - x, height: hundredths(all.bottom) - y },
    parts: new Map([...looks].map(([key, { rect: r, width, height }]) => [key, { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2, width, height }])),
  };
}

/**
 * Where a layer lands when the box round it goes to `to`: its centre and its sides scale with the
 * box. A turned layer keeps its angle, since a slant is not something a layer can hold, so each side
 * takes the scale along its own direction. An auto layout child only changes size; its parent places it.
 */
export function scaledBox(doc: Document, key: string, shared: Shared, to: Box): Box | undefined {
  const layer = byId(doc).get(key),
    part = shared.parts.get(key),
    from = shared.box;
  if (!layer || !part) return;
  const sx = from.width > 0 ? to.width / from.width : 1,
    sy = from.height > 0 ? to.height / from.height : 1;
  const turn = (boardAngle(doc, key) * Math.PI) / 180,
    cos = Math.cos(turn),
    sin = Math.sin(turn);
  const width = part.width * Math.hypot(sx * cos, sy * sin),
    height = part.height * Math.hypot(sx * sin, sy * cos);
  if (inFlow(doc, layer)) return { x: layer.x, y: layer.y, width, height };
  const moved = localDelta(parentTransform(doc, key), to.x + (part.x - from.x) * sx - part.x, to.y + (part.y - from.y) * sy - part.y);
  return { x: layer.x + moved.x + (part.width - width) / 2, y: layer.y + moved.y + (part.height - height) / 2, width, height };
}

/**
 * The document with every shared layer scaled into `to`. Layers land on whole pixels by their edges,
 * so two that touched still do. A side the resize left alone keeps its style, so text stays as tall
 * as its lines when the box only widens. `exact` keeps fractions, for layers whose ratio must hold.
 */
export function withShared(doc: Document, shared: Shared, to: Box, exact: boolean): Document {
  const fit = (layer: Layer): Layer => {
    const box = scaledBox(doc, layer.id, shared, to),
      part = shared.parts.get(layer.id);
    if (!box || !part) return layer;
    const ratio = layer.lockedRatio;
    const still = (a: number, b: number) => Math.abs(a - b) < 0.01;
    const place = (axis: "width" | "height", at: number, was: number) => {
      const size = box[axis];
      if (still(size, part[axis])) return { at: still(at, was) || inFlow(doc, layer) ? was : Math.round(at), size: layer.style[axis] };
      const start = exact && ratio ? hundredths(at) : Math.round(at);
      const length = exact && ratio ? Number(size.toPrecision(10)) : Math.max(1, Math.round(at + size) - start);
      return { at: inFlow(doc, layer) ? was : start, size: length + "px" };
    };
    const x = place("width", box.x, layer.x),
      y = place("height", box.y, layer.y);
    if (x.at === layer.x && y.at === layer.y && x.size === layer.style.width && y.size === layer.style.height) return layer;
    return { ...layer, x: x.at, y: y.at, style: { ...layer.style, width: x.size, height: y.size },
      ...(ratio && !exact && { lockedRatio: (pixels(x.size) || box.width) / (pixels(y.size) || box.height) }) };
  };
  const elements = doc.elements.map((l) => (shared.parts.has(l.id) ? fit(l) : l));
  return elements.some((l, i) => l !== doc.elements[i]) ? { ...doc, elements } : doc;
}

/** One layer to spread: its bounds on the page. */
type Item = { key: string; rect: Rect };

/**
 * How far each layer moves for the gaps between them to match, along one axis. The outermost edges
 * stay, and layers too wide for the space overlap by the same amount instead.
 */
export function spread(items: Item[], axis: "x" | "y"): Map<string, number> {
  const ends = ({ rect: r }: Item) => (axis === "x" ? [r.left, r.right] : [r.top, r.bottom]);
  const middle = (i: Item) => ends(i)[0] + ends(i)[1];
  const sorted = [...items].sort((a, b) => middle(a) - middle(b));
  const start = Math.min(...sorted.map((i) => ends(i)[0])),
    end = Math.max(...sorted.map((i) => ends(i)[1]));
  const filled = sorted.reduce((sum, i) => sum + ends(i)[1] - ends(i)[0], 0);
  const gap = (end - start - filled) / (sorted.length - 1);
  const moves = new Map<string, number>();
  let at = start;
  for (const item of sorted) {
    const [lo, hi] = ends(item);
    moves.set(item.key, at - lo);
    at += hi - lo + gap;
  }
  return moves;
}
