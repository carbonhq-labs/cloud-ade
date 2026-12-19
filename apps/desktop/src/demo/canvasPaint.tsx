import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import ReactDOM from "react-dom/client";
import { newEffect, newLayer, plainTextColor, type Document, type Effect, type Layer, type Token } from "@/components/canvases/document";
import { clipNeed } from "@/components/canvases/sdk/frameClip";
import { LayerNode } from "@/components/canvases/sdk/parts";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import editorCss from "@/components/canvases/sdk/editor.css?raw";
import "../App.css";

// Board task #850: the board paints a solid text fill as plain `color` and draws a frame whose clip
// cuts nothing unclipped. Each fixture is drawn by the real LayerNode twice; the Old side has the
// two old paints put back by hand, exactly as `layerAppearance` and the frame's style wrote them.

const tokens: Token[] = [
  { id: "ink", kind: "Color", name: "ink", value: "#fafafa" },
  { id: "muted", kind: "Color", name: "muted", value: "#ababab" },
  { id: "window", kind: "Color", name: "window", value: "#101010" },
];

let page: Layer[] = [];
function layer(kind: Layer["kind"], parent: Layer | null, x: number, y: number, look: Record<string, string> = {}, fill?: string, more: Partial<Layer> = {}) {
  const l: Layer = { ...newLayer(kind, "page-1", parent?.id ?? null, x, y), ...more };
  if (kind === "Text") l.style.height = "fit-content";
  l.style = { ...l.style, ...look };
  if (fill !== undefined) l.effects[0].fields.color = fill;
  page.push(l);
  return l;
}
function effect(kind: Effect["kind"], fields: Record<string, string>): Effect {
  const e = newEffect(kind);
  return { ...e, fields: { ...e.fields, ...fields } };
}
function text(parent: Layer, x: number, y: number, words: string, look: Record<string, string>, fill: string, more: Partial<Layer> = {}) {
  return layer("Text", parent, x, y, { width: "max-content", ...look }, fill, { text: words, ...more });
}
function card(width: number, height: number, background: string, radius = "16px") {
  return layer("Frame", null, 0, 0, { width: width + "px", height: height + "px", borderRadius: radius }, background);
}

type Fixture = { name: string; note: string; layers: Layer[]; zoom: number };
/** A fixture drawn at `zoom` sits a fraction of a pixel off the grid, as a panned board does. */
function fixture(name: string, note: string, build: () => void, zoom = 1): Fixture {
  page = [];
  build();
  return { name, note, layers: page, zoom };
}

const photo = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="#2f6bff"/><circle cx="28" cy="10" r="7" fill="#ffd60a"/><path d="M0 30 L14 12 L26 30Z" fill="#1c1b19"/></svg>');

/** Rounded frames whose own border, outline, inner shadow or image fill the clip touched, so they keep it. */
function ownPaint() {
  const f = layer("Frame", null, 0, 0, { width: "760px", height: "150px", borderRadius: "0px", overflow: "visible" }, "#ffffff");
  const at = (x: number, fill: string) => {
    const frame = layer("Frame", f, x, 10, { width: "110px", height: "110px", borderRadius: "24px" }, fill);
    layer("Rectangle", frame, 30, 30, { width: "50px", height: "50px", borderRadius: "0px" }, "#ff7a45");
    return frame;
  };
  at(10, "#eceae6");
  at(135, "#ffffff").effects.push(effect("Border", { color: "#112233", width: "1px", style: "solid", sides: "All" }));
  at(260, "#ffffff").effects.push(effect("Outline", { color: "#112233", width: "1px", style: "solid", offset: "-1px" }));
  at(385, "#ffffff").effects.push(effect("Inner shadow", { x: "0px", y: "0px", blur: "0px", spread: "2px", color: "#112233" }));
  const image = at(510, "#ffffff");
  image.effects[0].fields = { ...image.effects[0].fields, type: "Image", image: photo, fit: "cover" };
  // A bottom-only border puts nothing on the left, so the grandchild really is 2px past the frame.
  const outer = layer("Frame", f, 635, 10, { width: "110px", height: "110px", borderRadius: "24px" }, "#eceae6");
  const inner = layer("Frame", outer, 1, 40, { width: "80px", height: "40px", borderRadius: "0px", overflow: "visible" }, "#bbceff");
  inner.effects.push(effect("Border", { color: "#112233", width: "4px", style: "solid", sides: "Bottom" }));
  layer("Rectangle", inner, -3, 8, { width: "30px", height: "20px", borderRadius: "0px" }, "#ff3b30");
}

