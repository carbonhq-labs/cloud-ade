// Borders and outlines as SVG shapes: SVG has only centered strokes, CSS has eight styles, four sides
// and corners that round the inner and outer edge apart. The shapes use no clip or mask, since an
// SVG import reads neither. Where the engines differ, they follow Chromium, as PNG and PDF do.
import { svgColor } from "./svgImport.js";

const sideNames = ["Top", "Right", "Bottom", "Left"];
const drawn = new Set(["solid", "dashed", "dotted", "double", "groove", "ridge", "inset", "outset"]);
const seeThrough = new Set(["dashed", "dotted", "double"]);
const round = (n) => Number(n.toFixed(3)) || 0;

/** The enabled Border that draws a side: the first that names it, as on the board. */
export function borderOf(layer, side) {
  return layer.effects.find((e) => e.enabled && e.kind === "Border" && (!e.fields.sides || ["All", side].includes(e.fields.sides)));
}
export const outlineOf = (layer) => layer.effects.findLast((e) => e.enabled && e.kind === "Outline");

function lineWidth(value, font) {
  const named = { thin: 1, medium: 3, thick: 5 }[value];
  const match = /^(\d+\.?\d*|\.\d+)(px|em|rem)$/.exec(value ?? "");
  const n = named ?? (match ? Number(match[1]) * ({ em: font, rem: 16 }[match[2]] ?? 1) : 0);
  // Browsers draw a line in whole pixels, and at least one.
  return n > 0 ? Math.max(1, Math.floor(n)) : 0;
}

function lineOf(effect, resolve, font) {
  const style = resolve(effect?.fields.style);
  const width = drawn.has(style) || style === "auto" ? lineWidth(resolve(effect.fields.width), font) : 0;
  const color = resolve(effect?.fields.color) || "#000000";
  const hex = /^#(..)(..)(..)(..)?$/.exec(svgColor(color));
  return { width, style, color, rgba: hex && hex.slice(1).map((part, i) => (part ? parseInt(part, 16) / (i === 3 ? 255 : 1) : 1)) };
}

/** How wide a frame's border is on each side, top first, without a browser to ask. */
export function borderWidths(layer, resolve) {
  const font = parseFloat(resolve(layer.style.fontSize)) || 16;
  return sideNames.map((side) => lineOf(borderOf(layer, side), resolve, font).width);
}

/** A layer's border, outline and corners read off its fields, for an export with no board to measure. */
export function savedStrokes(layer, resolve, { width, height }) {
  const font = parseFloat(resolve(layer.style.fontSize)) || 16;
  const outline = outlineOf(layer);
  const [tl = "0px", tr = tl, br = tl, bl = tr] = (resolve(layer.style.borderRadius) ?? "").split("/")[0].trim().split(/\s+/).filter(Boolean);
  const corners = ["TopLeft", "TopRight", "BottomRight", "BottomLeft"].map((corner, i) => {
    const value = resolve(layer.style["border" + corner + "Radius"]) ?? [tl, tr, br, bl][i];
    const n = parseFloat(value) || 0;
    if (value.endsWith("%")) return [(n * width) / 100, (n * height) / 100];
    return Array(2).fill(n * (value.endsWith("rem") ? 16 : value.endsWith("em") ? font : 1));
  });
  return {
    sides: sideNames.map((side) => lineOf(borderOf(layer, side), resolve, font)),
    outline: outline && { ...lineOf(outline, resolve, font), offset: Math.trunc(parseFloat(resolve(outline.fields.offset)) || 0) },
    corners,
  };
}

/** A rectangle whose corners, from the top left on, are `[across, down]` radii that fit it. */
function rounded(x, y, width, height, corners) {
  const [tl, tr, br, bl] = corners;
  const fit = Math.min(1, ...[[width, tl[0] + tr[0]], [width, bl[0] + br[0]], [height, tl[1] + bl[1]], [height, tr[1] + br[1]]]
    .map(([room, used]) => (used > 0 ? room / used : 1)));
  return { x, y, width, height, corners: corners.map(([h, v]) => (h > 0 && v > 0 ? [h * fit, v * fit] : [0, 0])) };
}

