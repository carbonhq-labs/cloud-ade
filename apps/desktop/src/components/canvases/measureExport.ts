import { segments, spanStyle } from "./textRuns.js";
import { boardLayerStyle, usesFlow, type Document, type Layer } from "./document";
import type { ExportBox } from "./svgExport.js";

export function canvasBoardMetrics(board: Element | null | undefined) {
  const css = board && getComputedStyle(board);
  return {
    viewportSize: [window.innerWidth, window.innerHeight],
    boardSize: board && [board.clientWidth, board.clientHeight],
    boardFont: css && [css.fontStyle, css.fontWeight, css.fontSize + "/" + css.lineHeight, css.fontFamily].join(" "),
  };
}

/** Reads the drawn layers. `crowded` holds those that would take another size if the page had the board's room. */
type Inspect = (nodes: Map<string, HTMLElement>, crowded: Set<string>) => void;

// Lay the saved hierarchy out as the board does, at 1:1. The visible board may be zoomed, culled or showing an agent preview.
export function measureExport(doc: Document, selected: Layer | Layer[], board: HTMLElement, origin: "border" | "padding" = "border", inspect?: Inspect, intrinsicStyle?: (layer: Layer) => Partial<CSSStyleDeclaration> | undefined) {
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
      for (const part of segments(layer)) {
        if (!part.style) text.append(part.text);
        else {
          const span = document.createElement("span");
          Object.assign(span.style, spanStyle(part.style));
          span.textContent = part.text;
          text.append(span);
        }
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
      const padding = () => Array.from(roots, ({ id }) => getComputedStyle(nodes.get(id)!).padding).join();
      const padded = padding(), crowded = new Set<string>();
      // Where the room changes nothing it stays, since `layer styles` reads `right` and `bottom` off it.
      Object.assign(page.style, { width: "100%", height: "100%" });
      let moved = padding() !== padded;
      for (const [id, node] of nodes) {
        const was = rects.get(id)!, rect = node.getBoundingClientRect();
        if (rect.width !== was.width || rect.height !== was.height) crowded.add(id);
        moved ||= crowded.has(id) || rect.x !== was.x || rect.y !== was.y;
      }
      if (moved) Object.assign(page.style, { width: "", height: "" });
      host.style.visibility = "visible";
      host.style.pointerEvents = "auto";
      for (const [id, node] of nodes) {
        const style = boardLayerStyle(layers.get(id)!, doc.tokens, false);
        node.style.rotate = String(style.rotate ?? "");
        node.style.scale = String(style.scale ?? "");
      }
      inspect(nodes, crowded);
    }
    return boxes;
  } finally {
    host.remove();
  }
}

/** Where a drawn text wraps, as offsets into its characters. */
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
      const rect = range.getClientRects()[0];
      if (!rect?.height) continue;
      const middle = rect.top + rect.height / 2;
      if (last !== undefined && middle - last > rect.height / 4) wraps.push(offset);
      last = middle;
    }
  }
  return wraps;
}

/**
 * The boxes `exportSvg` draws. SVG text never wraps, so a text the board wraps for want of room says
 * where. Any other exports as it always has.
 */
export function measureSvg(doc: Document, selected: Layer, board: HTMLElement, intrinsicStyle?: (layer: Layer) => Partial<CSSStyleDeclaration> | undefined) {
  const wraps = new Map<string, number[]>();
  const boxes = measureExport(doc, selected, board, "border", (nodes, crowded) => {
    for (const node of nodes.values()) Object.assign(node.style, { rotate: "none", scale: "none" });
    for (const { id, kind } of doc.elements)
      if (kind === "Text" && crowded.has(id) && nodes.get(selected.id)!.contains(nodes.get(id)!)) wraps.set(id, wrapsOf(nodes.get(id)!));
  }, intrinsicStyle);
  return new Map<string, ExportBox>(Array.from(boxes, ([id, box]) => [id, { ...box, wraps: wraps.get(id) }]));
}
