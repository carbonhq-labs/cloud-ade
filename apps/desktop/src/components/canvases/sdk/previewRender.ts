import type { PreviewRender, PreviewRequest } from "./previewQueue";

type Size = Pick<PreviewRequest, "width" | "height">;
type Frame = Size & { element: HTMLElement };
type Source = Frame | Blob | null;

/** A worker per decode lets cancellation stop the decoder without affecting another frame. */
function raster(source: Blob, size: Size, signal: AbortSignal) {
  return new Promise<ImageBitmap | null>(resolve => {
    const worker = new Worker(new URL("./previewRaster.worker.ts", import.meta.url), { type: "module" });
    const cancel = () => finish(null);
    const timeout = setTimeout(cancel, 10_000);
    function finish(bitmap: ImageBitmap | null) {
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
      worker.terminate();
      resolve(bitmap);
    }
    signal.addEventListener("abort", cancel, { once: true });
    worker.onmessage = ({ data }: MessageEvent<ImageBitmap | null>) => finish(data);
    worker.onerror = worker.onmessageerror = cancel;
    try {
      worker.postMessage({ source, width: size.width, height: size.height });
    } catch {
      cancel();
    }
  });
}

const unsupported = [
  "iframe", "video", "canvas", "img", "image", "script", "style", "[contenteditable]",
  "[data-kind=React]", "[data-kind=Video]", "[data-lifted]", "[data-building]", "[data-drafted]", "[data-lassoed]",
  '[style*="url("]', '[style*="backdrop-filter"]',
].join(",");

export const maxSnapshotElements = 1024;
// The editor also embeds still images in the serialized frame.
export const maxSnapshotChars = 1024 * 1024;

/** Layout inside an SVG image is indivisible. A 3,300-element frame took over 80ms in Chromium. */
export function fitsSnapshot(element: HTMLElement) {
  const tree = document.createTreeWalker(element, NodeFilter.SHOW_ELEMENT);
  let count = 1;
  while (tree.nextNode()) if (++count > maxSnapshotElements) return false;
  return true;
}

// Only the SDK's still layer styles are missing from the inline paint on LayerNode.
const styles = `
  foreignObject > .cs-layer { left: 0 !important; top: 0 !important }
  .cs-layer { border-radius: var(--ce-layer-radius, 0px) }
  .cs-layer[data-idle-clip] { overflow: hidden !important }
  .cs-text { display: block; min-width: 1ch }
  .cs-vector { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible }
`;

/** SVG with HTML needs the window's layout engine. Never mount, measure or change the live tree. */
async function snapshot({ element, width, height }: Frame, size: Size, signal: AbortSignal) {
  if (typeof SVGForeignObjectElement === "undefined" || typeof OffscreenCanvas === "undefined") return null;
  if (![width, height].every(n => Number.isFinite(n) && n > 0)) return null;
  const { style } = element;
  if (!element.matches('.cs-layer[data-kind="Frame"]') || !fitsSnapshot(element)) return null;
  if (element.matches(unsupported) || element.querySelector(unsupported)) return null;
  if (style.overflow !== "hidden" && !element.hasAttribute("data-idle-clip")) return null;
  if (style.boxShadow || style.outline || style.filter || style.scale || style.translate || (style.rotate && style.rotate !== "0deg")) return null;
  if (style.mixBlendMode && style.mixBlendMode !== "normal") return null;
  if (document.fonts?.status !== "loaded") return null;

  const body = new XMLSerializer().serializeToString(element);
  if (body.length > 768 * 1024) return null;
  // A standalone SVG cannot inherit the app's web fonts.
  const families = new Set(Array.from(document.fonts, font => font.family.replace(/["']/g, "").toLowerCase()));
  if (families.size) {
    for (const node of [element, ...element.querySelectorAll<HTMLElement>('[style*="font-family"]')]) {
      if (node.style.fontFamily.split(",").some(name => families.has(name.trim().replace(/["']/g, "").toLowerCase()))) return null;
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size.width}" height="${size.height}"
    viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">
    <style>${styles}</style><foreignObject width="${width}" height="${height}">${body}</foreignObject></svg>`;
  const image = new Image();
  const clear = () => image.removeAttribute("src");
  signal.addEventListener("abort", clear, { once: true });
  try {
    image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    await image.decode();
    if (signal.aborted) return null;
    const canvas = new OffscreenCanvas(size.width, size.height);
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(image, 0, 0);
    return canvas.transferToImageBitmap();
  } finally {
    signal.removeEventListener("abort", clear);
    clear();
  }
}

/**
 * Pass to queue.request. Read a complete SDK LayerNode and its board dimensions only when
 * scheduled, or supply a bounded PNG/JPEG/WebP capture for worker decode and resizing.
 * Return null for missing or unsupported content. The queue handles capture failures.
 */
export function renderPreview(size: Size, capture: (signal: AbortSignal) => Source | Promise<Source>): PreviewRender {
  return async signal => {
    if (signal.aborted) return null;
    const source = await capture(signal);
    if (!source || signal.aborted) return null;
    if (source instanceof Blob) {
      if (!["image/png", "image/jpeg", "image/webp"].includes(source.type)) return null;
      return raster(source, size, signal);
    }
    return snapshot(source, size, signal);
  };
}
