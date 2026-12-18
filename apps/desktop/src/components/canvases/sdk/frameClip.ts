import { flowDisplay, resolve, type Effect, type Layer, type Token } from "../document";

/** A length in page pixels; `0` counts, anything relative or computed does not. */
function length(value: string | undefined) {
  const m = /^(-?(?:\d+\.?\d*|\.\d+))(px)?$/.exec(value?.trim() ?? "");
  return m && (m[2] || Number(m[1]) === 0) ? Number(m[1]) : null;
}

/** Each of 1–4 space-separated lengths, as CSS's shorthand repeats them: top, right, bottom, left. */
function sides(value: string | undefined) {
  const parts = (value ?? "0").trim().split(/\s+/).map(length);
  if (parts.length > 4 || parts.some((p) => p === null)) return null;
  const [t, r = t, b = t, l = r] = parts as number[];
  return { t, r, b, l };
}

// Clip edges antialias. A child closer than this to one would share an edge pixel with the clip,
// which multiplies the two coverages there, so it keeps the clip and looks exactly the same.
// One page pixel covers every zoom at or above 1 ÷ device pixel ratio.
const MARGIN = 1;

const corners = ["borderRadius", "borderTopLeftRadius", "borderTopRightRadius", "borderBottomRightRadius", "borderBottomLeftRadius"];
// What a box child may carry and still be placed by its `x`, `y`, `width` and `height` alone.
const placed = new Set([
  "width", "height", "rotate", "opacity", "borderRadius", "mixBlendMode", "overflow", "display",
  "flexDirection", "alignItems", "justifyContent", "flexWrap", "gap", "padding", "alignContent",
  "gridTemplateColumns", "justifyItems", "fontFamily", "fontSize", "fontWeight", "fontStyle",
  "lineHeight", "letterSpacing", "textAlign", ...corners.slice(1),
]);
const flatFilters = new Set(["brightness", "contrast", "grayscale", "hue-rotate", "invert", "opacity", "saturate", "sepia"]);

type Reach = { t: number; r: number; b: number; l: number };

/** How far past its border box a layer paints, or null when that can't be read off the document. */
function reach(effects: Effect[], tokens: Token[]): (Reach & { border: number }) | null {
  const out = { t: 0, r: 0, b: 0, l: 0, border: 0 };
  for (const effect of effects) {
    if (!effect.enabled) continue;
    const f = (k: string) => resolve(effect.fields[k], tokens);
    switch (effect.kind) {
      case "Fill":
      case "Inner shadow":
      case "Backdrop filter":
        break;
      case "Border": {
        const w = length(f("width"));
        if (w === null) return null;
        out.border = Math.max(out.border, w);
        break;
      }
      case "Shadow": {
        const [x, y, blur, spread] = ["x", "y", "blur", "spread"].map((k) => length(f(k) || "0"));
        if (x === null || y === null || blur === null || spread === null) return null;
        const grow = Math.max(0, blur) + spread;
        out.t = Math.max(out.t, grow - y);
        out.b = Math.max(out.b, grow + y);
        out.l = Math.max(out.l, grow - x);
        out.r = Math.max(out.r, grow + x);
        break;
      }
      case "Outline": {
        const w = length(f("width")), offset = length(f("offset") || "0");
        if (w === null || offset === null) return null;
        const grow = Math.max(0, w + offset);
        out.t = Math.max(out.t, grow);
        out.b = Math.max(out.b, grow);
        out.l = Math.max(out.l, grow);
        out.r = Math.max(out.r, grow);
        break;
      }
      case "Filter":
        if (!flatFilters.has(f("type"))) return null;
        break;
      default:
        return null;
    }
  }
  return out;
}

/**
 * Whether a frame's `overflow: hidden` clips nothing, so the board can draw it unclipped. A
 * rounded clip is a path clip WebKit applies again to every layer under it, each tile it repaints.
 * Only a subtree of boxes placed by the document qualifies: text, vectors and media keep the clip,
 * since their ink can pass their box by an amount only layout knows.
 */
export function clipIsIdle(frame: Layer, children: Map<string | null, Layer[]>, tokens: Token[], inFlow: boolean) {
  const style = (layer: Layer, key: string) => resolve(layer.style[key], tokens);
  if (frame.kind !== "Frame" || inFlow || style(frame, "overflow") !== "hidden" || flowDisplay(style(frame, "display"))) return false;
  const width = length(style(frame, "width")), height = length(style(frame, "height"));
  // The largest corner as one circle, which only clips more than the real (inner, maybe elliptical)
  // corners. Figma import writes the shorthand and each corner's own key.
  const radii = corners.map((k) => length(style(frame, k) || "0"));
  const own = reach(frame.effects, tokens);
  if (width === null || height === null || radii.some((r) => r === null) || !own) return false;
  const radius = Math.max(...(radii as number[]));
  // Absolute children are placed from the padding box, which is also what the clip keeps.
  const right = width - 2 * own.border, bottom = height - 2 * own.border;
  const inside = (l: number, t: number, rr: number, b: number) => {
    if (l < MARGIN || t < MARGIN || rr > right - MARGIN || b > bottom - MARGIN) return false;
    // Within a corner's square, the box's own corner is its point farthest from the arc's centre.
    const corner = (x: number, y: number, cx: number, cy: number) => Math.hypot(x - cx, y - cy) <= radius - MARGIN;
    const r = radius;
    if (l < r && t < r && !corner(l, t, r, r)) return false;
    if (rr > right - r && t < r && !corner(rr, t, right - r, r)) return false;
    if (l < r && b > bottom - r && !corner(l, b, r, bottom - r)) return false;
    if (rr > right - r && b > bottom - r && !corner(rr, b, right - r, bottom - r)) return false;
    return true;
  };
  const fits = (layer: Layer, ox: number, oy: number): boolean => {
    if (layer.kind !== "Frame" && layer.kind !== "Rectangle") return false;
    if (Object.keys(layer.style).some((k) => !placed.has(k))) return false;
    if ((degreesOf(style(layer, "rotate")) ?? 1) % 360 !== 0) return false;
    const w = length(style(layer, "width")), h = length(style(layer, "height"));
    const pad = sides(style(layer, "padding"));
    const paint = reach(layer.effects, tokens);
    if (w === null || h === null || !pad || !paint) return false;
    // Border-box sizing grows a box whose padding and border outgrow it.
    if (pad.l + pad.r + 2 * paint.border > w || pad.t + pad.b + 2 * paint.border > h) return false;
    const x = ox + layer.x, y = oy + layer.y;
    if (!inside(x - paint.l, y - paint.t, x + w + paint.r, y + h + paint.b)) return false;
    const kids = children.get(layer.id) ?? [];
    // A clipping child bounds everything under it to its own box.
    if (!kids.length || style(layer, "overflow") === "hidden") return true;
    if (flowDisplay(style(layer, "display"))) return false;
    return kids.every((kid) => fits(kid, x + paint.border, y + paint.border));
  };
  return (children.get(frame.id) ?? []).every((child) => fits(child, 0, 0));
}

function degreesOf(value: string | undefined) {
  const m = /^(-?(?:\d+\.?\d*|\.\d+))(deg)?$/.exec(value?.trim() || "0");
  return m ? Number(m[1]) : null;
}
