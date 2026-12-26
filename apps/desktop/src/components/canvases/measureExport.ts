import { segments, spanStyle } from "./textRuns.js";
import { boardLayerStyle, resolve, usesFlow, type Document, type Effect, type Layer } from "./document";
import { toHex } from "./paintColor";
import type { ExportBox } from "./svgExport.js";
import { borderOf, outlineOf, type LayerStrokes } from "./svgStrokes.js";

export function canvasBoardMetrics(board: Element | null | undefined) {
  const css = board && getComputedStyle(board);
  return {
    viewportSize: [window.innerWidth, window.innerHeight],
    boardSize: board && [board.clientWidth, board.clientHeight],
    boardFont: css && [css.fontStyle, css.fontWeight, css.fontSize + "/" + css.lineHeight, css.fontFamily].join(" "),
  };
}

// Lay the saved hierarchy out as the board does, at 1:1. The visible board may be zoomed, culled or showing an agent preview.
export function measureExport(doc: Document, selected: Layer | Layer[], board: HTMLElement, origin: "border" | "padding" = "border", inspect?: (nodes: Map<string, HTMLElement>) => void, intrinsicStyle?: (layer: Layer) => Partial<CSSStyleDeclaration> | undefined) {
  const layers = new Map(doc.elements.map((layer) => [layer.id, layer]));
  const children = new Map<string, Layer[]>();
  for (const layer of doc.elements) {
    if (!layer.parent) continue;
    const siblings = children.get(layer.parent);
    if (siblings) siblings.push(layer);
    else children.set(layer.parent, [layer]);
  }
  const roots = new Set<Layer>();
  for (let root of Array.isArray(selected) ? selected : [selected]) {
    while (root.parent) root = layers.get(root.parent)!;
    roots.add(root);
  }

  const host = document.createElement("div");
  Object.assign(host.style, {
    position: "absolute",
    inset: "0",
    visibility: "hidden",
    pointerEvents: "none",
    width: board.clientWidth + "px",
    height: board.clientHeight + "px",
    contain: "strict",
  });
  host.inert = true;
  // The board draws a page in a box of no size, so a page-level layer that hugs gets no room there.
  const page = host.appendChild(document.createElement("div"));
  Object.assign(page.style, { position: "absolute", left: "0", top: "0" });
  const nodes = new Map<string, HTMLElement>();
  function append(layer: Layer, parent: HTMLElement, inFlow: boolean) {
    const node = document.createElement("div");
    // The old text paint: `layer styles` reports these nodes' computed styles as it always has.
    const style = boardLayerStyle(layer, doc.tokens, inFlow, true);
    node.style.borderRadius = "var(--ce-layer-radius, 0px)";
    node.style.setProperty("--ce-layer-radius", String(Reflect.get(style, "--ce-layer-radius") ?? "0px"));
    Object.assign(node.style, style, intrinsicStyle?.(layer), {
      left: inFlow ? "" : layer.x + "px",
      top: inFlow ? "" : layer.y + "px",
      rotate: "none",
      scale: "none",
    });
    if (layer.kind === "Text") {
      // As the board's own text: at least a character wide, and with the empty line a trailing break makes.
      const text = node.appendChild(document.createElement("span"));
      Object.assign(text.style, { display: "block", minWidth: "1ch" });
      // Its unstyled parts are spans too, since WebKit can break a line elsewhere between a span and bare text.
      if (!layer.runs?.length) text.append(layer.text);
      else for (const part of segments(layer)) {
        const span = document.createElement("span");
        Object.assign(span.style, spanStyle(part.style));
        span.textContent = part.text;
        text.append(span);
      }
      if (layer.text.endsWith("\n")) text.append(document.createElement("br"));
    }
    parent.append(node);
    nodes.set(layer.id, node);
    for (const child of children.get(layer.id) ?? []) append(child, node, usesFlow(layer));
  }
  for (const root of roots) append(root, page, false);
  board.append(host);
  try {
    const boxes = new Map<string, ExportBox & { innerWidth: number; innerHeight: number }>();
    const rects = new Map(Array.from(nodes, ([id, el]) => [id, el.getBoundingClientRect()]));
    for (const [id, rect] of rects) {
      const layer = layers.get(id)!;
      const parent = layer.parent && rects.get(layer.parent);
      const paddingOrigin = origin === "padding" && layer.parent ? nodes.get(layer.parent) : null;
      const node = nodes.get(id)!;
      boxes.set(id, {
        innerWidth: node.clientWidth,
        innerHeight: node.clientHeight,
        x: parent ? rect.x - parent.x - (paddingOrigin?.clientLeft ?? 0) : 0,
        y: parent ? rect.y - parent.y - (paddingOrigin?.clientTop ?? 0) : 0,
        width: rect.width,
        height: rect.height,
      });
    }
    if (inspect) {
      host.style.visibility = "visible";
      host.style.pointerEvents = "auto";
      for (const [id, node] of nodes) {
        const style = boardLayerStyle(layers.get(id)!, doc.tokens, false);
        node.style.rotate = String(style.rotate ?? "");
        node.style.scale = String(style.scale ?? "");
      }
      inspect(nodes);
    }
    return boxes;
  } finally {
    host.remove();
  }
}

