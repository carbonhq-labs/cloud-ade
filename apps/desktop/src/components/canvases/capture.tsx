import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import type { CSSProperties, ReactNode } from "react";
import { boardLayerStyle, resolve, solidTextColor, usesFlow, type Document, type Layer } from "./document";
import { sizingOf } from "./layoutModel";
import { compileReact } from "./reactCompile";
import { ReactFrame } from "./ReactFrame";
import { createFrameStatuses, FrameStatuses } from "./reactStatus";
import { segments, spanStyle } from "./textRuns.js";
import { redrawShadows } from "./pdfShadows";
import { fullEffort, pictureOf } from "./pictureRoom";
import { VectorShape } from "./VectorShape";

type Selection = { id?: string; layers?: string[]; page?: string; format?: string; scale: number };
type Box = { left: number; top: number; width: number; height: number };
const offlineHint = "For headless capture, use bundled React, inline CSS and embedded assets.";
const pause = () => new Promise(resolve => setTimeout(resolve, 20));
// A PDF page is sized in points, one per canvas pixel at 1×, and CSS draws 4/3 px per pt.
const pxPerPt = 4 / 3;

function hugs(layer: Layer) {
  return sizingOf(layer, "width", undefined) === "hug" || sizingOf(layer, "height", undefined) === "hug";
}

/** As the board draws it: at least a character wide, and with the empty line a trailing break makes. */
function styledText(layer: Layer) {
  return <span style={{ display: "block", minWidth: "1ch" }}>
    {layer.runs?.length
      ? segments(layer).map(part => <span key={part.start} style={spanStyle(part.style)}>{part.text}</span>)
      : layer.text}
    {layer.text.endsWith("\n") && <br/>}
  </span>;
}

/** The board's page, a box of no size, so a page-level layer that hugs gets no room. */
const onPage = (tree: ReactNode) => <div style={{ position: "absolute", left: 0, top: 0 }}>{tree}</div>;

