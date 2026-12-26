import { cornerRadii, parseShadows } from "./pdfShadows";
import { boxShape, clipped, edgesOf, grown, hull, moved, multiply, pathShape, transformed, type Edges, type Matrix, type Shape } from "./drawnShapes";

type Place = { x: number; y: number; width: number; height: number };

const px = (value: string) => parseFloat(value) || 0;
/** Whether every colour in a computed value is fully transparent. */
function clear(value: string) {
  if (value.includes("url(")) return false;
  return (value.match(/[a-z]+\([^()]*\)/g) ?? []).every((color) => {
    const alpha = color.includes("/") ? color.split("/")[1] : /^(?:rgb|hsl)a\(/.test(color) ? color.split(",")[3] : "1";
    return parseFloat(alpha) === 0;
  });
}

/** Chromium draws a box from whole CSS pixel to whole CSS pixel. */
const snapped = ({ x, y, width, height }: Place): Edges =>
  ({ left: Math.round(x), top: Math.round(y), right: Math.round(x + width), bottom: Math.round(y + height) });

const past = (a: Edges, b: Edges) => a.left < b.left || a.top < b.top || a.right > b.right || a.bottom > b.bottom;
const radii = (css: CSSStyleDeclaration, box: Edges) =>
  cornerRadii([css.borderTopLeftRadius, css.borderTopRightRadius, css.borderBottomRightRadius, css.borderBottomLeftRadius], box.right - box.left, box.bottom - box.top);

/** What `filter` makes of shapes. Figma gives a blur the room of twice its deviation, its own blur radius. */
function filtered(shapes: Shape[], filter: string): Shape[] {
  if (!filter || filter === "none") return shapes;
  for (const [, name, value] of filter.matchAll(/([a-z-]+)\(((?:[^()]|\([^()]*\))*)\)/g)) {
    if (name === "opacity" && !parseFloat(value)) return [];
    if (name === "blur") shapes = shapes.map((shape) => grown(shape, 2 * px(value)));
    if (name !== "drop-shadow" || clear(value)) continue;
    const [x = 0, y = 0, blur = 0] = value.replace(/[a-z]+\([^()]*\)/g, "").trim().split(/\s+/).map(px);
    shapes = shapes.map((shape) => [...shape, ...grown(moved(shape, x, y), blur)]);
  }
  return shapes;
}

/** A border box with what its own CSS paints: its background and borders, its outer shadows and its outline. */
function boxShapes(css: CSSStyleDeclaration, box: Edges, painted: boolean): Shape[] {
  const shapes: Shape[] = [], corners = radii(css, box);
  const around = (by: number, x = 0, y = 0) => {
    const spread = { left: box.left - by + x, top: box.top - by + y, right: box.right + by + x, bottom: box.bottom + by + y };
    if (spread.right <= spread.left || spread.bottom <= spread.top) return [];
    return [boxShape(spread, corners.map(([h, v]) => [h && Math.max(0, h + by), v && Math.max(0, v + by)]))];
  };
  const borders = (["Top", "Right", "Bottom", "Left"] as const).some((side) => px(css[`border${side}Width`]) > 0 && !clear(css[`border${side}Color`]));
  if (painted || borders) shapes.push(...around(0));
  for (const shadow of parseShadows(css.boxShadow)) {
    if (typeof shadow === "string" || shadow.inset || clear(shadow.color)) continue;
    shapes.push(...around(shadow.spread, shadow.x, shadow.y).map((shape) => grown(shape, shadow.blur)));
  }
  const outline = css.outlineStyle === "none" || clear(css.outlineColor) ? 0 : px(css.outlineWidth);
  if (outline) shapes.push(...around(px(css.outlineOffset) + outline));
  return shapes;
}

/** A vector's paths, which its box holds only in part. */
function pathShapes(svg: SVGSVGElement, box: Edges, matrix: Matrix): Shape[] {
  const view = svg.viewBox.baseVal;
  if (!view.width || !view.height) return [];
  const fit: Matrix = [(box.right - box.left) / view.width, 0, 0, (box.bottom - box.top) / view.height, box.left, box.top];
  const axes = multiply(matrix, fit), shapes: Shape[] = [];
  for (const path of svg.querySelectorAll<SVGPathElement>(":scope > path")) {
    const css = getComputedStyle(path), d = path.getAttribute("d") ?? "";
    if (path.hasAttribute("data-vfill")) shapes.push(pathShape(d, axes));
    else if (px(css.strokeWidth) > 0 && !clear(css.stroke))
      shapes.push(pathShape(d, axes, { width: px(css.strokeWidth), cap: css.strokeLinecap, join: css.strokeLinejoin, dash: path.getAttribute("stroke-dasharray") ?? "" }));
  }
  const drawn = shapes.filter((shape) => shape.length).map((shape) => transformed(shape, fit));
  return filtered(drawn, getComputedStyle(svg).filter);
}

const cased: Record<string, (text: string) => string> = {
  uppercase: (text) => text.toUpperCase(),
  lowercase: (text) => text.toLowerCase(),
  capitalize: (text) => text.replace(/(^|\s)(\p{L})/gu, (_, space, letter) => space + letter.toUpperCase()),
};

/** The lines of a text node, each with the box its characters stand in. */
function linesOf(node: Text) {
  const lines: { text: string; rect: DOMRect; right: number }[] = [], range = document.createRange();
  let at = 0;
  for (const letter of node.data) {
    range.setStart(node, at);
    range.setEnd(node, (at += letter.length));
    // After a soft hyphen that shows, Chromium lists the hyphen's box ahead of the character's own.
    const rect = [...range.getClientRects()].at(-1), line = lines.at(-1);
    if (!rect?.height || letter === "\n") continue;
    if (line && Math.abs(rect.top - line.rect.top) < rect.height / 2) {
      line.text += letter;
      line.right = Math.max(line.right, rect.right);
      if (rect.left < line.rect.left) line.rect = rect;
    } else lines.push({ text: letter, rect, right: rect.right });
  }
  return lines;
}

/**
 * Where a line's glyphs have ink, from the start of its baseline, with the stroke around them. Drawn
 * to find out: only that tells how far a stroke's mitres reach at a glyph's corners.
 */
function inkOf(ctx: CanvasRenderingContext2D, text: string, stroke: number): Shape | null {
  const { actualBoundingBoxLeft: l, actualBoundingBoxRight: r, actualBoundingBoxAscent: t, actualBoundingBoxDescent: b } = ctx.measureText(text);
  if (!(l + r > 0 && t + b > 0)) return null;
  const pad = 2 * stroke + 2, width = l + r + 2 * pad, height = t + b + 2 * pad;
  const zoom = Math.min(4, 8192 / width, 8192 / height, Math.sqrt(16e6 / (width * height)));
  const { canvas } = ctx, { font, letterSpacing, wordSpacing, fontKerning, textRendering, direction } = ctx;
  // Resizing a canvas clears its settings too.
  canvas.width = Math.ceil(width * zoom);
  canvas.height = Math.ceil(height * zoom);
  Object.assign(ctx, { font, letterSpacing, wordSpacing, fontKerning, textRendering, direction, textAlign: "left", lineJoin: "miter", miterLimit: 4 });
  ctx.setTransform(zoom, 0, 0, zoom, (pad + l) * zoom, (pad + t) * zoom);
  ctx.fillText(text, 0, 0);
  if (stroke) {
    ctx.lineWidth = stroke;
    ctx.strokeText(text, 0, 0);
  }
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height), sides: [number, number][] = [];
  for (let row = 0; row < canvas.height; row++) {
    const at = (x: number) => data[(row * canvas.width + x) * 4 + 3] >= 32;
    let from = 0, to = canvas.width;
    while (from < to && !at(from)) from++;
    if (from === to) continue;
    while (!at(to - 1)) to--;
    for (const x of [from, to]) for (const y of [row, row + 1]) sides.push([x / zoom - pad - l, y / zoom - pad - t]);
  }
  return sides.length ? hull(sides) : null;
}