/** `box` with its sides moved in, or out where negative. A square corner stays square. */
function inset(box, [top, right, bottom, left]) {
  const by = [[left, top], [right, top], [right, bottom], [left, bottom]];
  return {
    x: box.x + left,
    y: box.y + top,
    width: Math.max(0, box.width - left - right),
    height: Math.max(0, box.height - top - bottom),
    corners: box.corners.map(([h, v], i) => (h > by[i][0] && v > by[i][1] && h ? [h - by[i][0], v - by[i][1]] : [0, 0])),
  };
}

// A place on a box's edge counts clockwise from the start of its top line: each line and the corner
// after it take one, so 0 to 1 is the top line and 1 to 2 the top right corner.
function onCorner(box, i, quarters) {
  const [h, v] = box.corners[i], angle = (quarters * Math.PI) / 2;
  const x = i === 0 || i === 3 ? box.x + h : box.x + box.width - h;
  const y = i < 2 ? box.y + v : box.y + box.height - v;
  return [x + h * Math.cos(angle), y + v * Math.sin(angle)];
}
function pointAt(box, at) {
  const step = Math.floor(at), part = at - step, piece = ((step % 8) + 8) % 8, side = piece >> 1;
  if (piece % 2) return onCorner(box, (side + 1) % 4, side - 1 + part);
  const a = onCorner(box, side, side - 1), b = onCorner(box, (side + 1) % 4, side - 1);
  return [a[0] + (b[0] - a[0]) * part, a[1] + (b[1] - a[1]) * part];
}

/** The edge of a box from one place to another, either way round. */
function trace(box, from, to) {
  let out = "", at = from, last = pointAt(box, from);
  const forward = to > from;
  while (forward ? at < to : at > to) {
    const step = forward ? Math.floor(at) : Math.ceil(at) - 1;
    at = forward ? Math.min(step + 1, to) : Math.max(step, to);
    const next = pointAt(box, at);
    if (Math.hypot(next[0] - last[0], next[1] - last[1]) < 1e-4) continue;
    const piece = ((step % 8) + 8) % 8;
    const [h, v] = box.corners[((piece >> 1) + 1) % 4];
    out += piece % 2 ? `A${round(h)} ${round(v)} 0 0 ${forward ? 1 : 0} ${next.map(round).join(" ")}` : "L" + next.map(round).join(" ");
    last = next;
  }
  return out;
}
const outlineOfBox = (box) => "M" + pointAt(box, 0).map(round).join(" ") + trace(box, 0, 8) + "Z";
const ring = (outer, inner) => outlineOfBox(outer) + (inner.width > 0 && inner.height > 0 ? outlineOfBox(inner) : "");

/** What lies between two boxes, from one place to another on each. */
function band(outer, inner, [from, to], [innerFrom, innerTo]) {
  return "M" + pointAt(outer, from).map(round).join(" ") + trace(outer, from, to) +
    "L" + pointAt(inner, innerTo).map(round).join(" ") + trace(inner, innerTo, innerFrom) + "Z";
}

/** The place on `inner` beside one on `outer`. */
function beside(outer, inner, at) {
  const step = Math.floor(at), piece = ((step % 8) + 8) % 8;
  if (piece % 2) return at;
  const axis = piece % 4 ? 1 : 0, a = pointAt(inner, step)[axis], b = pointAt(inner, step + 1 - 1e-9)[axis];
  return a === b ? step : step + Math.min(1 - 1e-9, Math.max(0, (pointAt(outer, at)[axis] - a) / (b - a)));
}

