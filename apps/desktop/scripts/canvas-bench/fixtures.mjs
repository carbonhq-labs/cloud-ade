// node scripts/canvas-bench/fixtures.mjs <project-dir>
// Writes the two canvases the canvas benchmark runs on into <project-dir>/canvases: `bench-small`
// (10 layers) and `bench-large` (~500 layers: frames of cards, each with a JPEG photo, text and
// shapes). Images are drawn here and embedded as data URLs, the way an import stores them, so no
// binary is committed. JPEG needs macOS `sips`; elsewhere they stay PNG.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { newLayer } from "../../src/components/canvases/model.js";
import { normalizePath } from "../../src/components/canvases/vectorPath.js";

const project = process.argv[2];
if (!project) throw Error("usage: node scripts/canvas-bench/fixtures.mjs <project-dir>");
const out = join(project, "canvases");
mkdirSync(out, { recursive: true });

// Seeded, so every run writes the same canvases and numbers stay comparable.
let seed = 42;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
let ids = 0;
const id = (prefix) => `${prefix}-${++ids}`;

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
/** A photo-like RGB image: two gradients, soft blobs and grain, so it neither compresses to nothing nor decodes free. */
function png(width, height, hue) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  const blobs = Array.from({ length: 6 }, () => ({ x: rand() * width, y: rand() * height, r: 40 + rand() * 140, c: [rand() * 255, rand() * 255, rand() * 255] }));
  const base = [Math.cos(hue) * 90 + 120, Math.cos(hue + 2) * 90 + 120, Math.cos(hue + 4) * 90 + 120];
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x++) {
      let px = base.map((b, i) => b * (0.6 + 0.4 * (x / width)) + (i === 2 ? 40 * (y / height) : 0));
      for (const b of blobs) {
        const d = Math.hypot(x - b.x, y - b.y);
        if (d < b.r) px = px.map((v, i) => v + (b.c[i] - v) * (1 - d / b.r) * 0.7);
      }
      const grain = (rand() - 0.5) * 18;
      const o = y * (width * 3 + 1) + 1 + x * 3;
      for (let i = 0; i < 3; i++) raw[o + i] = Math.max(0, Math.min(255, px[i] + grain));
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const scratch = mkdtempSync(join(tmpdir(), "canvas-bench-img-"));
function photo(width, height, hue) {
  const file = join(scratch, `${ids}.png`);
  writeFileSync(file, png(width, height, hue));
  try {
    execFileSync("sips", ["-s", "format", "jpeg", "-s", "formatOptions", "80", file, "--out", file + ".jpg"], { stdio: "ignore" });
    return "data:image/jpeg;base64," + readFileSync(file + ".jpg").toString("base64");
  } catch {
    return "data:image/png;base64," + readFileSync(file).toString("base64");
  }
}

function layer(kind, page, parent, x, y, width, height, extra = {}) {
  // An ellipse is a Vector layer, as the Ellipse tool draws it, so the board carries SVG as well as boxes.
  const l = newLayer(kind === "Ellipse" ? "Vector" : kind, page, parent, x, y);
  if (kind === "Ellipse") {
    const rx = width / 2, ry = height / 2;
    l.path = { d: normalizePath(`M0 ${ry} A${rx} ${ry} 0 0 1 ${width} ${ry} A${rx} ${ry} 0 0 1 0 ${ry} Z`), width, height, fillRule: "nonzero" };
  }
  l.id = id(kind.toLowerCase());
  l.name = extra.name ?? kind;
  l.style.width = width === "fit" ? "fit-content" : width + "px";
  l.style.height = height === "fit" ? "fit-content" : height + "px";
  if (extra.color) l.effects[0].fields.color = extra.color;
  if (extra.text) l.text = extra.text;
  if (extra.radius) l.style.borderRadius = extra.radius + "px";
  if (extra.fontSize) l.style.fontSize = extra.fontSize + "px";
  if (extra.fontWeight) l.style.fontWeight = String(extra.fontWeight);
  if (extra.image) Object.assign(l.effects[0].fields, { type: "Image", image: extra.image, fit: "cover" });
  return l;
}

const words = "design canvas layer frame motion colour type grid photo card launch story studio review draft ship".split(" ");
const sentence = (n) => Array.from({ length: n }, () => words[Math.floor(rand() * words.length)]).join(" ");

/** One card: a frame holding a photo, a title, a caption, a tag pill with its label and two shapes. */
function card(page, parent, x, y, n, image) {
  const frame = layer("Frame", page, parent, x, y, 320, 300, { name: `Card ${n}`, color: "#f4f4f6", radius: 16 });
  return [
    frame,
    layer("Rectangle", page, frame.id, 12, 12, 296, 170, { name: "Photo", image, radius: 10 }),
    layer("Text", page, frame.id, 16, 194, 288, "fit", { name: "Title", text: sentence(4), fontSize: 20, fontWeight: 600, color: "#1d1d1f" }),
    layer("Text", page, frame.id, 16, 226, 288, "fit", { name: "Caption", text: sentence(14), fontSize: 13, color: "#55555a" }),
    layer("Rectangle", page, frame.id, 16, 266, 64, 22, { name: "Tag", color: "#5fc2ad", radius: 11 }),
    layer("Text", page, frame.id, 26, 268, "fit", "fit", { name: "Tag label", text: words[n % words.length], fontSize: 12, color: "#0b3b33" }),
    layer("Ellipse", page, frame.id, 272, 262, 32, 32, { name: "Avatar", color: "#b6a2e2" }),
  ];
}

function canvas(name, elements) {
  const doc = { version: 1, pages: [{ id: "bench", name: "Benchmark", background: "#202020" }], tokens: [], elements };
  const file = join(out, name + ".canvas.json");
  writeFileSync(file, JSON.stringify(doc));
  const kinds = {};
  for (const l of elements) kinds[l.kind] = (kinds[l.kind] ?? 0) + 1;
  console.log(`${file}: ${elements.length} layers ${JSON.stringify(kinds)}, ${(JSON.stringify(doc).length / 1e6).toFixed(1)} MB`);
}

// Small: one card (7 layers), a heading, a loose photo and a shape: 10 layers.
canvas("bench-small", [
  ...card("bench", null, 40, 120, 0, photo(640, 360, 0.3)),
  layer("Text", "bench", null, 40, 40, "fit", "fit", { name: "Heading", text: "Benchmark board", fontSize: 40, fontWeight: 700, color: "#fafafa" }),
  layer("Rectangle", "bench", null, 400, 120, 360, 240, { name: "Hero photo", image: photo(720, 480, 1.7), radius: 12 }),
  layer("Rectangle", "bench", null, 400, 380, 360, 40, { name: "Bar", color: "#e2cd80", radius: 8 }),
]);

// Large: 6 sections in a 3×2 grid, each a frame with a heading, a 3×3 grid of cards and a note: 6 × (1 + 1 + 9×7 + 1) = 396,
// plus 100 loose layers beside them (photos, shapes, text) for a page with both nesting and breadth.
const large = [];
const photos = Array.from({ length: 24 }, (_, i) => photo(640, 360, i * 0.7));
for (let s = 0; s < 6; s++) {
  const sx = (s % 3) * 1160, sy = Math.floor(s / 3) * 1280;
  const section = layer("Frame", "bench", null, sx, sy, 1080, 1200, { name: `Section ${s + 1}`, color: "#2c2c30", radius: 24 });
  large.push(section, layer("Text", "bench", section.id, 32, 28, "fit", "fit", { name: "Section title", text: `Section ${s + 1} — ${sentence(3)}`, fontSize: 32, fontWeight: 700, color: "#fafafa" }));
  for (let c = 0; c < 9; c++) large.push(...card("bench", section.id, 32 + (c % 3) * 344, 96 + Math.floor(c / 3) * 324, s * 9 + c, photos[(s * 9 + c) % photos.length]));
  large.push(layer("Text", "bench", section.id, 32, 1080, 1000, "fit", { name: "Note", text: sentence(40), fontSize: 14, color: "#c8c8cc" }));
}
for (let i = 0; i < 100; i++) {
  const x = 3520 + (i % 5) * 260, y = Math.floor(i / 5) * 128;
  const kind = i % 4;
  if (kind === 0) large.push(layer("Rectangle", "bench", null, x, y, 240, 112, { name: `Loose photo ${i}`, image: photos[i % photos.length], radius: 8 }));
  else if (kind === 1) large.push(layer("Text", "bench", null, x, y, 240, "fit", { name: `Loose text ${i}`, text: sentence(12), fontSize: 15, color: "#fafafa" }));
  else if (kind === 2) large.push(layer("Ellipse", "bench", null, x + 60, y, 112, 112, { name: `Loose dot ${i}`, color: ["#5fc2ad", "#b6a2e2", "#dfab81", "#e2cd80", "#78a8ce"][i % 5] }));
  else large.push(layer("Rectangle", "bench", null, x, y, 240, 112, { name: `Loose block ${i}`, color: "#78a8ce", radius: 14 }));
}
canvas("bench-large", large);
rmSync(scratch, { recursive: true, force: true });