/**
 * Gives the page under a copy's one root the board's room where that changes nothing, since
 * `layer styles` has always read `right` and `bottom` off the board.
 */
export function giveRoom(nodes: Map<string, HTMLElement>) {
  const [root] = nodes.values(), page = root.parentElement!;
  const look = () => getComputedStyle(root).padding + Array.from(nodes.values(), (node) => Object.values(node.getBoundingClientRect().toJSON())).join();
  const drawn = look();
  Object.assign(page.style, { width: "100%", height: "100%" });
  if (look() !== drawn) Object.assign(page.style, { width: "", height: "" });
}

const FAR = 9999;

/**
 * Puts each word of a text in a node of its own where changing case can change its length. WebKit
 * counts characters as drawn, so an ß drawn as SS puts every later one in its node off by one.
 */
function splitWords(node: HTMLElement) {
  const walk = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  for (let text = walk.nextNode() as Text | null; text; text = walk.nextNode() as Text | null) {
    if (getComputedStyle(text.parentElement!).textTransform === "none") continue;
    if (![...text.data].some((c) => c.toUpperCase().length !== c.length || c.toLowerCase().length !== c.length)) continue;
    const next = /\s(?=\S)/.exec(text.data);
    if (next) text.splitText(next.index + 1);
  }
}

/** Where a text whose lines are `FAR` apart wraps, as offsets into its characters. */
function wrapsOf(node: HTMLElement) {
  const wraps: number[] = [], range = document.createRange(), walk = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  let offset = 0, last: number | undefined;
  for (let text = walk.nextNode() as Text | null; text; text = walk.nextNode() as Text | null) {
    for (let i = 0; i < text.length; i++, offset++) {
      if (text.data[i] === "\n") {
        last = undefined;
        continue;
      }
      range.setStart(text, i);
      range.setEnd(text, i + 1);
      // After a soft hyphen that shows, Chromium lists the hyphen's box ahead of the character's own.
      const rect = [...range.getClientRects()].at(-1);
      if (!rect?.height) continue;
      const middle = rect.top + rect.height / 2;
      if (last !== undefined && middle - last > FAR / 2) wraps.push(offset);
      last = middle;
    }
  }
  return wraps;
}

/** Colors other programs and an SVG import read as they are written. */
const portable = /^(?!.*currentcolor)(?:#[\da-f]{3,8}|[a-z]+|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([a-z\d.%+ /,-]+\))$/i;

/**
 * Reads computed colors into channels. `host` takes the one element this needs, outside the layers and
 * never drawn, since one put in a layer costs a layout of all of them.
 */
function colorReader(host: HTMLElement) {
  const probe = host.appendChild(document.createElement("span")), seen = new Map<string, number[] | null>();
  probe.style.display = "none";
  const css = getComputedStyle(probe);
  function read(value: string) {
    let plain = /^rgba?\(([^)]+)\)$/.exec(value);
    let scale = 1;
    if (!plain) {
      probe.style.color = `color-mix(in srgb, ${value}, ${value})`;
      plain = /^color\(srgb ([^)]+)\)$/.exec(css.color);
      scale = 255;
    }
    if (!plain) return null;
    const [r, g, b, a = 1] = plain[1].split(/[\s,/]+/).map(Number);
    return [r, g, b].map((n) => Math.min(255, Math.max(0, n * scale))).concat(a);
  }
  return (value: string) => {
    if (!seen.has(value)) seen.set(value, read(value));
    return seen.get(value)!;
  };
}