/** Where a side meets the next on `box`: on the line through the outer and the inner corner of the border. */
function join(box, outer, widths, side) {
  const i = (side + 1) % 4, [h, v] = box.corners[i], [cx, cy] = outer.corners[i];
  if (!h) return 2 * side + 1.5;
  const dx = widths[i === 0 || i === 3 ? 3 : 1], dy = widths[i < 2 ? 0 : 2];
  const a = (dx / h) ** 2 + (dy / v) ** 2, b = -2 * ((cx * dx) / h ** 2 + (cy * dy) / v ** 2), c = (cx / h) ** 2 + (cy / v) ** 2 - 1;
  const k = (-b - Math.sqrt(Math.max(0, b * b - 4 * a * c))) / (2 * a);
  const part = Math.min(1, Math.max(0, Math.atan2((cy - k * dy) / v, (cx - k * dx) / h) / (Math.PI / 2)));
  return 2 * side + 1 + (i % 2 ? 1 - part : part);
}

const arcSteps = 24;
/** How long a box's edge is, and the place that lies some way along it. */
function measured(box) {
  const stops = [[0, 0]];
  for (let piece = 0; piece < 8; piece++) {
    const steps = piece % 2 ? arcSteps : 1;
    for (let i = 1; i <= steps; i++) {
      const at = piece + i / steps, [x, y] = pointAt(box, at), [px, py] = pointAt(box, stops.at(-1)[1]);
      stops.push([stops.at(-1)[0] + Math.hypot(x - px, y - py), at]);
    }
  }
  return {
    length: stops.at(-1)[0],
    place(distance) {
      const i = Math.max(1, stops.findIndex(([d]) => d >= distance)), [d0, a0] = stops[i - 1], [d1, a1] = stops[i] ?? stops.at(-1);
      return a0 + (d1 > d0 ? ((distance - d0) / (d1 - d0)) * (a1 - a0) : 0);
    },
  };
}

/** Chromium's gap: the one nearest `gap` that lets a line end with a dash, or a loop close evenly. */
function bestGap(length, dash, gap, closed) {
  const fewer = Math.floor((closed ? length : length + gap) / (dash + gap)), gaps = closed ? fewer : fewer - 1;
  const wide = (length - fewer * dash) / gaps, tight = (length - (fewer + 1) * dash) / (gaps + 1);
  return tight <= 0 || Math.abs(wide - gap) < Math.abs(tight - gap) ? wide : tight;
}
const roundDots = ({ style, width }) => style === "dotted" && width > 3;
/** Where the dashes of a line lie along it, or the centers of its round dots. The lengths are Chromium's. */
function pattern(line, length, closed) {
  const { width, style } = line;
  if (roundDots(line)) {
    if (length <= 2 * width) return [[closed ? 0 : width / 2]];
    const step = bestGap(length, width, width, closed) + width - 0.01;
    return Array.from({ length: Math.max(1, Math.round((closed ? length : length - width) / step) + (closed ? 0 : 1)) }, (_, i) => [i * step + (closed ? 0 : width / 2)]);
  }
  let dash = width * (style === "dotted" ? 1 : width >= 3 ? 2 : 3), gap = width * (style === "dotted" || width >= 3 ? 1 : 2);
  if (!closed && length <= 2 * dash) return [[0, length]];
  if (!closed && length <= 2 * dash + gap) {
    const scale = length / (2 * dash + gap);
    dash *= scale;
    gap *= scale;
  } else gap = bestGap(length, dash, gap, closed);
  const out = [];
  for (let at = 0; at < length - 0.01; at += dash + gap) out.push([at, Math.min(length, at + dash)]);
  return out;
}
const dot = (x, y, r) => `M${round(x - r)} ${round(y)}a${round(r)} ${round(r)} 0 1 0 ${round(2 * r)} 0a${round(r)} ${round(r)} 0 1 0 ${round(-2 * r)} 0Z`;