export async function prepare(doc: Document, board: HTMLElement, group: string, args: Selection) {
  const png = group === "screenshot" || args.format === "png";
  const scale = args.scale;
  if (!(scale > 0 && Number.isFinite(scale)) || (group === "screenshot" && ![1, 2].includes(scale))) throw Error("Invalid scale");
  const ids = args.page ? doc.elements.filter(l => !l.parent && l.page === args.page).map(l => l.id)
    : args.layers ?? [args.id];
  if (!ids.length || (png && ids.length !== 1)) throw Error("Choose one layer for PNG or at least one layer for PDF");
  if (ids.length > 256) throw Error("Export at most 256 PDF pages at a time.");

  const byId = new Map(doc.elements.map(l => [l.id, l]));
  const children = new Map<string, Layer[]>();
  for (const layer of doc.elements) {
    if (!layer.parent) continue;
    if (!children.has(layer.parent)) children.set(layer.parent, []);
    children.get(layer.parent)!.push(layer);
  }
  let pathNodes = 0;
  const paths = ids.map(id => {
    const selected = id && byId.get(id);
    if (!selected) throw Error("Unknown layer: " + id);
    const path = [selected];
    for (let l = selected; l.parent; l = byId.get(l.parent)!) {
      if (++pathNodes > 100_000) throw Error("Export fewer nested selections at a time.");
      path.push(byId.get(l.parent)!);
    }
    return path.reverse();
  });
  const sheet = document.createElement("style");
  sheet.textContent = "[data-layer]{border-radius:var(--ce-layer-radius,0px)}.ce-react-frame{display:block;border:0}.ce-react-frame[hidden]{display:none}*{-webkit-print-color-adjust:exact}";
  document.head.append(sheet);

  let nodes = 0;
  function countNode() {
    if (++nodes > 100_000) throw Error("Export exceeds 100,000 rendered layers. Export fewer layers at a time.");
  }
  const checked = new Set<string>();
  function reactLayer(layer: Layer, pending: Layer[]) {
    if (!checked.has(layer.id)) {
      const compiled = compileReact(layer.code ?? "");
      if (compiled.ok && (compiled.packages.length || compiled.stylesheets.length)) {
        throw Error(`"${layer.name}" imports an external dependency. ${offlineHint}`);
      }
      checked.add(layer.id);
    }
    pending.push(layer);
    return <ReactFrame layer={layer} live={false} exit={() => {}}/>;
  }
  async function mount(scene: HTMLElement, tree: ReactNode, pending: Layer[]) {
    const statuses = createFrameStatuses();
    const root = createRoot(scene);
    flushSync(() => root.render(<FrameStatuses.Provider value={statuses}>{tree}</FrameStatuses.Provider>));
    const videos = Array.from(scene.querySelectorAll("video")).filter(v => !v.poster);
    const deadline = performance.now() + 10000;
    for (;;) {
      const waiting = pending.find(l => statuses.get(l.id)?.state !== "running");
      const status = waiting && statuses.get(waiting.id);
      if (status?.state === "failed") throw Error(`"${waiting!.name}": ${status.error}. ${offlineHint}`);
      if (!waiting && videos.every(v => v.readyState >= 2)) break;
      if (videos.some(v => v.error) || performance.now() > deadline) throw Error(`Could not render canvas media. ${offlineHint}`);
      await pause();
    }
    await new Promise(requestAnimationFrame);
    return root;
  }

  // Measure shared layout once. A flow sibling only needs its content when it supplies an intrinsic size.
  const needed = new Set(paths.filter(p => p.length > 1).flat().map(l => l.id));
  const boxes = new Map<string, Box>();
  if (needed.size) {
    const measured = new Map<string, HTMLDivElement>();
    const pending: Layer[] = [];
    function layout(layer: Layer, flow: boolean): ReactNode {
      countNode();
      const onPath = needed.has(layer.id);
      const intrinsic = hugs(layer);
      let content: ReactNode;
      if (intrinsic && layer.kind === "React") content = reactLayer(layer, pending);
      else if (layer.kind === "Text") content = styledText(layer);
      else if (onPath || intrinsic) {
        const inFlow = usesFlow(layer);
        content = children.get(layer.id)?.filter(l => needed.has(l.id) || inFlow).map(l => layout(l, inFlow));
      }
      return <div key={layer.id} ref={el => { if (el && onPath) measured.set(layer.id, el); }}
        style={{ ...boardLayerStyle(layer, doc.tokens, flow), rotate: "none", scale: "none" }}>{content}</div>;
    }
    const roots = new Set(paths.filter(p => p.length > 1).map(p => p[0]));
    const mounted = await mount(board, onPage(Array.from(roots, root => layout(root, false))), pending);
    for (const [id, el] of measured) {
      const parent = el.parentElement!;
      const rect = el.getBoundingClientRect(), origin = parent.getBoundingClientRect();
      boxes.set(id, { left: rect.left - origin.left - parent.clientLeft, top: rect.top - origin.top - parent.clientTop,
        width: rect.width, height: rect.height });
    }
    mounted.unmount();
  }

  // Chromium's PDF output loses most of a background clipped to text and paints the rest as a solid
  // box over the glyphs, so a PDF paints a solid text fill as the text's own colour.
  function printText(scene: HTMLElement) {
    for (const el of scene.querySelectorAll<HTMLElement>("[data-layer]")) {
      const layer = byId.get(el.dataset.layer!)!, color = solidTextColor(layer, doc.tokens);
      // The board clips plain text to its box to match its old gradient paint; PDFs never clipped it.
      const overflow = resolve(layer.style.overflow, doc.tokens) || "visible";
      if (color) Object.assign(el.style, { color, background: "none", backgroundClip: "border-box", WebkitBackgroundClip: "border-box", overflow });
    }
  }
  const unit = png ? 1 : pxPerPt;
  const effort = fullEffort();
  let width = 0, height = 0, pixels = 0;
  for (const [index, path] of paths.entries()) {
    const selected = path[path.length - 1];
    const pending: Layer[] = [];
    function paint(layer: Layer, flow: boolean, fixed?: CSSProperties): ReactNode {
      countNode();
      let body: ReactNode;
      if (layer.kind === "React") body = reactLayer(layer, pending);
      else if (layer.path) body = <VectorShape layer={layer} tokens={doc.tokens} zoom={1}/>;
      else if (layer.video) body = <video src={layer.video} poster={layer.poster} muted preload="auto" style={{width:"100%",height:"100%",objectFit:"contain"}}/>;
      else if (layer.kind === "Text") body = styledText(layer);
      else body = children.get(layer.id)?.map(child => paint(child, usesFlow(layer)));
      return <div key={layer.id} data-layer={layer.id} data-kind={layer.kind} style={{ ...boardLayerStyle(layer, doc.tokens, flow), ...fixed }}>{body}</div>;
    }
    const hidden = path.some(l => l.style.visibility === "hidden");
    let tree = paint(selected, false, { ...(path.length > 1 && boxes.get(selected.id)), visibility: hidden ? "hidden" : "visible" });
    for (const ancestor of path.slice(0, -1).reverse()) {
      countNode();
      tree = <div data-layer={ancestor.id} style={{ ...boardLayerStyle(ancestor, doc.tokens, false), ...boxes.get(ancestor.id) }}>{tree}</div>;
    }
    const page = document.createElement("section");
    const scene = board.cloneNode(false) as HTMLElement;
    page.append(scene);
    document.body.append(page);
    // The scene keeps the frame at its board position and a transform brings it into view, which
    // layout ignores. Strict containment keeps that offset out of print layout: overflow alone still
    // let Chromium shrink every page to fit it and spill it onto pages of its own.
    Object.assign(page.style, { position: "relative", overflow: "hidden", contain: "strict", breakAfter: "page" });
    Object.assign(scene.style, { visibility: "hidden", position: "absolute" });
    await mount(scene, onPage(tree), pending);
    const target = scene.querySelector<HTMLElement>(`[data-layer="${CSS.escape(selected.id)}"]`)!;
    const { x, y, width: across, height: down, room, spare } = pictureOf(scene, target, effort, png && Number.isInteger(scale) ? scale : 0);
    if (!png) {
      printText(scene);
      redrawShadows(scene);
    }
    // Whole pixels of room, so the layer itself is drawn as it would be with none.
    const pixel = (size: number) => Math.ceil(size * scale - spare);
    const left = pixel(room.left), top = pixel(room.top);
    width = left + pixel(across + room.right);
    height = top + pixel(down + room.bottom);
    if (!(width > 0 && height > 0)) throw Error("Invalid export dimensions");
    if (width > 16384 || height > 16384 || width * height > 64_000_000) {
      const grew = left || top || room.right || room.bottom;
      throw Error(`Invalid export dimensions: ${width}×${height}${grew ? ", with what shows outside the layer" : ""}. ` +
        `A picture holds 16384 pixels a side and 64 megapixels. Lower the scale${grew ? ", or set overflow=hidden on the frame to leave out what sticks out of it" : ""}.`);
    }
    pixels += width * height;
    if (pixels > 256_000_000) throw Error("Export exceeds 256 megapixels. Reduce the scale or export fewer pages.");
    Object.assign(scene.style, { transformOrigin: "0 0", transform: `translate(${left * unit}px,${top * unit}px) scale(${scale * unit}) translate(${-x}px,${-y}px)` });
    Object.assign(page.style, { width: width * unit + "px", height: height * unit + "px", page: "canvas"+index });
    sheet.sheet!.insertRule(`@page canvas${index} {size:${width}${png ? "px" : "pt"} ${height}${png ? "px" : "pt"};margin:0}`);
  }
  board.remove();
  return { width, height };
}