/**
 * The glyphs of a text layer. Its fill is cut at its box, while a stroke, and a styled part's own
 * colour, are not.
 */
function textShapes(el: HTMLElement, place: Place, box: Edges, matters: (shape: Shape) => boolean): Shape[] {
  const shapes: Shape[] = [], origin = el.getBoundingClientRect(), dx = place.x - origin.left, dy = place.y - origin.top;
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let ctx: CanvasRenderingContext2D | null = null;
  for (let node = walk.nextNode() as Text | null; node; node = walk.nextNode() as Text | null) {
    const own = getComputedStyle(node.parentElement!);
    const stroke = clear(own.webkitTextStrokeColor) ? 0 : px(own.webkitTextStrokeWidth);
    const free = stroke > 0 || !clear(own.color);
    // A gradient or a see-through fill shows through clear glyphs, from the layer or from the part.
    if (!free && clear(own.backgroundImage) && clear(getComputedStyle(el).backgroundImage)) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const { left, top, right, bottom } = range.getBoundingClientRect();
    // Glyphs reach past their line by far less than the size of their font.
    const reach = px(own.fontSize) + 2 * stroke;
    const loose = boxShape({ left: left + dx - reach, top: top + dy - reach, right: right + dx + reach, bottom: bottom + dy + reach });
    const held = free ? loose : clipped(loose, box);
    if (!held || !matters(held)) continue;
    ctx ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    Object.assign(ctx, { font: own.font, letterSpacing: own.letterSpacing, wordSpacing: own.wordSpacing, fontKerning: own.fontKerning,
      textRendering: own.textRendering, direction: own.direction, textAlign: "left" });
    const ascent = Math.round(ctx.measureText("M").fontBoundingBoxAscent);
    for (const { text, rect, right } of linesOf(node)) {
      const ink = inkOf(ctx, cased[own.textTransform]?.(text) ?? text, stroke);
      const x = rect.left + dx, y = rect.top + dy + ascent;
      // A baseline is drawn on a whole pixel.
      const parts = ink ? [moved(ink, x, Math.round(y))] : [];
      if (own.textDecorationLine !== "none") parts.push(boxShape({ left: x, top: rect.top + dy, right: right + dx, bottom: rect.bottom + dy }));
      for (const part of parts) {
        const shown = free ? part : clipped(part, box);
        // The ink is found to a quarter pixel, and the page sets a glyph up to half a pixel from where a
        // canvas does: less than the one is no reason to grow, and the other must not cost a glyph its edge.
        if (shown && matters(grown(shown, -0.25))) shapes.push(grown(shown, 0.5));
      }
    }
  }
  return shapes;
}

