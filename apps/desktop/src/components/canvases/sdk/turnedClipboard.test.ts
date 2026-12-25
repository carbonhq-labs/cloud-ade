// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { newEffect, newLayer, type Document, type Layer } from "../document";
import { pasteLayers, readLayers } from "../layerClipboard";
import { byId } from "./doc";
import { canvasEditor } from "./primitive";

// Nothing is drawn here, as for a layer culled off screen, so every place comes off the document.
// The corners are worked out with plain CSS matrices, apart from the helpers under test.
type Matrix = [number, number, number, number, number, number];
const times = ([a, b, c, d, e, f]: Matrix, [g, h, i, j, k, l]: Matrix): Matrix =>
  [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
const size = (l: Layer) => [parseFloat(l.style.width), parseFloat(l.style.height)];
function matrix(doc: Document, l: Layer): Matrix {
  const [w, h] = size(l), r = (parseFloat(l.style.rotate) * Math.PI) / 180, [sx, sy] = (l.style.scale ?? "1 1").split(" ").map(Number);
  const own = [[1, 0, 0, 1, l.x + w / 2, l.y + h / 2], [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0], [sx, 0, 0, sy, 0, 0], [1, 0, 0, 1, -w / 2, -h / 2]] as Matrix[];
  const parent = l.parent && byId(doc).get(l.parent);
  if (!parent) return own.reduce(times);
  const border = parseFloat(parent.effects.find((e) => e.kind === "Border")?.fields.width ?? "0");
  return [matrix(doc, parent), [1, 0, 0, 1, border, border] as Matrix, ...own].reduce(times);
}
/** Where a layer's corners show on the page: a vector's are its path's points, since a flip may be in its path. */
function corners(doc: Document, id: string) {
  const l = byId(doc).get(id)!, [w, h] = size(l), m = matrix(doc, l);
  const points = l.path ? l.path.d.match(/[\d.]+ [\d.]+/g)!.map((p) => p.split(" ").map(Number)) : [[0, 0], [w, 0], [0, h]];
  return points.map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
}
const off = (a: number[][], b: number[][]) => Math.max(...a.map(([x, y], i) => Math.hypot(x - b[i][0], y - b[i][1])));

const make = (kind: Layer["kind"], name: string, parent: Layer | null, x: number, y: number, style: Record<string, string>, more: Partial<Layer> = {}) => {
  const l = { ...newLayer(kind, "p", parent?.id ?? null, x, y), name, ...more };
  return { ...l, style: { ...l.style, ...style } };
};
const outer = make("Frame", "Outer", null, 300, 100, { width: "400px", height: "300px", rotate: "30deg" });
const border = (width: string) => ({ ...newEffect("Border"), fields: { ...newEffect("Border").fields, width } });
outer.effects.push(border("6px"));
const inner = make("Frame", "Inner", outer, 40, 50, { width: "200.5px", height: "160px", rotate: "20deg", scale: "-1 1" });
const upside = make("Frame", "Upside", inner, 10, 10, { width: "90px", height: "80px", scale: "1 -1" });
const other = make("Frame", "Other", null, 350, 120, { width: "300px", height: "300px", rotate: "-70deg", scale: "1 -1" });
const shapes = [
  make("Rectangle", "In a turned frame", outer, 20, 30, { width: "101px", height: "40px" }),
  make("Rectangle", "Nested", inner, 60, 20, { width: "51px", height: "30px", rotate: "12.5deg" }),
  make("Rectangle", "Flipped itself", inner, 70, 90, { width: "50px", height: "31px", rotate: "300deg", scale: "1 -1" }),
  make("Vector", "Vector", inner, 100, 100, { width: "60px", height: "50px", rotate: "15deg" }, { path: { d: "M0 0 L60 0 L60 20 L20 20 L20 50 L0 50 Z", width: 60, height: 50, fillRule: "nonzero" } }),
  make("Rectangle", "Flipped both ways", upside, 5, 5, { width: "33px", height: "20px", rotate: "7deg" }),
  make("Vector", "Vector flipped both ways", upside, 5, 30, { width: "60px", height: "50px" }, { path: { d: "M0 0 L60 0 L60 20 L20 20 L20 50 L0 50 Z", width: 60, height: 50, fillRule: "nonzero" } }),
];
const doc: Document = { version: 1, pages: [{ id: "p", name: "Page", background: "#fff" }], tokens: [], elements: [outer, inner, upside, other, ...shapes] };

// Straight frames with a border: one of whole pixels, and one inside it that puts its layers off them.
const card = make("Frame", "Card", null, 700, 500, { width: "300px", height: "200px" });
card.effects.push(border("6px"));
const fine = make("Frame", "Fine", card, 20, 30, { width: "200px", height: "120px" });
fine.effects.push(border("1.5px"));
const inCard = make("Rectangle", "In a bordered frame", card, 10, 15, { width: "50px", height: "20px" });
const inFine = make("Rectangle", "In a border of part of a pixel", fine, 12, 18, { width: "50px", height: "20px" });
const away = make("Rectangle", "Far away", null, 9000, 9000, { width: "50px", height: "20px" });
doc.elements.push(card, fine, inCard, inFine, away);

/** Copies `ids`, picks `into` and pastes, as the editor does. */
function copyPaste(ids: string[], into: string[], cut = false) {
  const { api, destroy } = canvasEditor({ id: "turned", document: doc });
  api.select(ids);
  const clip = readLayers(api.copy());
  if (cut) api.remove();
  api.select(into);
  const now = api.view().doc;
  const { layers, ids: pasted } = pasteLayers(clip, now.tokens, api.pasteTarget((id) => ids.includes(id)));
  destroy();
  return { doc: { ...now, elements: [...now.elements, ...layers] }, pasted };
}

for (const shape of [...shapes, inner, inCard, inFine, fine]) {
  it(`draws "${shape.name}" the same on the page, in another turned frame and in a bordered one`, () => {
    for (const into of [[], [other.id], [card.id]]) {
      const next = copyPaste([shape.id], into);
      expect(byId(next.doc).get(next.pasted[0])!.parent).toBe(into[0] ?? null);
      expect(off(corners(doc, shape.id), corners(next.doc, next.pasted[0]))).toBeLessThan(0.03);
    }
  });
}

it("keeps several copied layers, and cut ones, where they were", () => {
  const ids = [inner.id, shapes[0].id];
  for (const cut of [false, true]) {
    const next = copyPaste(ids, [], cut);
    expect(next.doc.elements.some((l) => l.id === inner.id)).toBe(!cut);
    ids.forEach((id, i) => expect(off(corners(doc, id), corners(next.doc, next.pasted[i]))).toBeLessThan(0.03));
  }
});

it("pastes beside the copied layer with the same coordinates, angle and path", () => {
  for (const shape of shapes) {
    const next = copyPaste([shape.id], [shape.id]);
    const twin = byId(next.doc).get(next.pasted[0])!;
    expect(twin).toMatchObject({ parent: shape.parent, x: shape.x, y: shape.y });
    expect([twin.style.rotate, twin.style.scale, twin.path?.d]).toEqual([shape.style.rotate, shape.style.scale, shape.path?.d]);
  }
});

it("leaves a vector's path alone where its frames flip it both ways", () => {
  const next = copyPaste([shapes[5].id], []);
  expect(byId(next.doc).get(next.pasted[0])!.path!.d).toBe(shapes[5].path!.d);
});

it("keeps whole pixels out of a border of whole pixels, and only then", () => {
  const place = (id: string) => {
    const next = copyPaste([id], []);
    const { x, y } = byId(next.doc).get(next.pasted[0])!;
    return [x, y];
  };
  expect(place(inCard.id)).toEqual([716, 521]);
  expect(place(inFine.id)).toEqual([739.5, 555.5]);
});

it("works out each parent once, however many layers it holds", () => {
  const frames: Layer[] = [];
  for (let i = 0; i < 8; i++) frames.push(make("Frame", `Deep ${i}`, frames[i - 1] ?? null, 5, 5, { rotate: "3deg" }));
  const reads = new Map<string, number>();
  for (const f of frames) {
    const { effects } = f;
    Object.defineProperty(f, "effects", { enumerable: true, get: () => (reads.set(f.id, (reads.get(f.id) ?? 0) + 1), effects) });
  }
  const held = Array.from({ length: 30 }, (_, i) => make("Rectangle", `Held ${i}`, frames[7], i, i, {}));
  const { api, destroy } = canvasEditor({ id: "deep", document: { ...doc, elements: [...frames, ...held] } });
  api.select(held.map((l) => l.id));
  reads.clear();
  api.copy();
  destroy();
  expect(frames.map((f) => reads.get(f.id))).toEqual(frames.map(() => 1));
});
