import { degrees, pixels, resolve, type Document, type Layer } from "../document";
import { flipVector, rotated, type Axis } from "../layoutModel";
import { byId, inFlow, topmost, type Box } from "./doc";
import { union, type Rect } from "./guides";

/** Pointer deltas are in board coordinates. A flipped ancestor reverses the corresponding local axis. */
export function parentSigns(doc: Document, id: string) {
  const layers = byId(doc);
  let x = 1, y = 1;
  for (let parent = layers.get(id)?.parent; parent; parent = layers.get(parent)?.parent) {
    const scale = layers.get(parent)?.style.scale;
    if (scale?.startsWith("-1")) x *= -1;
    if (scale?.endsWith(" -1")) y *= -1;
  }
  return { x, y };
}

export function localResize(doc: Document, id: string, from: Box, box: Box): Box {
  const signs = parentSigns(doc, id);
  return {
    ...box,
    x: signs.x < 0 ? 2 * from.x - box.x + from.width - box.width : box.x,
    y: signs.y < 0 ? 2 * from.y - box.y + from.height - box.height : box.y,
  };
}

function reflected(layer: Layer, horizontal: boolean) {
  if (layer.path) return flipVector(layer, horizontal);
  const style: Layer["style"] = { ...layer.style, rotate: rotated("0deg", -degrees(layer.style.rotate)) };
  const scale = (layer.style.scale ?? "1 1").split(" ").map(Number);
  scale[horizontal ? 0 : 1] *= -1;
  if (scale.every(n => n === 1)) delete style.scale;
  else style.scale = scale.join(" ");
  return { ...layer, style };
}

/** Mirror the selection about its rendered center. Flow controls its children's positions. */
export function flipSelection(doc: Document, selected: string[], horizontal: boolean, rect: (id: string) => Rect | undefined): Document {
  const keys = new Set(topmost(doc, selected));
  const bounds = new Map<string, Rect>();
  if (keys.size > 1) {
    for (const id of keys) {
      const box = rect(id);
      if (box && !inFlow(doc, byId(doc).get(id)!)) bounds.set(id, box);
    }
  }
  const whole = union([...bounds.values()]);
  const elements = doc.elements.map(layer => {
    if (!keys.has(layer.id)) return layer;
    const next = reflected(layer, horizontal);
    const box = bounds.get(layer.id);
    if (!box || !whole || bounds.size < 2) return next;
    const delta = horizontal ? whole.left + whole.right - box.left - box.right : whole.top + whole.bottom - box.top - box.bottom;
    const axis = horizontal ? "x" : "y";
    return { ...next, [axis]: layer[axis] + parentSigns(doc, layer.id)[axis] * Math.round(delta * 100) / 100 };
  });
  return { ...doc, elements };
}

export function withDimension(layer: Layer, axis: Axis, value: string, tokens: Document["tokens"]): Layer {
  const style = { ...layer.style, [axis]: value };
  const ratio = layer.lockedRatio;
  if (!ratio) return { ...layer, style };
  const size = pixels(resolve(value, tokens));
  if (!(size > 0) || !Number.isFinite(size)) return layer;
  const other = axis === "width" ? size / ratio : size * ratio;
  if (!(other > 0) || !Number.isFinite(other)) return layer;
  style[axis === "width" ? "height" : "width"] = Number(other.toPrecision(10)) + "px";
  return { ...layer, style };
}

/** After snapping, keep the opposite corner (or midpoint of the opposite edge) fixed. */
export function snapProportionally(box: Box, handle: string, edges: Rect) {
  const ratio = box.width / box.height;
  const dx = edges.right - edges.left, dy = edges.bottom - edges.top;
  const delta = dx && (!dy || Math.abs(dx) <= Math.abs(dy * ratio)) ? dx : dy * ratio;
  const width = Math.max(1, ratio, box.width + delta);
  const height = width / ratio;
  const x = box.x + (box.width - width) * (handle.includes("w") ? 1 : handle.includes("e") ? 0 : 0.5);
  const y = box.y + (box.height - height) * (handle.includes("n") ? 1 : handle.includes("s") ? 0 : 0.5);
  return { x, y, width, height };
}
