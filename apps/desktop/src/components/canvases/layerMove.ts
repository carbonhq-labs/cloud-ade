import { pixels, resolve, usesFlow, type Document, type Layer } from "./document";
import { ownSize } from "./layerClipboard";
import { measureExport } from "./measureExport";
import { parseColor } from "./paintColor";
import { ancestorsOf, byId, inFlow, reparent, type Box, type Point } from "./sdk/doc";
import { borders, sides, type Sides } from "./sdk/frameClip";
import { boardDelta, insideTransform, localDelta, parentTransform, turnBetween, turnedOut, turns, type Turn } from "./sdk/transform";

type Size = { width: number; height: number };
/** Where a frame's children start on the page, and how it and the frames round it turn them. `fine` says a border there is part of a pixel wide. */
export type Inside = { origin: Point; turn?: Turn; fine?: true };
/** How the two places below look at a layer: its size before any rotation, its border widths, and an auto layout child's own box. */
export type Look = { size(key: string): Size; border(key: string): Sides; box(key: string): Box | undefined };

/**
 * The corner of a layer's own box on the page, as if it were not rotated. Off the document, so it is
 * exact at any zoom. Only an auto layout child is looked at, since the document does not say where
 * it sits. `seen` keeps each parent's answer, for a caller asking about many layers at once.
 */
export function pageAt(doc: Document, look: Look, key: string, seen = new Map<string, Inside>()): Point {
  const l = byId(doc).get(key)!;
  const box = inFlow(doc, l) ? look.box(key) : undefined;
  if (box) {
    const { width, height } = look.size(key);
    return { x: box.x + (box.width - width) / 2, y: box.y + (box.height - height) / 2 };
  }
  if (!l.parent) return { x: l.x, y: l.y };
  const { origin: from, turn } = insideOf(doc, look, l.parent, seen);
  if (!turn) return { x: from.x + l.x, y: from.y + l.y };
  const { width, height } = look.size(key);
  const centre = boardDelta(turn, l.x + width / 2, l.y + height / 2);
  return { x: from.x + centre.x - width / 2, y: from.y + centre.y - height / 2 };
}

/**
 * Where a frame's children start on the page, inside its border, and how it and the frames
 * round it turn them, if they do.
 */
export function insideOf(doc: Document, look: Look, key: string, seen = new Map<string, Inside>()): Inside {
  const known = seen.get(key);
  if (known) return known;
  const at = pageAt(doc, look, key, seen),
    { parent } = byId(doc).get(key)!,
    turn = insideTransform(doc, key),
    border = look.border(key);
  const inside: Inside = { origin: { x: at.x + border.l, y: at.y + border.t } };
  if (turns(turn)) {
    const { width, height } = look.size(key);
    const corner = boardDelta(turn, border.l - width / 2, border.t - height / 2);
    inside.origin = { x: at.x + width / 2 + corner.x, y: at.y + height / 2 + corner.y };
    inside.turn = turn;
  }
  if (border.l % 1 || border.t % 1 || (parent && insideOf(doc, look, parent, seen).fine)) inside.fine = true;
  seen.set(key, inside);
  return inside;
}

/** A layer's size and `pageAt`, and where the children of the frame it goes to start. */
export type Place = Size & { at: Point; start: Point };
type Layout = (doc: Document) => Place;

/**
 * Answers a `Place` off a copy laid out for the purpose, for a document not drawn yet and for layers
 * no board shows. `reactSize` is what a component draws at, since the copy runs none.
 */
export function layouts(key: string, frame: string | null, board: HTMLElement, reactSize: (l: Layer) => Partial<Size> | undefined): Layout {
  const known = new Map<Document, Place>();
  return (doc) => {
    const last = known.get(doc);
    if (last) return last;
    const all = byId(doc);
    let at: Point = { x: 0, y: 0 },
      start: Point = { x: 0, y: 0 };
    const sizes = measureExport(doc, [key, ...(frame ? [frame] : [])].map((id) => all.get(id)!), board, "border", (drawn) => {
      const page = drawn.get(ancestorsOf(doc, key).at(-1) ?? key)!.parentElement!.getBoundingClientRect();
      const centre = (r: DOMRect): Point => ({ x: (r.left + r.right) / 2 - page.left, y: (r.top + r.bottom) / 2 - page.top });
      at = centre(drawn.get(key)!.getBoundingClientRect());
      if (!frame) return;
      const mark = document.createElement("div");
      Object.assign(mark.style, { position: "absolute", left: "0", top: "0" });
      drawn.get(frame)!.append(mark);
      start = centre(mark.getBoundingClientRect());
    }, (l) => {
      if (l.kind !== "React") return;
      const { width, height } = reactSize(l) ?? {};
      return { ...(width && { width: width + "px" }), ...(height && { height: height + "px" }) };
    }, true);
    const { width, height } = sizes.get(key)!;
    const place = { at: { x: at.x - width / 2, y: at.y - height / 2 }, width, height, start };
    known.set(doc, place);
    return place;
  };
}

/**
 * The document with a layer moved to another parent and drawn the same there. An auto layout places
 * it, so there only its angle and flip hold. `lay` measures a document no board shows; without it, a
 * layer that hugs keeps hugging and a frame that shifts as the layer leaves is not followed.
 */