/** Children 0.5 to 12 page px from a rounded frame's edge, straight and at the arc. */
function nearEdges() {
  const f = layer("Frame", null, 0, 0, { width: "820px", height: "150px", borderRadius: "0px", overflow: "visible" }, "#eceae6");
  [0.5, 1, 2, 3, 6, 12].forEach((gap, i) => {
    const frame = layer("Frame", f, 10 + i * 135, 10, { width: "120px", height: "120px", borderRadius: "30px" }, "#1c1b19");
    layer("Rectangle", frame, gap, 40, { width: "40px", height: "40px", borderRadius: "0px" }, "#ffffff");
    // The corner a 30px radius cuts reaches 30 - 30/√2 ≈ 8.8px in; the square sits gap past that.
    const corner = 30 - 30 / Math.SQRT2 + gap;
    layer("Rectangle", frame, 120 - corner - 20, corner, { width: "20px", height: "20px", borderRadius: "0px" }, "#ffd60a");
  });
}

const pangram = "Sphinx of black quartz, judge my vow";

const fixtures: Fixture[] = [
  fixture("Sizes and weights", "Dark text on white, 10px to 64px, weights 300 to 800, italic.", () => {
    const f = card(620, 430, "#ffffff");
    const sizes = [10, 12, 13, 16, 20, 28, 40, 64];
    let y = 16;
    sizes.forEach((size, i) => {
      text(f, 20, y, size >= 40 ? "Quartz 4.2" : pangram, { fontSize: size + "px", fontWeight: String([300, 400, 600, 800][i % 4]) }, "#1c1b19");
      y += size * 1.4 + 8;
    });
    text(f, 300, 16, "Italic body copy", { fontSize: "16px", fontStyle: "italic" }, "#3a3a3a");
    // Wider than its fixed box: the old clip cut the second line, and the plain paint must too.
    text(f, 430, 300, "Wraps past its fixed height", { width: "150px", height: "22px", fontSize: "16px" }, "#1c1b19");
  }),
  fixture("Onboarding look", "Token colours on #101010 and the canvas's negative tracking, as the profiled canvas draws them.", () => {
    const f = card(620, 220, "@window", "20px");
    text(f, 24, 20, "Welcome to Carbon", { fontSize: "28px", fontWeight: "600", letterSpacing: "-0.44px" }, "@ink");
    text(f, 24, 66, "Agents run beside you, one task each.", { fontSize: "16px", letterSpacing: "-0.24px" }, "@muted");
    text(f, 24, 96, "Press ⌘N to start a session", { fontSize: "13px", letterSpacing: "-0.22px" }, "@muted");
    ["#9bdbb3", "#bbceff", "#e1b09c", "#eabb68", "#c5a6ed"].forEach((c, i) =>
      text(f, 24 + i * 112, 140, "Step " + (i + 1), { fontSize: "15px", fontWeight: "500", letterSpacing: "-0.2px" }, c));
    text(f, 24, 176, "fine print at eleven pixels", { fontSize: "11px", letterSpacing: "-0.2px" }, "#ababab");
  }),
  fixture("Colours and fill opacity", "Saturated colours on white and black, fill opacity 50% and 20%, a colour with its own alpha, glyphs overlapping at -0.08em.", () => {
    const both = layer("Frame", null, 0, 0, { width: "620px", height: "260px", borderRadius: "0px", overflow: "visible" }, "transparent");
    const light = layer("Frame", both, 0, 0, { width: "305px", height: "260px", borderRadius: "16px" }, "#ffffff");
    const dark = layer("Frame", both, 315, 0, { width: "305px", height: "260px", borderRadius: "16px" }, "#000000");
    ["#ff3b30", "#34c759", "#0a84ff", "#ffd60a"].forEach((c, i) => {
      text(light, 16, 14 + i * 34, "Colour " + c, { fontSize: "20px", fontWeight: "600" }, c);
      text(dark, 16, 14 + i * 34, "Colour " + c, { fontSize: "20px", fontWeight: "600" }, c);
    });
    for (const [frame, c] of [[light, "#1c1b19"], [dark, "#fafafa"]] as const) {
      const half = text(frame, 16, 154, "Fill at 50%", { fontSize: "20px" }, c);
      half.effects[0].fields.opacity = "50%";
      const faint = text(frame, 150, 154, "and 20%", { fontSize: "20px" }, c);
      faint.effects[0].fields.opacity = "20%";
      text(frame, 16, 186, "Alpha in hex", { fontSize: "20px" }, "#0a84ff80");
      const tight = text(frame, 16, 216, "WAVY lllooo", { fontSize: "26px", fontWeight: "800", letterSpacing: "-0.08em" }, c);
      tight.effects[0].fields.opacity = "50%";
    }
  }),
  fixture("Layer opacity and blend modes", "Text over a colour band at 60% layer opacity and in multiply, screen, overlay and difference.", () => {
    const f = card(620, 250, "#f4efe6");
    const band = layer("Rectangle", f, 0, 0, { width: "620px", height: "250px", borderRadius: "0px" }, "#ff7a45");
    band.effects[0].fields = { ...band.effects[0].fields, type: "Linear", color: "#ff7a45", end: "#2f6bff", angle: "90deg" };
    text(f, 20, 16, "Layer opacity 60%", { fontSize: "28px", fontWeight: "700", opacity: "60%" }, "#111111");
    (["multiply", "screen", "overlay", "difference"] as const).forEach((mode, i) =>
      text(f, 20 + (i % 2) * 300, 70 + Math.floor(i / 2) * 80, "Blend " + mode, { fontSize: "32px", fontWeight: "800", mixBlendMode: mode }, i % 2 ? "#ffd60a" : "#0a3d91"));
    text(f, 20, 214, "Blend multiply at fill 50%", { fontSize: "18px", mixBlendMode: "multiply" }, "#000000").effects[0].fields.opacity = "50%";
  }),
  fixture("Shadows and strokes", "Text layers with a drop shadow, an inner shadow, an outline, a text stroke and a drop-shadow filter.", () => {
    const f = card(620, 300, "#ffffff");
    const shadow = text(f, 24, 20, "Box shadow on text", { fontSize: "26px", fontWeight: "700" }, "#1c1b19");
    shadow.effects.push(effect("Shadow", { x: "0px", y: "6px", blur: "16px", spread: "0px", color: "#0004" }));
    const inner = text(f, 24, 80, "Inner shadow", { fontSize: "26px", fontWeight: "700" }, "#2f6bff");
    inner.effects.push(effect("Inner shadow", { x: "0px", y: "2px", blur: "4px", spread: "0px", color: "#0006" }));
    const outlined = text(f, 320, 80, "Outlined", { fontSize: "26px" }, "#1c1b19");
    outlined.effects.push(effect("Outline", { color: "#ff3b30", width: "1px", style: "solid", offset: "4px" }));
    const stroked = text(f, 24, 140, "Text stroke", { fontSize: "44px", fontWeight: "800" }, "#ffd60a");
    stroked.effects.push(effect("Text stroke", { color: "#1c1b19", width: "1.5px" }));
    const dropped = text(f, 24, 220, "Drop-shadow filter", { fontSize: "30px", fontWeight: "700" }, "#34c759");
    dropped.effects.push(effect("Filter", { type: "drop-shadow", amount: "0px 3px 4px #000a" }));
  }),
  fixture("Still clipped", "Gradient text, two stacked fills, a run with its own colour and a stroked run keep the clip on both sides. A run changing weight or decoration, and a struck-through layer, are painted plain.", () => {
    const f = card(620, 220, "#ffffff");
    const grad = text(f, 24, 16, "Gradient text", { fontSize: "40px", fontWeight: "800" }, "#ff3b30");
    grad.effects[0].fields = { ...grad.effects[0].fields, type: "Linear", color: "#ff3b30", end: "#2f6bff", angle: "90deg" };
    const stacked = text(f, 24, 80, "Two fills", { fontSize: "24px", fontWeight: "600" }, "#0a84ff");
    stacked.effects.push(effect("Fill", { color: "#ff3b3040" }));
    text(f, 24, 124, "A coloured word inside", { fontSize: "20px" }, "#1c1b19", { runs: [{ start: 2, end: 10, style: { color: "#ff3b30" } }] });
    text(f, 24, 164, "A bold word inside", { fontSize: "20px" }, "#1c1b19", { runs: [{ start: 2, end: 6, style: { fontWeight: "800" } }] });
    text(f, 320, 124, "An underlined word", { fontSize: "20px" }, "#1c1b19", { runs: [{ start: 3, end: 13, style: { textDecoration: "underline" } }] });
    text(f, 320, 164, "Struck through", { fontSize: "20px", textDecoration: "line-through" }, "#2f6bff");
    text(f, 320, 16, "A stroked word", { fontSize: "28px", fontWeight: "800" }, "#ffd60a", { runs: [{ start: 2, end: 9, style: { WebkitTextStroke: "1px #1c1b19" } }] });
  }),
  fixture("Frames with radii", "Rounded clipped frames over boxes: inside the arc, nested, with a shadow, with a border, a pill. The last row keeps its clip: flush, overflowing, holding text.", () => {
    const f = layer("Frame", null, 0, 0, { width: "620px", height: "420px", borderRadius: "0px", overflow: "visible" }, "#eceae6");
    const at = (x: number, y: number, look: Record<string, string>, fill: string) =>
      layer("Frame", f, x, y, { width: "140px", height: "110px", borderRadius: "20px", ...look }, fill);
    const a = at(10, 10, {}, "#2f6bff");
    layer("Rectangle", a, 20, 20, { width: "100px", height: "70px", borderRadius: "8px" }, "#ffffff");
    const b = at(160, 10, {}, "#1c1b19");
    layer("Rectangle", b, 7, 7, { width: "60px", height: "40px", borderRadius: "0px" }, "#ffd60a");
    const c = at(310, 10, {}, "#ffffff");
    const inner = layer("Frame", c, 12, 12, { width: "116px", height: "86px", borderRadius: "14px", overflow: "visible" }, "#ff7a45");
    layer("Rectangle", inner, 10, 10, { width: "40px", height: "40px", borderRadius: "20px" }, "#ffffff");
    const d = at(460, 10, {}, "#f6f5f2");
    const lifted = layer("Rectangle", d, 30, 26, { width: "80px", height: "50px", borderRadius: "10px" }, "#ffffff");
    lifted.effects.push(effect("Shadow", { x: "0px", y: "4px", blur: "10px", spread: "0px", color: "#0003" }));
    const e = at(10, 140, {}, "#ffffff");
    e.effects.push(effect("Border", { color: "#2f6bff", width: "4px", style: "solid", sides: "All" }));
    layer("Rectangle", e, 16, 16, { width: "100px", height: "70px", borderRadius: "6px" }, "#bbceff");
    const pill = at(160, 140, { width: "280px", height: "110px", borderRadius: "55px" }, "#34c759");
    layer("Rectangle", pill, 60, 25, { width: "160px", height: "60px", borderRadius: "30px" }, "#ffffff");
    const square = at(460, 140, { borderRadius: "0px" }, "#c5a6ed");
    layer("Rectangle", square, 20, 20, { width: "100px", height: "70px" }, "#ffffff");
    const flush = at(10, 280, {}, "#2f6bff");
    layer("Rectangle", flush, 0, 0, { width: "140px", height: "40px", borderRadius: "0px" }, "#ffd60a");
    const over = at(160, 280, {}, "#1c1b19");
    layer("Rectangle", over, 90, 60, { width: "80px", height: "80px", borderRadius: "0px" }, "#ff3b30");
    const words = at(310, 280, {}, "#ffffff");
    text(words, 16, 16, "Text keeps it", { fontSize: "16px", fontWeight: "600" }, "#1c1b19");
    const corner = at(460, 280, {}, "#ff7a45");
    layer("Rectangle", corner, 2, 2, { width: "50px", height: "50px", borderRadius: "0px" }, "#ffffff");
  }),
  fixture("Colour glyphs", "Emoji, flags, keycaps and emoji-style symbols keep the clip, which drew them as silhouettes in the fill colour. The last line has none and is painted plain.", () => {
    const f = card(620, 230, "#ffffff");
    ["Hi 😀🎉", "Love ❤️ and ©️", "Flag 🇫🇷 key 1️⃣", "⚠️ careful · © 2026"].forEach((words, i) =>
      text(f, 24, 16 + i * 44, words, { fontSize: "28px", fontWeight: "600" }, i % 2 ? "#2f6bff" : "#1c1b19"));
    text(f, 24, 192, "Plain words — 12 → 13 · café", { fontSize: "20px" }, "#1c1b19");
  }),
  fixture("Frames with their own paint at 1x", "A rounded frame's clip also cuts its own border, outline, inner shadow and image fill, so those frames keep it. So does the last one, whose grandchild sits past the edge under a bottom-only border. The first is the control and is drawn unclipped.", ownPaint),
  fixture("Frames with their own paint at 37%", "The same frames zoomed out and off the pixel grid, where the clip changes the edge's antialiasing.", ownPaint, 0.37),
  ...[0.37, 0.21, 0.1].map((zoom) =>
    fixture(`Children near the edge at ${Math.round(zoom * 100)}%`, "Children 0.5, 1, 2, 3, 6 and 12 px inside a rounded frame's straight edge and its arc. A child closer than a device pixel shares the edge pixel, so the board puts the clip back for it at this zoom.", nearEdges, zoom)),
];