/** The part of a polygon where `keep`, a signed distance, is not negative. */
function cut(points, keep) {
  return points.flatMap((p, i) => {
    const q = points[(i + 1) % points.length], a = keep(p), b = keep(q);
    const crossing = a * b < 0 ? [[p[0] + ((q[0] - p[0]) * a) / (a - b), p[1] + ((q[1] - p[1]) * a) / (a - b)]] : [];
    return a >= 0 ? [p, ...crossing] : crossing;
  });
}

/** A dashed or dotted side with square inner corners: a line of its own, corners included. */
function straightDashes(outer, sides, i) {
  const line = sides[i], { width } = line, length = i % 2 ? outer.height : outer.width;
  const { x, y, width: w, height: h } = outer;
  const place = ([u, v]) => [[x + u, y + v], [x + w - v, y + u], [x + w - u, y + h - v], [x + v, y + h - u]][i];
  // Sides that look alike share a corner; others split it on the diagonal.
  const splits = (other) => other.width > 0 && (other.style !== line.style || other.color !== line.color) ? other.width / width : null;
  const before = splits(sides[(i + 3) % 4]), after = splits(sides[(i + 1) % 4]);
  return pattern(line, length, false).map(([from, to]) => {
    if (to === undefined) return dot(...place([from, width / 2]), width / 2);
    let points = [[from, 0], [to, 0], [to, width], [from, width]];
    if (before !== null) points = cut(points, ([u, v]) => u - v * before);
    if (after !== null) points = cut(points, ([u, v]) => length - u - v * after);
    const [starts, ends] = [i, (i + 1) % 4].map((corner) => outer.corners[corner]).map(([h, v]) => (i % 2 ? [v, h] : [h, v]));
    const drawn = points.flatMap(([u, v]) => {
      // Only the outer edge of such a corner can be round, over less than the line's width.
      if (v === 0 && u === 0 && starts[0]) return before === null ? [[0, starts[1]], [starts[0], 0, starts]] : [[starts[0] * 0.3, starts[1] * 0.3], [starts[0], 0, starts]];
      if (v === 0 && u === length && ends[0]) return after === null ? [[length - ends[0], 0], [length, ends[1], ends]] : [[length - ends[0], 0], [length - ends[0] * 0.3, ends[1] * 0.3, ends]];
      return [[u, v]];
    });
    return drawn.map(([u, v, radii], n) => (radii ? `A${(i % 2 ? [radii[1], radii[0]] : radii).map(round).join(" ")} 0 0 1 ` : n ? "L" : "M") + place([u, v]).map(round).join(" ")).join("") + (drawn.length ? "Z" : "");
  }).join("");
}

const lightness = (channels) => channels.map((n) => n / 255).map((n) => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4))
  .reduce((sum, n, i) => sum + n * [0.2126, 0.7152, 0.0722][i], 0);
const [nearBlack, nearWhite] = [32, 235].map((n) => lightness([n, n, n]));
/** The shade browsers give the lit and the dark sides of a bevelled line: a step of 84 either way, or two lighter ones near black. */
function shade({ color, rgba }, dark) {
  if (!rgba) return color;
  const channels = rgba.slice(0, 3), light = lightness(channels), top = Math.max(...channels);
  const step = light <= nearBlack ? (dark ? 84 : 168) : dark ? -84 : light > nearWhite ? 0 : 84;
  const moved = channels.map((n) => (top ? (n * Math.min(255, Math.max(0, top + step))) / top : step));
  return "#" + [...moved, ...(rgba[3] < 1 ? [rgba[3] * 255] : [])].map((n) => Math.round(n).toString(16).padStart(2, "0")).join("");
}

/** A side's color at its outer edge: the top and left of a bevel are its dark ones, or its lit ones when raised. */
function edgeColor(side, i) {
  if (!["inset", "outset", "groove", "ridge"].includes(side.style)) return side.color;
  return shade(side, (i % 3 === 0) === ["inset", "groove"].includes(side.style));
}

const inward = (sides, part) => sides.map((side) => part(side.width));
const opaque = (side) => side.rgba?.[3] === 1;

