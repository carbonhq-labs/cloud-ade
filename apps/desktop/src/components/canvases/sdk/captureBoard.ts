import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { drawMarkup, type Snapshot } from "../CanvasMarkup";
import type { Layer } from "../document";
import { clipNeed } from "./frameClip";
import { unstack } from "./steadyOrder";

/** What a video shows now: its current frame once one is decoded, its poster before. */
function still(video: HTMLVideoElement | undefined) {
  if (!video) return;
  if (video.readyState >= 2 && video.videoWidth) {
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")?.drawImage(video, 0, 0);
    return canvas.toDataURL("image/png");
  }
  return video.poster || undefined;
}

export async function captureBoard(
  layers: Layer[],
  draw: (layers: Layer[]) => ReactNode,
  ...[board, view, page, rect, pin]: Parameters<Snapshot>
) {
  // Freeze the layers before loading the renderer. The reader can change pages while it renders.
  const source = board.querySelector<HTMLElement>(".cs-world .cs-layers");
  if (!source) throw Error("Open the canvas before taking a screenshot.");
  const world = source.cloneNode(false) as HTMLElement;
  // Overview pixels have already lost detail. Redraw them just like culled roots.
  const mounted = new Map(Array.from(source.children).filter(node => !node.hasAttribute("data-preview"))
    .map(node => [node.getAttribute("data-layer"), node]));
  const copies = new Map<string, Node>();
  const missing = layers.filter(layer => !mounted.has(layer.id));
  if (missing.length) {
    const host = document.createElement("div");
    const root = createRoot(host);
    try {
      flushSync(() => root.render(draw(missing)));
      for (const node of host.children) {
        const id = node.getAttribute("data-layer");
        if (id) copies.set(id, node.cloneNode(true));
      }
    } finally {
      root.unmount();
    }
  }
  for (const { id } of layers) {
    const layer = mounted.get(id);
    if (!layer) {
      const copy = copies.get(id);
      if (copy) world.append(copy);
      continue;
    }
    const copy = layer.cloneNode(true) as HTMLElement;
    // A cloned video has no frame loaded, so the renderer would draw it empty.
    const live = layer.querySelectorAll("video");
    copy.querySelectorAll("video").forEach((video, i) => {
      const src = still(live[i]);
      if (!src) return;
      const image = document.createElement("img");
      image.src = src;
      image.style.cssText = "display:block;width:100%;height:100%;object-fit:contain";
      video.replaceWith(image);
    });
    // A React frame's pixels are out of reach by design, and its copy would run the component again.
    copy.querySelectorAll<HTMLIFrameElement>("iframe").forEach((frame) => {
      const name = document.createElement("span");
      name.className = "cs-placeholder";
      name.textContent = "React · " + frame.title;
      Object.assign(name.style, { width: frame.style.width, height: frame.style.height });
      const said = frame.parentElement!.querySelector(":scope > .cs-placeholder, :scope > .ce-react-error");
      if (said) frame.remove();
      else frame.replaceWith(name);
    });
    unstack(copy);
    world.append(copy);
  }
  world.style.transform = `translate(${view.x - rect.x}px, ${view.y - rect.y}px) scale(${view.zoom})`;
  // Drawn at one pixel per screen pixel, so unclipped frames take their clips back as the board would there.
  const need = clipNeed(view.zoom);
  if (need) world.dataset.clipNeed = need;
  else delete world.dataset.clipNeed;
  const width = Math.max(1, Math.ceil(rect.width)), height = Math.max(1, Math.ceil(rect.height));
  const style = getComputedStyle(board);
  const surface = document.createElement("div");
  Object.assign(surface.style, {
    position: "fixed", left: "-100000px", top: "0", width: width + "px", height: height + "px",
    overflow: "hidden", backgroundColor: style.backgroundColor, font: style.font, color: style.color,
  });
  surface.setAttribute("aria-hidden", "true");
  surface.inert = true;
  surface.append(world);
  document.body.append(surface);
  try {
    const { default: render } = await import("html2canvas-pro");
    const image = await render(surface, { width, height, scale: 1, logging: false, backgroundColor: null,
      // The renderer copies the whole page first, and copying a React frame starts it again.
      ignoreElements: (el) => el.tagName === "IFRAME" });
    return drawMarkup(image, view, page, rect, pin);
  } finally {
    surface.remove();
  }
}