/** The layer tree and the counts showing each fix engaged. */
function prepare({ layers }: Fixture) {
  const doc: Document = { version: 1, pages: [{ id: "page-1", name: "Page", background: "#ffffff" }], elements: layers, tokens };
  const childMap = new Map<string | null, Layer[]>();
  for (const l of layers) childMap.set(l.parent, [...(childMap.get(l.parent) ?? []), l]);
  const plain = layers.filter((l) => l.kind === "Text" && plainTextColor(l, tokens));
  return { doc, childMap, root: childMap.get(null)![0], plain };
}

/** Puts the old paints back on one drawn fixture: text clipped to a solid gradient, every frame clip kept. */
function restoreOld(host: HTMLElement, plain: Layer[]) {
  for (const l of plain) {
    const el = host.querySelector<HTMLElement>(`[data-layer="${l.id}"]`);
    const color = plainTextColor(l, tokens);
    if (!el || !color) continue;
    el.style.background = `linear-gradient(${color}, ${color})`;
    el.style.backgroundClip = "text";
    el.style.setProperty("-webkit-background-clip", "text");
    el.style.color = "transparent";
    el.style.overflow = l.style.overflow ?? "";
  }
  for (const el of host.querySelectorAll<HTMLElement>("[data-idle-clip]")) el.style.overflow = "hidden";
}

