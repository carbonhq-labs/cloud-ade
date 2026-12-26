import { cornerRadii, parseShadows } from "./pdfShadows";
import { boxShape, clipped, edgesOf, grown, hull, inverse, moved, multiply, pathShape, transformed, type Edges, type Matrix, type Shape } from "./drawnShapes";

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
const radii = (css: BoxCss, box: Edges) =>
  cornerRadii([css.borderTopLeftRadius, css.borderTopRightRadius, css.borderBottomRightRadius, css.borderBottomLeftRadius], box.right - box.left, box.bottom - box.top);

/** What `filter` makes of shapes. Figma gives a blur the room of twice its deviation, its own blur radius. */
export function filtered(shapes: Shape[], filter: string): Shape[] {
  if (!filter || filter === "none") return shapes;
  for (const [, name, value] of filter.matchAll(/([a-z-]+)\(((?:[^()]|\([^()]*\))*)\)/g)) {
    if (name === "opacity" && !parseFloat(value)) return [];
    if (name === "blur") shapes = shapes.map((shape) => grown(shape, 2 * px(value)));
    if (name !== "drop-shadow" || clear(value)) continue;
    const [x = 0, y = 0, blur = 0] = value.replace(/[a-z]+\([^()]*\)/g, "").trim().split(/\s+/).map(px);
    // Unlike in a box-shadow, this blur is the deviation itself.
    const shadow = shapes.map((shape) => grown(moved(shape, x, y), 2 * blur));
    // Two shapes, since a frame may hide the one and not the other. Each of many such filters would double them.
    shapes = shapes.length > 500 ? shapes.map((shape, i) => [...shape, ...shadow[i]]) : [...shapes, ...shadow];
  }
  return shapes;
}

type BoxCss = Pick<CSSStyleDeclaration, "boxShadow" | "outlineStyle" | "outlineColor" | "outlineWidth" | "outlineOffset"
  | `border${"Top" | "Right" | "Bottom" | "Left"}${"Width" | "Color"}` | `border${"TopLeft" | "TopRight" | "BottomRight" | "BottomLeft"}Radius`>;

/** A border box with what its own CSS paints: its background and borders, its shadows and its outline. */
export function boxShapes(css: BoxCss, box: Edges, painted: boolean): Shape[] {
  const shapes: Shape[] = [], corners = radii(css, box), width = box.right - box.left, height = box.bottom - box.top;
  const around = (across: number, down = across, x = 0, y = 0) => {
    const spread = { left: box.left - across + x, top: box.top - down + y, right: box.right + across + x, bottom: box.bottom + down + y };
    if (spread.right <= spread.left || spread.bottom <= spread.top) return [];
    return [boxShape(spread, corners.map(([h, v]) => [h && Math.max(0, h + across), v && Math.max(0, v + down)]))];
  };
  const shadows = parseShadows(css.boxShadow).filter((s) => typeof s !== "string").filter((s) => !clear(s.color));
  const borders = (["Top", "Right", "Bottom", "Left"] as const).some((side) => px(css[`border${side}Width`]) > 0 && !clear(css[`border${side}Color`]));
  const within = shadows.some((s) => s.inset && (s.x || s.y || s.blur || s.spread > 0));
  if (painted || borders || within) shapes.push(...around(0));
  for (const { inset, spread, x, y, blur } of shadows) if (!inset) shapes.push(...around(spread, spread, x, y).map((shape) => grown(shape, blur)));
  const line = css.outlineStyle === "none" || clear(css.outlineColor) ? 0 : px(css.outlineWidth), out = px(css.outlineOffset) + line;
  // Moved in past the middle, Chromium's outline closes on itself and stays two lines thick.
  if (line) shapes.push(...around(Math.max(out, line - width / 2), Math.max(out, line - height / 2)));
  return shapes;
}

const visibleStroke = (path: Element, css = getComputedStyle(path)) => !path.hasAttribute("data-vfill") && px(css.strokeWidth) > 0 && !clear(css.stroke);
const hasStroke = (svg: SVGSVGElement) => Array.from(svg.querySelectorAll(":scope > path")).some((path) => visibleStroke(path));