/** What the lines around `outer` draw, as filled paths to lay over each other in order. */
function linePaths(outer, sides) {
  const widths = inward(sides, (w) => w), inner = inset(outer, widths), curved = outer.corners.some(([h]) => h);
  const [first] = sides;
  if (sides.every((s) => s.width > 0 && s.style === "solid" && s.color === first.color))
    return [{ d: ring(outer, inner), fill: first.color, "fill-rule": "evenodd" }];
  const under = new Map(), over = new Map();
  // Opaque sides of several colors lie on a whole ring in the last one's, or the ground would show where they meet.
  const base = sides.every((side) => side.width > 0 && opaque(side) && !seeThrough.has(side.style)) ? edgeColor(sides[2], 2) : null;
  const add = (to, color, d) => d && !(to === under && color === base) && to.set(color, (to.get(color) ?? "") + d);
  const boxAt = (part) => inset(outer, inward(sides, part));
  sides.forEach((side, i) => {
    if (!side.width) return;
    const { style, color } = side;
    const range = (box) => [join(box, outer, widths, (i + 3) % 4) - (i ? 0 : 8), join(box, outer, widths, i)];
    const between = (a, b) => band(a, b, range(a), range(b));
    if (["solid", "inset", "outset"].includes(style)) add(under, edgeColor(side, i), between(outer, inner));
    else if (style === "double") {
      const third = (w) => Math.round(w / 3);
      add(under, color, between(outer, boxAt(third)) + between(boxAt((w) => w - third(w)), inner));
    } else if (style === "groove" || style === "ridge") {
      const half = boxAt((w) => (curved ? Math.floor(w / 2) : Math.ceil(w / 2)));
      // The second shade goes over the first, which leaves no seam between them. See-through ones would mix.
      add(under, edgeColor(side, i), between(outer, opaque(side) ? inner : half));
      add(opaque(side) ? over : under, shade(side, (i % 3 === 0) !== (style === "groove")), between(half, inner));
    } else if (!inner.corners[i][0] && !inner.corners[(i + 1) % 4][0]) add(under, color, straightDashes(outer, sides, i));
    else {
      const [from, to] = range(outer), dots = roundDots(side);
      const middle = boxAt((w) => w / 2), path = measured(middle);
      for (const [start, end] of pattern(side, path.length, true)) {
        const a = path.place(start), b = dots ? a : path.place(end);
        // The last side ends in the first corner, eight places on.
        for (const turn of [-8, 0]) {
          const s = Math.max(from, a + turn), e = Math.min(to, b + turn);
          if (dots ? a + turn >= from && a + turn < to : e > s) {
            if (dots) {
              const [x, y] = pointAt(middle, a), [ox, oy] = pointAt(outer, beside(middle, outer, a)), [ix, iy] = pointAt(inner, beside(middle, inner, a));
              add(under, color, dot(x, y, Math.min(side.width, Math.hypot(ox - ix, oy - iy)) / 2));
            } else add(under, color, band(outer, inner, [s, e], [beside(outer, inner, s), beside(outer, inner, e)]));
          }
        }
      }
    }
  });
  return [
    ...(base ? [{ d: ring(outer, inner), fill: base, "fill-rule": "evenodd" }] : []),
    ...[under, over].flatMap((paths) => Array.from(paths, ([fill, d]) => ({ d, fill }))),
  ];
}

/** A box as an SVG shape. */
function shape(box) {
  const [[h, v]] = box.corners;
  if (!box.corners.every(([a, b]) => Math.abs(a - h) < 1e-3 && Math.abs(b - h) < 1e-3 && Math.abs(v - h) < 1e-3)) return ["path", { d: outlineOfBox(box) }];
  const at = Object.fromEntries(["x", "y"].filter((k) => round(box[k])).map((k) => [k, round(box[k])]));
  return ["rect", { ...at, width: round(box.width), height: round(box.height), ...(round(h) && { rx: round(h) }) }];
}