/**
 * How far the drawing in `scene` reaches past each side of `target`, in CSS pixels: strokes, shadows,
 * blurs and children that stick out, less what a clipping frame hides. Zero where it doesn't.
 */
export function pictureRoom(scene: HTMLElement, target: HTMLElement): Edges {
  const spread = target.closest<HTMLElement>("[data-layer][style*=filter]");
  // A frame that clips holds its children in, so they need no look unless a filter spreads them.
  const held = !spread && getComputedStyle(target).overflow !== "visible";
  const layers = Array.from(scene.querySelectorAll<HTMLElement>("[data-layer]")).filter((el) => !held || el === target || !target.contains(el));
  const turned = new Map<HTMLElement, { rotate: string; scale: string; matrix: Matrix }>();
  for (const el of layers) {
    // A layer's own style is read here and below where it can answer: a computed one costs far more.
    if ((!parseFloat(el.style.rotate) || el.style.rotate === "none") && ["", "none", "1", "1 1"].includes(el.style.scale)) continue;
    const { rotate, scale } = getComputedStyle(el);
    const angle = (parseFloat(rotate) || 0) * Math.PI / 180, [sx = 1, sy = sx] = scale === "none" ? [] : scale.split(" ").map(Number);
    const cos = Math.cos(angle), sin = Math.sin(angle);
    turned.set(el, { rotate: el.style.rotate, scale: el.style.scale, matrix: [cos * sx, sin * sx, -sin * sy, cos * sy, 0, 0] });
  }
  const wanted = target.getBoundingClientRect(), start = scene.getBoundingClientRect();
  // Layout is the same without the turns, and only then do its rectangles tell where each layer lies.
  for (const el of turned.keys()) Object.assign(el.style, { rotate: "none", scale: "none" });
  try {
    let edge: Edges | undefined;
    const rects = new Map(layers.map((el) => [el, el.getBoundingClientRect()]));

    /** What a layer and its children draw, in the space of `matrix`, where the layer starts at `x`, `y`. */
    function drawn(el: HTMLElement, x: number, y: number, matrix: Matrix, changed: boolean): Shape[] {
      if (el.style.display === "none" || parseFloat(el.style.opacity) === 0) return [];
      const css = getComputedStyle(el), rect = rects.get(el)!;
      const place = { x, y, width: rect.width, height: rect.height };
      const turn = turned.get(el)?.matrix;
      let back: Matrix | undefined;
      if (turn) {
        const w = place.width / 2, h = place.height / 2;
        // Chromium turns a layer from the whole pixel nearest its corner, and keeps the rest only along an axis no flip or angle touches.
        back = multiply(multiply([1, 0, 0, 1, Math.round(x) + w, Math.round(y) + h], turn), [1, 0, 0, 1, -w, -h]);
        matrix = multiply(matrix, back);
        const straight = Math.abs(turn[1]) < 1e-9 && Math.abs(turn[2]) < 1e-9;
        place.x = straight && turn[0] > 0 ? x - Math.round(x) : 0;
        place.y = straight && turn[3] > 0 ? y - Math.round(y) : 0;
      }
      const box = snapped(place), whole = boxShape(box);
      if (el === target) edge = edgesOf([transformed(whole, matrix)]);
      changed ||= !!el.style.filter;
      /** Whether a shape could make the picture larger. One inside the layer can't, unless a filter spreads it. */
      const matters = (shape: Shape) => {
        return changed || !edge || past(edgesOf([transformed(shape, matrix)]), edge);
      };
      const hole = css.overflow === "visible" ? undefined : { left: box.left + px(css.borderLeftWidth), top: box.top + px(css.borderTopWidth),
        right: box.right - px(css.borderRightWidth), bottom: box.bottom - px(css.borderBottomWidth) };
      const showing = !hole || matters(boxShape(hole));
      const { kind } = el.dataset;
      let shapes: Shape[] = [], inside: Shape[] = [];
      const out = matters(whole), svg = kind === "Vector" && el.querySelector<SVGSVGElement>(":scope > svg");
      if ((out || svg || kind === "Text" || el.style.boxShadow || el.style.outline) && css.visibility === "visible") {
        if (out || el.style.boxShadow || el.style.outline) shapes = boxShapes(css, box, out && (kind === "Video" || kind === "React" ||
          (kind !== "Text" && !(clear(css.backgroundColor) && clear(css.backgroundImage)))));
        if (svg) shapes.push(...pathShapes(svg, box, matrix));
        if (kind === "Text" && showing) inside = textShapes(el, place, box, matters);
        shapes = shapes.filter(matters);
      }
      for (const child of showing ? el.children : []) {
        const at = rects.get(child as HTMLElement);
        if (!at) continue;
        for (const shape of drawn(child as HTMLElement, place.x + at.left - rect.left, place.y + at.top - rect.top, matrix, changed)) inside.push(shape);
      }
      if (hole && inside.length) {
        inside = inside.map((shape) => clipped(shape, hole)).filter((shape) => shape !== null);
        // Round corners cut too: what is left reaches no further than the rounded hole does.
        const corners = radii(css, box);
        if (corners.some(([h, v]) => h && v)) {
          const rounded = boxShape(hole, corners), most = edgesOf([transformed(rounded, matrix)]);
          inside = inside.map((shape) => (past(edgesOf([transformed(shape, matrix)]), most) ? rounded : shape));
        }
      }
      for (const shape of inside) shapes.push(shape);
      if (el.style.filter) shapes = filtered(shapes, css.filter);
      // A turned child that starts between pixels may be drawn half a pixel off.
      if (back && edge && el !== target && (x % 1 || y % 1)) shapes = shapes.map((shape) => (matters(shape) ? grown(shape, 0.5) : shape));
      return back ? shapes.map((shape) => transformed(shape, back)) : shapes;
    }

    const top = layers[0], first = rects.get(top)!;
    const shapes = drawn(top, first.left - start.left, first.top - start.top, [1, 0, 0, 1, 0, 0], false);
    if (!edge || !shapes.length) return { left: 0, top: 0, right: 0, bottom: 0 };
    const own: Edges = edge, all = edgesOf(shapes);
    const left = wanted.left - start.left, up = wanted.top - start.top;
    // The layer's own box may be drawn part of a pixel off its layout. That is no room.
    const room = (past: number, from: number) => (past > 0.02 ? Math.max(0, from) : 0);
    return {
      left: room(own.left - all.left, left - all.left), top: room(own.top - all.top, up - all.top),
      right: room(all.right - own.right, all.right - left - wanted.width), bottom: room(all.bottom - own.bottom, all.bottom - up - wanted.height),
    };
  } finally {
    for (const [el, { rotate, scale }] of turned) Object.assign(el.style, { rotate, scale });
  }
}