/** A vector's paths, which its box holds only in part. */
function pathShapes(svg: SVGSVGElement, box: Edges, matrix: Matrix): Shape[] {
  const view = svg.viewBox.baseVal;
  if (!view.width || !view.height) return [];
  const fit: Matrix = [(box.right - box.left) / view.width, 0, 0, (box.bottom - box.top) / view.height, box.left, box.top];
  const axes = multiply(matrix, fit), shapes: Shape[] = [];
  for (const path of svg.querySelectorAll<SVGPathElement>(":scope > path")) {
    const css = getComputedStyle(path), d = path.getAttribute("d") ?? "";
    if (path.hasAttribute("data-vfill")) shapes.push(pathShape(d, axes));
    else if (visibleStroke(path, css))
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

/** The boxes a text node's lines stand in, top to bottom. */
function linesOf(node: Text): Edges[] {
  const lines: Edges[] = [], range = document.createRange();
  range.selectNodeContents(node);
  for (const { left, top, right, bottom, height } of range.getClientRects()) {
    if (!height) continue;
    const line = lines.at(-1);
    if (line && Math.abs(top - line.top) < height / 2) Object.assign(line, { left: Math.min(line.left, left), right: Math.max(line.right, right) });
    else lines.push({ left, top, right, bottom });
  }
  return lines;
}

/** A line's text without the space hanging at its end, and where that starts and ends. */
function readLine(node: Text, { top, bottom }: Edges) {
  const range = document.createRange(), { data } = node, half = (bottom - top) / 2;
  const below = (at: number) => {
    for (; at < data.length; at++) {
      const from = /[\udc00-\udfff]/.test(data[at]) ? at - 1 : at;
      range.setStart(node, from);
      range.setEnd(node, from + (data.codePointAt(from)! > 0xffff ? 2 : 1));
      // After a soft hyphen that shows, Chromium lists the hyphen's box ahead of the character's own.
      const rect = [...range.getClientRects()].at(-1);
      if (rect?.height) return rect.top;
    }
    return Infinity;
  };
  const first = (edge: number) => {
    let low = 0, high = data.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (below(middle) < edge) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const start = first(top - half), text = data.slice(start, first(top + half)).trimEnd();
  if (!text) return null;
  range.setStart(node, start);
  range.setEnd(node, start + text.length);
  const { left, right } = range.getBoundingClientRect();
  return { text, left, right };
}

/** What finding its texts' ink may still cost one page. Past it, a line counts by the bounds of its glyphs, or by its box. */
export type Effort = { lines: number; pixels: number };
/** One page's share: a page alone gets the most, and a long export splits a whole evenly, so equal pages come out equal. */
export const effortOf = (pages: number): Effort => ({ lines: Math.min(500, Math.floor(4000 / pages)), pixels: Math.min(60e6, Math.floor(300e6 / pages)) });

/**
 * Where a line's glyphs have ink, within `near` and from its origin, with the line starting `from` right of
 * it. Only drawing it tells how far a stroke's mitres reach, and how a font is hinted at this `zoom`.
 */
function inkOf(ctx: CanvasRenderingContext2D, text: string, stroke: number, near: Edges, from: number, zoom: number, effort: Effort): Shape | null {
  const width = near.right - near.left, height = near.bottom - near.top;
  const { canvas } = ctx, { font, letterSpacing, wordSpacing, fontKerning, textRendering, direction } = ctx;
  // Resizing a canvas clears its settings too.
  canvas.width = Math.ceil(width * zoom);
  canvas.height = Math.ceil(height * zoom);
  effort.pixels -= canvas.width * canvas.height;
  Object.assign(ctx, { font, letterSpacing, wordSpacing, fontKerning, textRendering, direction, textAlign: "left", lineJoin: "miter", miterLimit: 4 });
  ctx.setTransform(zoom, 0, 0, zoom, (from - near.left) * zoom, -near.top * zoom);
  ctx.fillText(text, 0, 0);
  if (stroke) {
    ctx.lineWidth = stroke;
    ctx.strokeText(text, 0, 0);
  }
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height), sides: [number, number][] = [];
  for (let row = 0; row < canvas.height; row++) {
    const at = (x: number) => data[(row * canvas.width + x) * 4 + 3] >= 32;
    let first = 0, last = canvas.width;
    while (first < last && !at(first)) first++;
    if (first === last) continue;
    while (!at(last - 1)) last--;
    for (const x of [first, last]) for (const y of [row, row + 1]) sides.push([x / zoom + near.left, y / zoom + near.top]);
  }
  return sides.length ? hull(sides) : null;
}

/** Where Chromium draws a text's lines, from its baseline down, for a font that stands `ascent` above it. */
export function lineBand(lines: string, style: string, thickness: number, ascent: number) {
  const gap = Math.ceil(thickness / 2), solid = Math.max(1, Math.floor(thickness));
  const deep = style === "solid" ? solid : style === "double" ? 2 * thickness + 1 : style === "wavy" ? 3 * thickness + 2 : Math.ceil(thickness);
  const band = { top: Infinity, bottom: -Infinity };
  const add = (top: number, bottom: number) => Object.assign(band, { top: Math.min(band.top, top), bottom: Math.max(band.bottom, bottom) });
  if (lines.includes("underline")) add(0, gap + deep);
  if (lines.includes("overline")) add(-ascent - deep, -ascent);
  if (lines.includes("line-through")) add(-ascent / 2, 0);
  return band;
}

const widened = ({ left, top, right, bottom }: Edges, by: number): Edges => ({ left: left - by, top: top - by, right: right + by, bottom: bottom + by });

/**
 * The glyphs of a text layer, each line kept that `matters`. Its fill is cut at its box, while a
 * stroke, and a styled part's own colour, are not. `grid` is how many output pixels a CSS pixel makes
 * where the text lies on them, else 0.
 */
function textShapes(el: HTMLElement, place: Place, box: Edges, matters: (shape: Shape) => boolean, keep: (shape: Shape) => void, brush: (shape: Shape) => void, effort: Effort, grid: number) {
  const origin = el.getBoundingClientRect(), dx = place.x - origin.left, dy = place.y - origin.top;
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let ctx: CanvasRenderingContext2D | null = null;
  for (let node = walk.nextNode() as Text | null; node; node = walk.nextNode() as Text | null) {
    const own = getComputedStyle(node.parentElement!);
    const stroke = clear(own.webkitTextStrokeColor) ? 0 : px(own.webkitTextStrokeWidth);
    const free = stroke > 0 || !clear(own.color);
    // A gradient or a see-through fill shows through clear glyphs, from the layer or from the part.
    if (!free && clear(own.backgroundImage) && clear(getComputedStyle(el).backgroundImage)) continue;
    const shown = (shape: Shape) => (free ? shape : clipped(shape, box));
    let ascent = 0;
    for (const line of linesOf(node)) {
      const at = { left: line.left + dx, top: line.top + dy, right: line.right + dx, bottom: line.bottom + dy };
      // Glyphs reach past their line by far less than the size of their font.
      const loose = shown(boxShape(widened(at, px(own.fontSize) + 2 * stroke)));
      if (!loose || !matters(loose)) continue;
      if (effort.lines <= 0) {
        const about = shown(boxShape(widened(at, px(own.fontSize) / 4 + 2 * stroke)));
        if (about && matters(about)) keep(about);
        continue;
      }
      effort.lines--;
      const read = readLine(node, line);
      if (!read) continue;
      if (!ascent) {
        ctx ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
        Object.assign(ctx, { font: own.font, letterSpacing: own.letterSpacing, wordSpacing: own.wordSpacing, fontKerning: own.fontKerning,
          textRendering: own.textRendering, direction: own.direction, textAlign: "left" });
        ascent = Math.round(ctx.measureText("M").fontBoundingBoxAscent);
      }
      const text = cased[own.textTransform]?.(read.text) ?? read.text;
      // A baseline is drawn on a whole pixel.
      const x = read.left + dx, y = Math.round(at.top + ascent), whole = Math.floor(x), size = ctx!.measureText(text), pad = 2 * stroke + 2;
      const near = { left: Math.floor(x - whole - size.actualBoundingBoxLeft - pad), top: Math.floor(-size.actualBoundingBoxAscent - pad),
        right: Math.ceil(x - whole + size.actualBoundingBoxRight + pad), bottom: Math.ceil(size.actualBoundingBoxDescent + pad) };
      const most = shown(moved(boxShape(near), whole, y)), width = near.right - near.left, height = near.bottom - near.top;
      const limit = Math.min(8192 / width, 8192 / height, Math.sqrt(4e6 / (width * height)));
      // Drawn on the output's own pixels, the ink is exact but for the quarter pixel Chromium sets a glyph to sideways.
      // Else it is found to a pixel of its own zoom, and the page sets a glyph up to half a pixel from there. What may only be
      // that is no reason to grow, but where a picture grows it must not cost a glyph its edge.
      const exact = grid > 0 && grid <= limit, zoom = exact ? grid : Math.min(Math.max(2, Math.min(4, 240 / px(own.fontSize))), limit);
      const loosened = (shape: Shape) => (exact ? [...moved(shape, -0.25, 0), ...moved(shape, 0.25, 0)] : grown(shape, 0.5));
      const add = (part: Shape, sure: number) => {
        const seen = part.length ? shown(part) : null;
        if (seen && matters(grown(seen, -sure))) keep(loosened(seen));
        else if (seen) brush(stroke ? loosened(seen) : grown(seen, -sure));
      };
      if (most && matters(most)) {
        if (effort.pixels > 0) add(moved(inkOf(ctx!, text, stroke, near, x - whole, zoom, effort) ?? [], whole, y), exact ? 0 : 1 / zoom);
        else keep(most);
      }
      if (own.textDecorationLine !== "none") {
        const thick = parseFloat(own.textDecorationThickness) || Math.max(1, px(own.fontSize) / 10);
        const { top, bottom } = lineBand(own.textDecorationLine, own.textDecorationStyle, thick, ascent);
        add(boxShape({ left: x, top: y + top, right: read.right + dx, bottom: y + bottom }), 0);
      }
    }
  }
}

/** What a clipping frame shows through: its box and, with round corners, how far those let it reach in the picture. `back` leads there from the frame's space, and `into` the other way. */
type Hole = { back: Matrix; into: Matrix; box: Edges; most?: Edges };
/** How far the picture is known to reach, and the clips a shape still meets on its way there, the nearest first. */
type Reach = { known: Edges; sure: boolean; holes: Hole[] };

/** What a frame leaves of a shape. Round corners cut too: what is left reaches no further than they do. */
export function through(shape: Shape, { back, into, box, most }: Hole): Shape | null {
  const left = clipped(shape, box);
  if (!left || !most) return left;
  const landed = transformed(left, back);
  if (!past(edgesOf([landed]), most)) return left;
  const cut = clipped(landed, most);
  return cut && transformed(cut, into);
}

const both = (a: Edges, b: Edges): Edges =>
  ({ left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) });
const nowhere = (): Edges => ({ left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });

/**
 * Where a picture starts and how much room it adds on each side, in CSS pixels. With nothing outside
 * the layer it is the layer's layout, to the fraction, as it has always been. Else, or with a stroke
 * on the layer's edge, it starts from the whole pixels Chromium draws the layer on, or a layer that
 * lies between pixels would lose part of the stroke. `brushed` is text between the two.
 */
export function pictureFrame(layout: Place, own: Edges, drawn: Edges, brushed: Edges, stroked: boolean) {
  // Less than a fiftieth of a pixel is arithmetic.
  const past = (a: number) => (a > 0.02 ? a : 0);
  const beyond = (to: Edges) => ({ left: past(own.left - to.left), top: past(own.top - to.top), right: past(to.right - own.right), bottom: past(to.bottom - own.bottom) });
  if (!stroked && !Object.values(beyond(drawn)).some(Boolean)) return { ...layout, room: beyond(own), spare: 0 };
  return { x: own.left, y: own.top, width: own.right - own.left, height: own.bottom - own.top, room: beyond(both(drawn, brushed)), spare: 0.02 };
}

/**
 * The picture of `target`, large enough for what `scene` draws past its edges: strokes, shadows,
 * blurs and children that stick out, less what a clipping frame hides. `grid` is how many output pixels
 * a CSS pixel makes, or 0 where the output has none.
 */
export function pictureOf(scene: HTMLElement, target: HTMLElement, effort: Effort, grid: number) {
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
  const layout = { x: wanted.x - start.x, y: wanted.y - start.y, width: wanted.width, height: wanted.height };
  // Layout is the same without the turns, and only then do its rectangles tell where each layer lies.
  for (const el of turned.keys()) Object.assign(el.style, { rotate: "none", scale: "none" });
  try {
    let edge: Edges | undefined, stroked = false, brushed = nowhere();
    const frame = { left: layout.x, top: layout.y, right: layout.x + layout.width, bottom: layout.y + layout.height };
    const rects = new Map(layers.map((el) => [el, el.getBoundingClientRect()]));

    /** What a layer and its children draw, in the space of `matrix`, where the layer starts at `x`, `y`. */
    function drawn(el: HTMLElement, x: number, y: number, matrix: Matrix, around: Reach, loose: boolean): Shape[] {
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
      // A turned child that starts between pixels may be drawn half a pixel off.
      else if (back && edge && (x % 1 || y % 1)) loose = true;

      /** Where a shape ends up in the picture, or null where the frames around it hide it all. */
      const landed = (shape: Shape, { holes }: Reach) => {
        let seen: Shape | null = transformed(shape, matrix);
        for (const hole of holes) {
          seen = through(transformed(seen, hole.into), hole);
          if (!seen) return null;
          seen = transformed(seen, hole.back);
        }
        return edgesOf([seen]);
      };
      /** Whether a shape could make the picture larger than it is known to be. */
      const matters = (shape: Shape, reach: Reach) => {
        const at = landed(shape, reach);
        return !!at && (!reach.sure || past(at, reach.known));
      };
      const keeping = (list: Shape[], reach: Reach) => (shape: Shape) => {
        const at = landed(shape, reach);
        if (!at || (reach.sure && !past(at, reach.known))) return;
        list.push(shape);
        Object.assign(reach.known, both(reach.known, at));
      };
      // A filter grows all it holds alike, so there too only the outermost shapes count. Not so where a
      // frame cuts what comes out of it: then any of them may be the one that shows.
      const reach: Reach = el.style.filter ? { known: nowhere(), sure: around.sure && !around.holes.length, holes: [] } : around;
      if (el === target && reach.sure && !spread) Object.assign(reach.known, edge);

      let hole: Hole | undefined;
      if (css.overflow !== "visible") {
        const [t, r, b, l] = [css.borderTopWidth, css.borderRightWidth, css.borderBottomWidth, css.borderLeftWidth].map(px);
        hole = { back: matrix, into: inverse(matrix), box: { left: box.left + l, top: box.top + t, right: box.right - r, bottom: box.bottom - b } };
        const corners = radii(css, box).map(([h, v], i): [number, number] => [Math.max(0, h - (i === 0 || i === 3 ? l : r)), Math.max(0, v - (i < 2 ? t : b))]);
        if (corners.some(([h, v]) => h && v)) hole.most = edgesOf([transformed(boxShape(hole.box, corners), matrix)]);
      }
      const showing = !hole || matters(boxShape(hole.box), { ...reach, holes: [hole, ...reach.holes] });
      const under: Reach = hole ? { ...reach, holes: [hole, ...reach.holes] } : reach;
      const { kind } = el.dataset;
      let shapes: Shape[] = [], inside: Shape[] = [];
      const keep = keeping(shapes, reach), slack = (shape: Shape) => (loose && matters(shape, reach) ? grown(shape, 0.5) : shape);
      const out = matters(whole, reach), svg = kind === "Vector" && el.querySelector<SVGSVGElement>(":scope > svg");
      if ((out || svg || kind === "Text" || el.style.boxShadow || el.style.outline) && css.visibility === "visible") {
        if (out || el.style.boxShadow || el.style.outline) for (const shape of boxShapes(css, box, out && (kind === "Video" || kind === "React" ||
          (kind !== "Text" && !(clear(css.backgroundColor) && clear(css.backgroundImage)))))) keep(slack(shape));
        if (svg) for (const shape of pathShapes(svg, box, matrix)) keep(slack(shape));
        if (el === target) stroked = svg ? hasStroke(svg)
          // As written, since a computed outline is rounded to whole pixels.
          : px(el.style.outlineWidth) + px(el.style.outlineOffset) > 0 && css.outlineStyle !== "none" && !clear(css.outlineColor);
        if (kind === "Text" && showing) {
          const keepInk = keeping(inside, under);
          // Text keeps its fraction where boxes are snapped, so it may lie between the layer's two edges. That alone
          // is no reason to grow: the picture then starts from the layout.
          const inked = (shape: Shape) => matters(shape, under) && (!edge || !!spread || past(landed(shape, under)!, frame));
          const upright = matrix.slice(0, 4).join() === "1,0,0,1";
          textShapes(el, place, box, inked, (shape) => keepInk(loose ? grown(shape, 0.5) : shape), (shape) => {
            const at = landed(shape, under);
            if (at && !spread) brushed = both(brushed, at);
          }, effort, upright ? grid : 0);
        }
      }
      for (const child of showing ? el.children : []) {
        const at = rects.get(child as HTMLElement);
        if (!at) continue;
        for (const shape of drawn(child as HTMLElement, place.x + at.left - rect.left, place.y + at.top - rect.top, matrix, under, loose)) inside.push(shape);
      }
      if (hole) inside = inside.map((shape) => through(shape, hole)).filter((shape) => shape !== null);
      for (const shape of inside) shapes.push(shape);
      if (el.style.filter) {
        const spread = filtered(shapes, css.filter);
        shapes = [];
        spread.forEach(keeping(shapes, around));
      }
      return back ? shapes.map((shape) => transformed(shape, back)) : shapes;
    }

    const top = layers[0], first = rects.get(top)!;
    const shapes = drawn(top, first.left - start.left, first.top - start.top, [1, 0, 0, 1, 0, 0], { known: nowhere(), sure: true, holes: [] }, false);
    const own = edge ?? nowhere();
    return pictureFrame(layout, own, edgesOf(shapes), brushed, stroked);
  } finally {
    for (const [el, { rotate, scale }] of turned) Object.assign(el.style, { rotate, scale });
  }
}
