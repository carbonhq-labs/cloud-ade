import { flowDisplay, resolve, type Effect, type Layer, type Token } from "../document";

/** A length in page pixels; `0` counts, anything relative or computed does not. */
function length(value: string | undefined) {
  const m = /^(-?(?:\d+\.?\d*|\.\d+))(px)?$/.exec(value?.trim() ?? "");
  return m && (m[2] || Number(m[1]) === 0) ? Number(m[1]) : null;
}

/** Each of 1–4 space-separated lengths, as CSS's shorthand repeats them: top, right, bottom, left. */
export function sides(value: string | undefined) {
  const parts = (value ?? "0").trim().split(/\s+/).map(length);
  if (parts.length > 4 || parts.some((p) => p === null)) return null;
  const [t, r = t, b = t, l = r] = parts as number[];
  return { t, r, b, l };
}

const corners = ["borderRadius", "borderTopLeftRadius", "borderTopRightRadius", "borderBottomRightRadius", "borderBottomLeftRadius"];
// What a box child may carry and still be placed by its `x`, `y`, `width` and `height` alone.
const placed = new Set([
  "width", "height", "rotate", "opacity", "borderRadius", "mixBlendMode", "overflow", "display",
  "flexDirection", "alignItems", "justifyContent", "flexWrap", "gap", "padding", "alignContent",
  "gridTemplateColumns", "justifyItems", "fontFamily", "fontSize", "fontWeight", "fontStyle",
  "lineHeight", "letterSpacing", "textAlign", ...corners.slice(1),
]);
const flatFilters = new Set(["brightness", "contrast", "grayscale", "hue-rotate", "invert", "opacity", "saturate", "sepia"]);

export type Sides = { t: number; r: number; b: number; l: number };

/** Each side's border width as the board draws it: the first enabled Border naming that side wins. */
export function borders(effects: Effect[], tokens: Token[]): Sides | null {
  const out: Partial<Sides> = {};
  for (const effect of effects) {
    if (!effect.enabled || effect.kind !== "Border") continue;
    const f = (k: string) => resolve(effect.fields[k], tokens);
    const width = ["none", "hidden"].includes(f("style")) ? 0 : length(f("width"));
    if (width === null) return null;
    const named = f("sides");
    for (const [key, side] of [["t", "Top"], ["r", "Right"], ["b", "Bottom"], ["l", "Left"]] as const)
      if (!named || named === "All" || named === side) out[key] ??= width;
  }
  return { t: out.t ?? 0, r: out.r ?? 0, b: out.b ?? 0, l: out.l ?? 0 };
}