/** Draws a drawn fixture into a bitmap through an SVG image: the same WebKit paint code, off screen. */
async function rasterize(host: HTMLElement, width: number, height: number, scale: number, zoom: number) {
  // The board asks for the clip back by the device pixels it draws at, which here is the raster's scale.
  const zoomed = host.querySelector<HTMLElement>(".paint-zoom")!;
  const shown = zoomed.dataset.clipNeed;
  const need = clipNeed(zoom * scale);
  if (need) zoomed.dataset.clipNeed = need;
  else delete zoomed.dataset.clipNeed;
  const body = new XMLSerializer().serializeToString(host);
  if (shown) zoomed.dataset.clipNeed = shown;
  else delete zoomed.dataset.clipNeed;
  // What the page lends the board by inheritance, so the off-screen copy draws glyphs the same way.
  const lent = getComputedStyle(host);
  const inherit = ["-webkit-font-smoothing", "text-rendering", "font-kerning", "font-synthesis"].map((k) => `${k}:${lent.getPropertyValue(k)}`).join(";");
  // Scaled inside the HTML, not by a viewBox: WebKit rasterises a viewBox-scaled foreignObject at 1x and stretches it.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width * scale}" height="${height * scale}"><foreignObject x="0" y="0" width="${width * scale}" height="${height * scale}"><div xmlns="http://www.w3.org/1999/xhtml" class="paint-raster" style="${inherit};width:${width}px;height:${height}px;transform:scale(${scale});transform-origin:0 0"><style>${editorCss.replace(/]]>/g, "")}</style>${body}</div></foreignObject></svg>`;
  const image = new Image();
  image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

type Diff = { scale: number; changed: number; max: number; total: number; image: string };
function compare(a: ImageData, b: ImageData, scale: number): Diff {
  const out = new ImageData(a.width, a.height);
  let changed = 0, max = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    let d = 0;
    for (let c = 0; c < 4; c++) d = Math.max(d, Math.abs(a.data[i + c] - b.data[i + c]));
    if (d) changed++;
    max = Math.max(max, d);
    // A faint ghost of the old image; rounding (1–2 of 255) in pink, anything larger in red.
    const ghost = 255 - Math.round((a.data[i + 3] / 255) * (255 - (a.data[i] + a.data[i + 1] + a.data[i + 2]) / 3) * 0.15);
    out.data.set(!d ? [ghost, ghost, ghost, 255] : d <= 2 ? [255, 190, 200, 255] : [220, 0, 0, 255], i);
  }
  const canvas = document.createElement("canvas");
  canvas.width = a.width;
  canvas.height = a.height;
  canvas.getContext("2d")!.putImageData(out, 0, 0);
  return { scale, changed, max, total: a.width * a.height, image: canvas.toDataURL() };
}