/**
 * The same lines as one stroked shape, where a centered stroke draws them. An odd width would put the
 * shape on half a pixel, where an SVG import places a layer and Chromium then blurs a 1px line.
 */
function pen(outer, sides) {
  const [{ width, style, color }] = sides;
  if (style !== "solid" || width % 2 || !sides.every((s) => s.width === width && s.style === style && s.color === color)) return null;
  if (!outer.corners.every(([h, v]) => Math.abs(h - v) < 1e-3 && (!h || h > width / 2))) return null;
  return [inset(outer, Array(4).fill(width / 2)), { stroke: color, "stroke-width": width }];
}

const dashed = (side) => side.width > 0 && ["dashed", "dotted"].includes(side.style);
const painted = (sides) => sides.some((side) => side.width > 0 && side.rgba?.[3] !== 0);

/** Every line as `[tag, attributes]`, bottom first. */
function lines(outer, sides) {
  if (!painted(sides)) return [];
  const stroked = pen(outer, sides);
  if (!stroked) return linePaths(outer, sides).map((path) => ["path", path]);
  const [tag, attributes] = shape(stroked[0]);
  return [[tag, { ...attributes, fill: "none", ...stroked[1] }]];
}

// Too thin to show their parts, these are drawn whole.
function plain(side) {
  const { style, width } = side;
  const whole = style === "auto" || (style === "double" && width < 3) || (["groove", "ridge"].includes(style) && width < 2);
  return whole ? { ...side, style: "solid" } : side;
}

/**
 * How to draw a layer's box with its border and outline, or null where it shows neither.
 * `padding` is the box inside the border, and `fillOn` the box its fill covers.
 */
export function strokePlan(strokes, { width, height }) {
  const sides = strokes.sides.map(plain), outline = strokes.outline && plain(strokes.outline);
  if (!sides.some((side) => side.width) && !outline?.width) return null;
  const outer = rounded(0, 0, width, height, strokes.corners);
  const padding = inset(outer, inward(sides, (w) => w));
  const bordered = sides.some((side) => side.width);
  // An opaque border hides the fill's own edge, so the fill stops under it and never shows past a corner.
  const half = inset(outer, inward(sides, (w) => Math.floor(w / 2)));
  // Under 1px there is no room to stop in, except in the corners.
  const under = rounded(half.x, half.y, half.width, half.height, half.corners.map(([h, v], i) => {
    const thin = Math.min(sides[(i + 3) % 4].width, sides[i].width);
    return h && thin < 2 ? [h + 1.2 * thin, v + 1.2 * thin] : [h, v];
  }));
  const hides = sides.every((side) => !side.width || (opaque(side) && !seeThrough.has(side.style)));
  const plan = {
    padding, hides, bordered,
    fillOn: hides ? under : outer,
    border: lines(outer, sides),
    stroke: null,
    outline: [],
    reaches: painted(sides) ? [outer] : [],
    dashed: [...sides, ...(outline ? [outline] : [])].some(dashed),
    uneven: outer.corners.some(([h]) => h) && sides.some(dashed) && new Set(sides.map((side) => side.width).filter(Boolean)).size > 1,
    automatic: strokes.outline?.style === "auto" && strokes.outline.width > 0,
  };
  const stroked = hides && bordered && pen(outer, sides);
  // One shape holds both, so importing it again gives one layer.
  if (stroked) Object.assign(plan, { stroke: stroked[1], border: [], fillOn: stroked[0] });
  if (outline?.width) {
    const out = outline.offset + outline.width;
    // Moved in too far, an outline closes on itself and stays two lines thick.
    const by = [height, width, height, width].map((size) => -Math.max(out, outline.width - size / 2));
    const around = inset(outer, by);
    plan.closed = outline.width - Math.min(width, height) / 2 > out;
    plan.outline = lines(around, Array(4).fill(outline));
    if (plan.outline.length) plan.reaches.push(around);
  }
  return plan;
}

export { shape as boxShape, ring as ringPath };