export function movedInto(doc: Document, key: string, parent: string | null, index: number, place: () => Place, lay?: Layout): Document {
  const layers = byId(doc),
    l = layers.get(key)!;
  if (l.parent === parent) return reparent(doc, key, parent, index);
  const to = insideTransform(doc, parent);
  const turn = turnBetween(parentTransform(doc, key), to);
  const drawn = turns(turn) ? turnedOut(l, turn) : l;
  if (parent && usesFlow(layers.get(parent))) return reparent(doc, key, parent, index, drawn);
  const { at, width, height, start: origin } = place();
  // A layer that shows nothing, or a component not drawn yet, has no size to write down and keeps its own.
  let sized = !width || !height ? drawn : ownSize(drawn, { width, height, turned: true }, doc.tokens);
  const placed = (dx = 0, dy = 0) => {
    const centre = localDelta(to, at.x + width / 2 - origin.x - dx, at.y + height / 2 - origin.y - dy);
    const hundredths = (n: number) => Math.round(n * 100) / 100;
    return reparent(doc, key, parent, index, { ...sized, x: hundredths(centre.x - width / 2), y: hundredths(centre.y - height / 2) });
  };
  const next = placed();
  const shifts = leavingShifts(doc, l, parent);
  if (!lay || !(hugs(sized, doc) || shifts)) return next;
  const after = lay(next);
  // A width that hugs wraps to the room its parent gives, so it is written down where that differs.
  if (width && Math.abs(after.width - width) > 0.02) sized = { ...sized, style: { ...sized.style, width: Math.ceil(width * 100) / 100 + "px" } };
  if (!shifts) return placed();
  const { start } = lay(doc);
  return placed(after.start.x - start.x, after.start.y - start.y);
}

const hugs = (l: Layer, doc: Document) => !(pixels(resolve(l.style.width, doc.tokens)) >= 0);

/** Taking a layer out of an auto layout closes the gap it leaves, which can move the frame it goes to. */
const leavingShifts = (doc: Document, l: Layer, parent: string | null) =>
  !!parent && inFlow(doc, l) && [parent, ...ancestorsOf(doc, parent)].some((id) => inFlow(doc, byId(doc).get(id)!));

const borderStyles = new Set(["none", "hidden", "dotted", "dashed", "solid", "double", "groove", "ridge", "inset", "outset"]);
const unknown = { x: NaN, y: NaN, width: NaN, height: NaN };

/** Looks at the document alone. What only a browser can say is NaN, which carries into every place that depends on it. */
function written(doc: Document): Look {
  const value = (key: string, name: "width" | "height" | "padding") => resolve(byId(doc).get(key)!.style[name], doc.tokens);
  // The browser draws no border at all where CSS refuses its style or color, and rounds part of a pixel by the screen it draws on.
  const border = (key: string) => {
    const { effects } = byId(doc).get(key)!;
    const sound = effects.every(({ enabled, kind, fields }) => !enabled || kind !== "Border" ||
      (borderStyles.has(resolve(fields.style, doc.tokens)) && parseColor(resolve(fields.color, doc.tokens))));
    const b = sound ? borders(effects, doc.tokens) : null;
    return b && Object.values(b).every((n) => Number.isInteger(n) && n >= 0) ? b : { t: NaN, r: NaN, b: NaN, l: NaN };
  };
  return {
    border,
    box: () => unknown,
    size(key) {
      const b = border(key), pad = sides(value(key, "padding"));
      const fits = (size: number, inset: number) => (size >= inset ? size : NaN);
      // Border and padding push out a box too small for them.
      return !pad ? unknown : { width: fits(pixels(value(key, "width")), b.l + b.r + pad.l + pad.r), height: fits(pixels(value(key, "height")), b.t + b.b + pad.t + pad.b) };
    },
  };
}

/**
 * `movedInto` with no open board to look at: in front of the layers already in `parent`, which is
 * last in an auto layout. `lay` is asked only for what the document does not say.
 */
export function movedUnseen(doc: Document, key: string, parent: string | null, lay: Layout): Document {
  const l = byId(doc).get(key)!;
  if (l.parent === parent) return doc;
  return movedInto(doc, key, parent, Infinity, () => {
    const look = written(doc), seen = new Map<string, Inside>();
    const at = pageAt(doc, look, key, seen),
      start = parent ? insideOf(doc, look, parent, seen).origin : { x: 0, y: 0 },
      size = look.size(key);
    const relative = (["width", "height"] as const).some((axis) => /^$|^auto$|%/.test(resolve(l.style[axis], doc.tokens) ?? ""));
    const sized = relative || hugs(l, doc) || turns(parentTransform(doc, key)) || turns(insideTransform(doc, parent));
    const known = (p: Point) => Number.isFinite(p.x) && Number.isFinite(p.y);
    if (known(at) && known(start) && !(sized && Number.isNaN(size.width + size.height))) return { at, start, width: size.width || 0, height: size.height || 0 };
    const laid = lay(doc);
    return { ...laid, at: known(at) ? at : laid.at, start: known(start) ? start : laid.start };
  }, lay);
}
