/**
 * Turns a canvas from before Design into the file Carbon's canvas editor opens. Runs in the server's
 * script engine, from `canvas_convert.generated.js`: after a change here, run
 * `node scripts/bundle-canvas-convert.mjs`.
 */
import {
  boardLayerStyle, codeStyle, degrees, openDocument, pathFill, percent, resolve, segments, spanStyle, usesFlow, vectorShadowFilter,
  type Layer, type Page, type Token,
} from "./legacy.js";

type Styles = Record<string, string>;
type Node = { kind: "text"; id: string; parentId: string; order: number; text: string } | {
  kind: "element"; id: string; parentId: string | null; order: number;
  namespace: "html" | "svg"; tag: string; attributes: Styles; styles: Styles;
};

const INK = "#168bf0";
const kebab = (key: string) => key.startsWith("--") ? key : key.replace(/^Webkit/, "-webkit").replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
const seeThrough = "-webkit-cross-fade(linear-gradient(transparent, transparent), ";

/** `raw` is the old file; the answer is the new one, with its pictures under `assets`. */
export function convert(raw: string) {
  const { doc } = openDocument(raw);
  const nodes: Record<string, Node> = {}, roots: string[] = [];
  const assets: Record<string, { name: string; type: string; data: string }> = {}, kept = new Map<string, string>();
  const layerStates: Record<string, { locked: boolean; hidden: boolean }> = {};
  let serial = 0;
  const fresh = (kind: string) => `${kind}_c${(serial++).toString(36)}`;

  const names = new Map<string, string>(), used = new Set<string>();
  for (const token of doc.tokens) {
    const base = "--" + (token.name.replace(/^--/, "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "token");
    let name = base;
    for (let i = 2; used.has(name); i++) name = base + "-" + i;
    used.add(name);
    names.set(token.id, name);
  }
  const tokens: Token[] = doc.tokens.map((token) => ({ ...token, value: `var(${names.get(token.id)})` }));

  /** An embedded picture becomes an asset, so no style holds megabytes. */
  function asset(url: string, name: string) {
    let id = kept.get(url);
    if (!id) {
      id = `asset_c${kept.size.toString(36)}`;
      kept.set(url, id);
      const comma = url.indexOf(",");
      assets[id] = { name, type: url.slice(5, url.indexOf(";")), data: url.slice(comma + 1) };
    }
    return "/api/asset/" + id;
  }
  // By hand, since a pattern over megabytes runs the server's script engine out of memory.
  function lifted(value: string, name: string) {
    let out = "", from = 0;
    for (let at; (at = value.indexOf("data:image/", from)) >= 0;) {
      const ends = ['"', "'", ")"].map((end) => value.indexOf(end, at)).filter((end) => end >= 0), end = ends.length ? Math.min(...ends) : value.length;
      out += value.slice(from, at) + asset(value.slice(at, end), name);
      from = end;
    }
    return out + value.slice(from);
  }

  function css(style: object, name: string) {
    const out: Styles = {};
    for (const [key, value] of Object.entries(style)) {
      if (value === undefined || value === null || value === "") continue;
      const text = typeof value === "number" && ["left", "top"].includes(key) ? value + "px" : String(value);
      out[kebab(key)] = lifted(text, name);
    }
    return out;
  }
  function add(node: Omit<Extract<Node, { kind: "element" }>, "kind" | "namespace"> & { namespace?: "svg" }) {
    nodes[node.id] = { kind: "element", ...node, namespace: node.namespace ?? "html" };
    if (!node.parentId) roots.push(node.id);
    return node.id;
  }
  function words(parentId: string, order: number, text: string) {
    const id = fresh("text");
    nodes[id] = { kind: "text", id, parentId, order, text };
  }

  const children = new Map<string, Layer[]>();
  for (const layer of doc.elements) {
    const key = layer.parent ?? "page:" + layer.page;
    const list = children.get(key);
    if (list) list.push(layer);
    else children.set(key, [layer]);
  }

  /** The shape as inline SVG, with its box and shadow as CSS on it. Fills and strokes are stored front first. */
  function vector(layer: Layer, parentId: string | null, order: number, attributes: Styles, style: object) {
    const path = layer.path!, { width, height } = path, filled = pathFill(path);
    const filter = [vectorShadowFilter(layer, tokens), (style as { filter?: string }).filter].filter(Boolean).join(" ");
    add({
      id: layer.id, parentId, order, namespace: "svg", tag: "svg",
      attributes: { ...attributes, viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: "none", overflow: "visible" },
      styles: css({ ...style, filter }, layer.name),
    });
    let at = 0;
    const part = (parent: string, tag: string, fields: Record<string, string | number | undefined>) => {
      const given = Object.entries(fields).filter(([, value]) => value !== undefined && value !== "");
      return add({
        id: fresh("svg"), parentId: parent, order: at++, namespace: "svg", tag, styles: {},
        attributes: Object.fromEntries(given.map(([key, value]) => [key, String(value)])),
      });
    };
    const painted = (kind: string) => layer.effects.filter((e) => e.enabled && e.kind === kind).reverse().map((effect) => ({
      stops: effect.stops ?? [], f: Object.fromEntries(Object.entries(effect.fields).map(([k, v]) => [k, resolve(v, tokens)])) as Styles,
    }));
    for (const { f, stops } of painted("Fill")) {
      if (!filled.d) break;
      let paint = f.color;
      const id = fresh("paint");
      if (f.type === "Image") {
        if (!f.image?.startsWith("data:image/")) continue;
        const pattern = part(part(layer.id, "defs", {}), "pattern", { id, patternUnits: "userSpaceOnUse", width, height });
        const fit = f.fit === "100% 100%" ? "none" : f.fit === "cover" ? "xMidYMid slice" : "xMidYMid meet";
        part(pattern, "image", { href: asset(f.image, layer.name), width, height, preserveAspectRatio: fit });
        paint = `url(#${id})`;
      } else if (f.type === "Linear" || f.type === "Radial") {
        const angle = (degrees(f.angle) * Math.PI) / 180, dx = Math.sin(angle), dy = -Math.cos(angle);
        const length = Math.abs(dx) * width + Math.abs(dy) * height;
        const gradient = part(part(layer.id, "defs", {}), f.type === "Linear" ? "linearGradient" : "radialGradient", f.type === "Radial" ? { id } : {
          id, gradientUnits: "userSpaceOnUse", x1: (width - length * dx) / 2, y1: (height - length * dy) / 2, x2: (width + length * dx) / 2, y2: (height + length * dy) / 2,
        });
        for (const [offset, color] of [[f.startAt || "0%", f.color], ...stops.map((s) => [s.at, resolve(s.color, tokens)]), [f.endAt || "100%", f.end]])
          part(gradient, "stop", { offset, "stop-color": color });
        paint = `url(#${id})`;
      }
      part(layer.id, "path", { d: filled.d, fill: paint, "fill-opacity": Number.parseFloat(percent(f.opacity || "100%")) / 100, "fill-rule": filled.rule });
    }
    for (const { f: s } of painted("Stroke")) {
      part(layer.id, "path", {
        d: path.d, fill: "none", stroke: s.color, "stroke-width": s.width, "stroke-linecap": s.cap, "stroke-linejoin": s.join, "stroke-dasharray": s.dash,
      });
    }
  }

  /** A fill with an opacity of its own was a cross-fade, which only WebKit draws. */
  function unfaded(style: Record<string, unknown>) {
    const paint = style.background;
    if (typeof paint !== "string" || !paint.startsWith(seeThrough)) return;
    const found = /^(url\("[^"]*"\)), ([\d.]+)%\)( center \/ .*)$/.exec(paint.slice(seeThrough.length));
    // More fills under it would fade too, so there the picture is drawn whole.
    if (!found) return void (style.background = paint.replace(/-webkit-cross-fade\(linear-gradient\(transparent, transparent\), (url\("[^"]*"\)), [\d.]+%\)/g, "$1"));
    return { background: found[1] + found[3], opacity: String(Number(found[2]) / 100) };
  }

  function draw(layer: Layer, parentId: string | null, order: number, inFlow: boolean) {
    let style = boardLayerStyle(layer, tokens, inFlow);
    if ("--ce-layer-radius" in style) {
      const { "--ce-layer-radius": borderRadius, ...rest } = style;
      style = { borderRadius, ...rest };
    }
    style = codeStyle(layer, tokens, style);
    const attributes: Styles = { "data-name": layer.name || layer.kind };
    const hidden = style.visibility === "hidden";
    if (hidden) delete style.visibility;
    if (layer.locked || hidden) layerStates[layer.id] = { locked: !!layer.locked, hidden };
    if (layer.kind === "Vector" && layer.path) return vector(layer, parentId, order, attributes, style);
    if (layer.kind === "Video" && layer.poster) style.background = `url("${layer.poster}") center / cover no-repeat`;
    if (typeof style.background === "string") style.background = lifted(style.background, layer.name);
    const faded = unfaded(style);
    if (faded) delete style.background;
    add({ id: layer.id, parentId, order, tag: "div", attributes, styles: css(style, layer.name) });
    if (faded) {
      const cover = { position: "absolute", inset: "0", pointerEvents: "none", borderRadius: "inherit", ...faded };
      add({ id: fresh("fill"), parentId: layer.id, order: -1, tag: "div", attributes: { "data-name": "Fill" }, styles: css(cover, layer.name) });
    }
    if (layer.kind === "Text") {
      segments(layer).forEach((part, i) => {
        if (!part.style) return words(layer.id, i, part.text);
        words(add({ id: fresh("span"), parentId: layer.id, order: i, tag: "span", attributes: {}, styles: css(spanStyle(part.style), layer.name) }), 0, part.text);
      });
    } else (children.get(layer.id) ?? []).forEach((child, i) => draw(child, layer.id, i, usesFlow(layer)));
  }

  /** The pencil's strokes over a page, as one drawing on it. */
  function ink(page: Page, parentId: string | null, order: number) {
    const strokes = page.strokes ?? [];
    if (!strokes.length) return;
    const points = strokes.flatMap((stroke) => stroke.points), [xs, ys] = [0, 1].map((axis) => points.map((p) => p[axis]));
    const smallest = (list: number[]) => list.reduce((a, b) => Math.min(a, b)), largest = (list: number[]) => list.reduce((a, b) => Math.max(a, b));
    const [x, y] = [smallest(xs) - 2, smallest(ys) - 2], [width, height] = [largest(xs) + 2 - x, largest(ys) + 2 - y];
    const id = add({
      id: fresh("ink"), parentId, order, namespace: "svg", tag: "svg",
      attributes: { "data-name": "Pencil", viewBox: `${x} ${y} ${width} ${height}`, overflow: "visible", fill: "none", stroke: INK, "stroke-width": "3", "stroke-linecap": "round", "stroke-linejoin": "round" },
      styles: { position: "absolute", left: x + "px", top: y + "px", width: width + "px", height: height + "px" },
    });
    strokes.forEach((stroke, i) => {
      // A dot is a line to itself, which a round cap draws as a circle.
      const d = "M" + (stroke.points.length > 1 ? stroke.points : [stroke.points[0], stroke.points[0]]).map((p) => p.join(" ")).join("L");
      add({ id: fresh("svg"), parentId: id, order: i, namespace: "svg", tag: "path", attributes: { d }, styles: {} });
    });
  }

  const now = Date.now(), comments: object[] = [], stageColors: Styles = {};
  doc.pages.forEach((page, n) => {
    let parent: string | null = null;
    if (n) {
      parent = "page_" + page.id;
      const styles = { position: "relative", width: "1440px", height: "900px", overflow: "visible", background: "transparent" };
      add({ id: parent, parentId: null, order: 1e6 + n, tag: "div", attributes: { "data-design-page": page.name }, styles });
    }
    if (page.background) stageColors[parent ?? "main"] = page.background;
    const layers = children.get("page:" + page.id) ?? [];
    layers.forEach((layer, i) => draw(layer, parent, i, false));
    ink(page, parent, layers.length);
    for (const pin of page.comments ?? []) {
      const said = [pin, ...(pin.replies ?? [])].filter((m) => m.text.trim());
      if (!said.length) continue;
      const when = (at?: string | null) => (at && Date.parse(at)) || now;
      const messages = said.map((m, i) => ({
        id: `${pin.id}-${i}`, author: m.author || "You", body: m.text.trim().slice(0, 2000), createdAt: when(m.timestamp), editedAt: null,
      }));
      comments.push({
        id: pin.id, anchor: JSON.stringify({ kind: "canvas", pageId: parent, at: [pin.x, pin.y] }), label: page.name,
        status: JSON.stringify(pin.status === "resolved" ? { kind: "resolved", by: "You", at: messages.at(-1)!.createdAt } : { kind: "open" }),
        markup: "[]", createdAt: messages[0].createdAt, updatedAt: messages.at(-1)!.createdAt, messages,
      });
    }
  });
  const declarations = Object.fromEntries(doc.tokens.map((token) => [names.get(token.id), token.value]));
  return {
    version: 2,
    editor: "design",
    document: {
      model: "web", schemaVersion: 3, nodes, roots,
      stylesheets: { theme: { id: "theme", name: "theme", order: 0, rules: { root: { id: "root", selector: ":root", declarations, conditions: [], order: 0 } }, ruleOrder: ["root"] } },
      stylesheetOrder: ["theme"], components: {}, instances: {},
      metadata: { createdAt: now, pageOneName: doc.pages[0]?.name, stageColors, layerStates },
    },
    comments, assets,
  };
}

/** What the server calls. */
export const run = (raw: string) => JSON.stringify(convert(raw));