function Panel({ fixture }: { fixture: Fixture }) {
  const { doc, childMap, root, plain } = useMemo(() => prepare(fixture), [fixture]);
  const oldHost = useRef<HTMLDivElement>(null);
  const newHost = useRef<HTMLDivElement>(null);
  const [diffs, setDiffs] = useState<Diff[] | string>("Diffing…");
  const [unclipped, setUnclipped] = useState(0);
  const { zoom } = fixture;
  const width = Math.ceil(parseFloat(root.style.width) * zoom) + 1, height = Math.ceil(parseFloat(root.style.height) * zoom) + 1;
  useLayoutEffect(() => {
    restoreOld(oldHost.current!, plain);
    const frames = newHost.current!.querySelectorAll<HTMLElement>("[data-idle-clip]");
    setUnclipped([...frames].filter((el) => getComputedStyle(el).overflow === "visible").length);
    let live = true;
    (async () => {
      await document.fonts.ready;
      const out: Diff[] = [];
      for (const scale of [1, 2]) {
        const [a, b] = await Promise.all([rasterize(oldHost.current!, width, height, scale, zoom), rasterize(newHost.current!, width, height, scale, zoom)]);
        out.push(compare(a, b, scale));
      }
      if (live) setDiffs(out);
    })().catch((e) => live && setDiffs("Can't read pixels here: " + (e?.message ?? e)));
    return () => { live = false; };
  }, [plain, width, height, zoom]);
  const verdict = typeof diffs === "string" ? diffs : diffs.map((d) => `${d.scale}x: ${d.changed ? `${d.changed} of ${d.total} px differ, by at most ${d.max} of 255` : "identical"}`).join(" · ");
  const draw = (ref: React.RefObject<HTMLDivElement | null>, label: string) => (
    // A whole-pixel width, or a caption wider than a zoomed-out fixture puts the next one off the pixel grid.
    <figure className="m-0 flex flex-col gap-1.5" style={{ width: Math.max(width, 300) }}>
      <figcaption className="text-xs text-muted-foreground">{label}</figcaption>
      <div ref={ref} className="paint-host" style={{ width, height }}>
        <div className="paint-zoom" data-clip-need={clipNeed(zoom * devicePixelRatio)} style={zoom === 1 ? undefined : { transform: `translate(0.3px, 0.6px) scale(${zoom})` }}>
          <LayerNode layer={root} doc={doc} childMap={childMap} editing={null} />
        </div>
      </div>
    </figure>
  );
  return (
    <section className="flex flex-col gap-3 border-t border-border pt-6" data-fixture={fixture.name} data-verdict={typeof diffs === "string" ? undefined : diffs.every((d) => !d.changed) ? "identical" : "differs"}>
      <div>
        <h2 className="m-0 text-base font-semibold">{fixture.name}</h2>
        <p className="m-0 text-sm text-muted-foreground">{fixture.note}</p>
        <p className="m-0 mt-1 text-sm">
          {plain.length} text layers painted plain · {unclipped} frames drawn unclipped · <strong>{verdict}</strong>
        </p>
      </div>
      <div className="flex flex-wrap items-start gap-4">
        {draw(oldHost, "Old: clipped text, every frame clipped")}
        {draw(newHost, "New")}
      </div>
      {typeof diffs !== "string" && (
        <div className="flex flex-wrap items-start gap-4">
          {diffs.map((d) => (
            <figure key={d.scale} className="m-0 flex flex-col gap-1.5">
              <figcaption className="text-xs text-muted-foreground">Diff at {d.scale}x, drawn at 1x</figcaption>
              <img src={d.image} alt={`Pixel diff at ${d.scale}x`} style={{ width, height }} className="paint-diff" />
            </figure>
          ))}
        </div>
      )}
    </section>
  );
}

function Demo() {
  return (
    <TooltipProvider>
      <style>{`
        .paint-host { position: relative; will-change: transform; }
        .paint-zoom { transform-origin: 0 0; }
        .paint-zoom > .cs-layer { left: 0 !important; top: 0 !important; }
        .paint-diff { image-rendering: pixelated; border: 1px solid var(--border); }
      `}</style>
      <main className="mx-auto flex max-w-[1320px] flex-col gap-6 p-8 pb-40">
        <header className="flex flex-col gap-1">
          <h1 className="m-0 text-xl font-semibold">Canvas paint: old and new</h1>
          <p className="m-0 max-w-[760px] text-sm text-muted-foreground">
            Each fixture is drawn by the board's own LayerNode twice. New is the board as it paints today. Old puts back the two paints it replaced: a solid text fill clipped to the text as a gradient, and every frame's clip. Each pair is rasterised through an SVG image at 1x and 2x and compared pixel by pixel, every channel. In the diffs, pink is a change of 1 or 2 out of 255, which is antialiasing rounding; red is anything larger.
          </p>
        </header>
        {fixtures.map((f) => <Panel key={f.name} fixture={f} />)}
      </main>
      <DemoThemeBar />
    </TooltipProvider>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(<Demo />);