/** A layer's border, outline and corners as the browser draws them: units, `thick` and rounding settled. */
function strokesOf(node: HTMLElement, layer: Layer, doc: Document, channels: (color: string) => number[] | null): LayerStrokes {
  const css = getComputedStyle(node), { width, height } = node.getBoundingClientRect();
  function line(name: string, effect: Effect | undefined) {
    const style = css.getPropertyValue(name + "-style"), rgba = channels(css.getPropertyValue(name + "-color"));
    const written = resolve(effect?.fields.color ?? "", doc.tokens).trim();
    return {
      width: ["none", "hidden"].includes(style) ? 0 : parseFloat(css.getPropertyValue(name + "-width")) || 0,
      style, rgba,
      color: portable.test(written) || !rgba ? written : toHex({ r: rgba[0], g: rgba[1], b: rgba[2], a: rgba[3] }),
    };
  }
  const corners = ["top-left", "top-right", "bottom-right", "bottom-left"].map((corner) => {
    const [across, down = across] = css.getPropertyValue(`border-${corner}-radius`).split(" ");
    return [[across, width], [down, height]].map(([value, size]) => parseFloat(String(value)) * (String(value).endsWith("%") ? Number(size) / 100 : 1) || 0);
  });
  return {
    sides: (["Top", "Right", "Bottom", "Left"] as const).map((side) => line("border-" + side.toLowerCase(), borderOf(layer, side))),
    outline: { ...line("outline", outlineOf(layer)), offset: parseFloat(css.outlineOffset) || 0 },
    corners,
    webkit: navigator.vendor.startsWith("Apple"),
  };
}

/** The boxes `exportSvg` draws, with their strokes, and where each text wraps, which SVG text can't do itself. */
export function measureSvg(doc: Document, selected: Layer, board: HTMLElement, intrinsicStyle?: (layer: Layer) => Partial<CSSStyleDeclaration> | undefined) {
  const wraps = new Map<string, number[]>(), strokes = new Map<string, LayerStrokes>();
  const boxes = measureExport(doc, selected, board, "border", (nodes) => {
    for (const node of nodes.values()) Object.assign(node.style, { rotate: "none", scale: "none" });
    const lined = doc.elements.flatMap((layer) => {
      const node = !layer.path && layer.effects.some((e) => e.enabled && ["Border", "Outline"].includes(e.kind)) && nodes.get(layer.id);
      return node && nodes.get(selected.id)!.contains(node) ? [{ layer, node }] : [];
    });
    if (lined.length) {
      // `currentcolor` is the board's text color, which this copy leaves transparent.
      for (const { layer, node } of lined) {
        const color = boardLayerStyle(layer, doc.tokens, false).color;
        if (color) node.style.color = color;
      }
      const channels = colorReader(nodes.get(selected.id)!.closest<HTMLElement>("[inert]")!);
      for (const { layer, node } of lined) strokes.set(layer.id, strokesOf(node, layer, doc, channels));
    }
    const texts = doc.elements.flatMap(({ id, kind }) => (kind === "Text" && nodes.get(selected.id)!.contains(nodes.get(id) ?? null) ? { id, node: nodes.get(id)! } : []));
    // Every read comes before the writes and after them, or each text would cost a layout of its own.
    const widths = texts.map(({ node }) => node.getBoundingClientRect().width);
    texts.forEach(({ node }, i) => {
      node.style.width = widths[i] + "px";
      for (const span of node.querySelectorAll("span")) span.style.lineHeight = FAR + "px";
    });
    for (const { node } of texts) splitWords(node);
    for (const { id, node } of texts) wraps.set(id, wrapsOf(node));
  }, intrinsicStyle);
  return new Map<string, ExportBox>(Array.from(boxes, ([id, box]) => [id, { ...box, wraps: wraps.get(id), strokes: strokes.get(id) }]));
}
