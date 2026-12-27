import { pixels, resolve, type Layer, type Token } from "../document";
import { sameSubtree } from "./layerMemo";
import { sides } from "./frameClip";
import { maxSnapshotChars, maxSnapshotElements } from "./previewRender";

export type { PreviewResolution as PreviewSize } from "./previewResolution";
export type FrameSource = { layer: Layer; width: number; height: number; revision: string };
type Tree = Map<string | null, Layer[]>;
type Index = { tree: Tree; tokens: Token[]; frames: Map<string, FrameSource> };
let serial = 0;

function sameTokens(root: Layer, tree: Tree, before: Token[], after: Token[]) {
  if (before === after) return true;
  const same = (v: string) => !v.startsWith("@") || resolve(v, before) === resolve(v, after);
  const visit = (l: Layer): boolean =>
    Object.values(l.style).every(same) && !l.runs?.some(run => !Object.values(run.style).every(same)) &&
    l.effects.every(e => Object.values(e.fields).every(same) && !e.stops?.some(stop => !same(stop.color))) &&
    (tree.get(l.id) ?? []).every(visit);
  return visit(root);
}

/** Reuse only identical, ordered subtrees. An agent can replace any descendant without touching the root. */
export function frameSources(tree: Tree, tokens: Token[], previous?: Index): Index {
  const frames = new Map<string, FrameSource>();
  for (const layer of tree.get(null) ?? []) {
    if (layer.kind !== "Frame" || layer.group || !tree.has(layer.id)) continue;
    const old = previous?.frames.get(layer.id);
    if (previous && old?.layer === layer && sameSubtree(previous.tree, tree, layer.id) && sameTokens(layer, tree, previous.tokens, tokens)) {
      frames.set(layer.id, old);
      continue;
    }
    const value = (k: string) => resolve(layer.style[k], tokens);
    const width = pixels(value("width")), height = pixels(value("height")), pad = sides(value("padding"));
    if (!(width > 0 && height > 0 && width <= 16384 && height <= 16384) || !pad || pad.l + pad.r > width || pad.t + pad.b > height) continue;
    if (value("overflow") !== "hidden" || value("visibility") === "hidden" || layer.locked) continue;
    if (layer.effects.some(e => e.enabled && e.kind !== "Fill")) continue;
    frames.set(layer.id, { layer, width, height, revision: String(++serial) });
  }
  return { tree, tokens, frames };
}

// A PNG may be animated. acTL must precede the first image data chunk.
function still(url: string) {
  if (url?.startsWith("data:image/jpeg;base64,")) return true;
  if (!url?.startsWith("data:image/png;base64,")) return false;
  const bytes = atob(url.slice(url.indexOf(",") + 1));
  if (!bytes.startsWith("\x89PNG\r\n\x1a\n")) return false;
  for (let at = 8; at + 12 <= bytes.length;) {
    const kind = bytes.slice(at + 4, at + 8);
    if (kind === "acTL") return false;
    if (kind === "IDAT") return true;
    let length = 0;
    for (let i = 0; i < 4; i++) length = length * 256 + bytes.charCodeAt(at + i);
    at += 12 + length;
  }
  return false;
}

// A nested blur needs a fully painted backdrop, including the corners.
function coversBackdrop(root: Layer, tokens: Token[]) {
  if (Object.entries(root.style).some(([k, v]) => k.endsWith("Radius") && !/^0(px)?$/.test(resolve(v, tokens)))) return false;
  const fills = root.effects.filter(e => e.enabled);
  if (fills.length !== 1) return false;
  const f = (name: string) => resolve(fills[0].fields[name], tokens);
  return f("type") === "Solid" && f("opacity") === "100%" &&
    /^(?:#(?:[a-f0-9]{3}|[a-f0-9]{6})|rgb\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*\))$/i.test(f("color"));
}

/** Exact paint identity for sharing copies within a batch. Built off the camera path, never stored in the file. */
export function previewContent({ tree, tokens }: Index, root: Layer, moving = false) {
  const rows: unknown[] = [];
  const limit = moving ? 24 : maxSnapshotElements;
  let remaining = moving ? 4096 : maxSnapshotChars;
  const dynamic = (v: string) => /(?:\d(?:[sld]?v[wh]|vmin|vmax|rem)\b|currentcolor|light-dark\(|env\()/i.test(resolve(v, tokens));
  const visit = (l: Layer): boolean => {
    if (rows.length >= limit || l.kind === "Video" || l.kind === "React") return false;
    if (moving && (l.runs?.length || l.path || l.effects.some(e => e.enabled && e.kind !== "Fill"))) return false;
    remaining -= l.text?.length ?? 0;
    if (remaining < 0) return false;
    if (Object.values(l.style).some(dynamic) || l.runs?.some(run => Object.values(run.style).some(dynamic))) return false;
    const value = (s: string) => resolve(s, tokens);
    if ((value(l.style.mixBlendMode) || "normal") !== "normal" || /auto|scroll/.test(value(l.style.overflow))) return false;
    for (const e of l.effects) {
      if (!e.enabled) continue;
      if (Object.keys(e.fields).some(k => k !== "image" && dynamic(e.fields[k])) || e.stops?.some(s => dynamic(s.color))) return false;
      if (e.kind === "Backdrop filter" && (l === root || value(e.fields.type) !== "blur" || !coversBackdrop(root, tokens))) return false;
      if (value(e.fields.type) === "Image") {
        if (moving) return false;
        const image = value(e.fields.image);
        remaining -= image?.length ?? 0;
        if (remaining < 0 || !still(image)) return false;
      }
    }
    const kids = tree.get(l.id) ?? [];
    rows.push([kids.length, l.kind, l === root ? null : [l.x, l.y], l.style, l.text, l.runs, l.path,
      l.effects.map(e => e.enabled ? [e.kind, e.fields, e.stops?.map(s => [s.color, s.at])] : null)]);
    return kids.every(visit);
  };
  // Gesture captures share only within one batch, whose frames all resolve the same tokens.
  return visit(root) ? JSON.stringify(moving ? rows : [tokens, rows]) : null;
}
