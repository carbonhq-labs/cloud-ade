import type { FrameSource, PreviewSize } from "./framePreview";
import { fitsSnapshot, maxSnapshotChars } from "./previewRender";

const style = `
* { box-sizing:border-box; border:0 solid; margin:0; padding:0 }
.cs-layer { border-radius:var(--ce-layer-radius,0px); --resize-x:initial; --resize-y:initial; --resize-width:initial; --resize-height:initial }
.cs-layer[data-idle-clip] { overflow:hidden!important }
.cs-text { display:block; min-width:1ch }
.cs-vector { position:absolute; inset:0; width:100%; height:100%; overflow:visible }
`;

async function faces() {
  const [sans, mono, geist] = await Promise.all([
    import("@/assets/fonts/CarbonSansVariable.woff2?inline"),
    import("@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2?inline"),
    import("@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?inline"),
  ]);
  const face = (name: string, url: string) => `@font-face { font-family:"${name} Variable"; font-weight:100 900; src:url("${url}") format("woff2") }`;
  return face("Carbon Sans", sans.default) + face("Geist Mono", mono.default) + face("Geist", geist.default);
}
let fonts: Promise<string> | undefined;

const originals = new WeakMap<HTMLImageElement, string>();

/** The live shell keeps its own placement, rotation, reflection and opacity. Rasterize in local coordinates. */
export async function drawFramePreview(node: HTMLElement, frame: FrameSource, size: PreviewSize, signal: AbortSignal, previous?: HTMLImageElement) {
  signal.throwIfAborted();
  let html = previous && originals.get(previous);
  if (!html) {
    if (!fitsSnapshot(node)) throw Error("Frame too large");
    const transient = "[data-preview],[data-drafted],[data-lifted],[data-building],[contenteditable]";
    if (!node.isConnected || node.matches(transient) || node.querySelector(transient)) throw Error("Frame is changing");
    const copy = node.cloneNode(true) as HTMLElement;
    Object.assign(copy.style, { left: "0", top: "0", rotate: "none", scale: "none", opacity: "1", translate: "none" });
    html = new XMLSerializer().serializeToString(copy);
    if (html.length > maxSnapshotChars) throw Error("Frame too large");
  }
  const css = await (fonts ??= faces());
  signal.throwIfAborted();
  const box = `width="${frame.width}" height="${frame.height}"`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" ${box}><style>${css}${style}</style><foreignObject ${box}>${html}</foreignObject></svg>`;
  const source = new Image();
  source.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  await source.decode();
  signal.throwIfAborted();
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("Canvas unavailable");
  ctx.drawImage(source, 0, 0, size.width, size.height);
  if (!ctx.getImageData(0, 0, size.width, size.height).data.some((n, i) => i % 4 === 3 && n)) throw Error("Empty frame");
  const image = new Image();
  image.src = canvas.toDataURL();
  await image.decode();
  originals.set(image, html);
  return image;
}