/** How far past its border box a layer paints, or null when that can't be read off the document. */
function reach(effects: Effect[], tokens: Token[]): Sides | null {
  const out = { t: 0, r: 0, b: 0, l: 0 };
  for (const effect of effects) {
    if (!effect.enabled) continue;
    const f = (k: string) => resolve(effect.fields[k], tokens);
    switch (effect.kind) {
      case "Fill":
      case "Inner shadow":
      case "Backdrop filter":
      case "Border":
        break;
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

// WebKit clips a frame's own border, outline, inset shadow and image fill to its overflow clip
// too, which changes their antialiased edge wherever the frame sits off whole device pixels.
const clippedOwnPaint = (e: Effect) => e.enabled && (["Border", "Outline", "Inner shadow"].includes(e.kind) || (e.kind === "Fill" && e.fields.type === "Image"));

const MAX_SLACK = 64;

/**
 * How much room a frame's `overflow: hidden` clip leaves around everything under it, in page
 * pixels rounded down to a power of two up to 64, or 0 when it may cut something and must stay.
 * The board draws a frame with room unclipped wherever a device pixel is no larger than that room
 * (`clipNeed`): a rounded clip is a path clip WebKit applies again to every layer under it, each
 * tile it repaints. Only a subtree of boxes placed by the document qualifies: text, vectors and
 * media keep the clip, since their ink can pass their box by an amount only layout knows.
 */
export function idleClipSlack(frame: Layer, children: Map<string | null, Layer[]>, tokens: Token[], inFlow: boolean): number {
  const style = (layer: Layer, key: string) => resolve(layer.style[key], tokens);
  if (frame.kind !== "Frame" || inFlow || style(frame, "overflow") !== "hidden" || flowDisplay(style(frame, "display"))) return 0;
  if (frame.effects.some(clippedOwnPaint) || !reach(frame.effects, tokens)) return 0;
  const right = length(style(frame, "width")), bottom = length(style(frame, "height"));
  // The largest corner as one circle, which only clips more than the real (maybe elliptical)
  // corners. Figma import writes the shorthand and each corner's own key.
  const radii = corners.map((k) => length(style(frame, k) || "0"));
  if (right === null || bottom === null || radii.some((r) => r === null)) return 0;
  const r = Math.max(0, ...(radii as number[]));
  let slack = Infinity;
  // With no border of its own, the frame's padding box, which places absolute children and is
  // what the clip keeps, is its whole box.
  const room = (l: number, t: number, rr: number, b: number) => {
    slack = Math.min(slack, l, t, right - rr, bottom - b);
    // Within a corner's square the box's own corner is its point nearest the arc. A device pixel
    // there spans up to √2 of distance from the arc, so the room counts in those.
    const arc = (x: number, y: number, cx: number, cy: number) => (slack = Math.min(slack, (r - Math.hypot(x - cx, y - cy)) / Math.SQRT2));
    if (l < r && t < r) arc(l, t, r, r);
    if (rr > right - r && t < r) arc(rr, t, right - r, r);
    if (l < r && b > bottom - r) arc(l, b, r, bottom - r);
    if (rr > right - r && b > bottom - r) arc(rr, b, right - r, bottom - r);
  };
  const fits = (layer: Layer, ox: number, oy: number): boolean => {
    if (layer.kind !== "Frame" && layer.kind !== "Rectangle") return false;
    if (Object.keys(layer.style).some((k) => !placed.has(k))) return false;
    if ((degreesOf(style(layer, "rotate")) ?? 1) % 360 !== 0) return false;
    const w = length(style(layer, "width")), h = length(style(layer, "height"));
    const pad = sides(style(layer, "padding"));
    const paint = reach(layer.effects, tokens), border = borders(layer.effects, tokens);
    if (w === null || h === null || !pad || !paint || !border) return false;
    // Border-box sizing grows a box whose padding and border outgrow it.
    if (pad.l + pad.r + border.l + border.r > w || pad.t + pad.b + border.t + border.b > h) return false;
    const x = ox + layer.x, y = oy + layer.y;
    room(x - paint.l, y - paint.t, x + w + paint.r, y + h + paint.b);
    if (slack < 1) return false;
    const kids = children.get(layer.id) ?? [];
    // A clipping child bounds everything under it to its own box.
    if (!kids.length || style(layer, "overflow") === "hidden") return true;
    if (flowDisplay(style(layer, "display"))) return false;
    // Absolute children are placed from the padding box, inside each side's border.
    return kids.every((kid) => fits(kid, x + border.l, y + border.t));
  };
  if (!(children.get(frame.id) ?? []).every((child) => fits(child, 0, 0))) return 0;
  let bucket = 1;
  while (bucket * 2 <= Math.min(slack, MAX_SLACK)) bucket *= 2;
  return bucket;
}

/** The `data-idle-clip` value for a slack: each room it has, so CSS can match one with `~=`. */
export function slackAttribute(slack: number) {
  if (!slack) return undefined;
  const rooms: number[] = [];
  for (let n = 1; n <= slack; n *= 2) rooms.push(n);
  return rooms.join(" ");
}

/**
 * The room a frame needs to be drawn unclipped when its layers are painted at `scale` device
 * pixels per page pixel: one device pixel, as a power of two of page pixels. Undefined where one
 * page pixel, which every idle frame has, is enough. Set as `data-clip-need` above the layers.
 */
export function clipNeed(scale: number) {
  if (!(scale > 0)) return "all";
  let need = 1;
  while (need * scale < 1) need *= 2;
  if (need === 1) return undefined;
  return need > MAX_SLACK ? "all" : String(need);
}

function degreesOf(value: string | undefined) {
  if (value?.trim() === "none") return 0;
  const m = /^(-?(?:\d+\.?\d*|\.\d+))(deg)?$/.exec(value?.trim() || "0");
  return m ? Number(m[1]) : null;
}
