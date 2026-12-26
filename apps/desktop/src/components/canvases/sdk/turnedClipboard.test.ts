// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { newEffect, newLayer, readDocument, type Document, type Layer } from "../document";
import { pasteLayers, readLayers } from "../layerClipboard";
import { byId, drawnLayer, rowsOf, subtree } from "./doc";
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
const turned: Document = { version: 1, pages: [{ id: "p", name: "Page", background: "#fff" }], tokens: [], elements: [outer, inner, upside, other, ...shapes] };
const doc = turned;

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

/** Moves a row to be the first child of `into`, or the last layer on the page, as a drop in the layers list does. */
function dropRow(id: string, into: string | null, doc = turned) {
  const edits: Document[] = [];
  const { api, destroy } = canvasEditor({ id: "rows", document: doc, onDocumentChange: (next) => void edits.push(next) });
  const rows = rowsOf(doc, "p"), family = subtree(doc, [id]), rest = rows.filter((r) => !family.has(r.key));
  const at = rest.findIndex((r) => r.key === into);
  expect(api.tree.move(id, into ? rest[at + 1]?.key ?? null : null, into ? rest[at].depth + 1 : 0)).toBe(true);
  destroy();
  // One edit is one undo step.
  expect(edits.length).toBe(1);
  expect(byId(edits[0]).get(id)!.parent).toBe(into);
  return edits[0];
}

const plain = make("Frame", "Straight", null, 700, 40, { width: "200px", height: "200px" });
doc.elements.push(plain);
for (const shape of [...shapes, inner, plain]) {
  it(`keeps "${shape.name}" in place when its row moves to another parent`, () => {
    const targets = [null, outer.id, inner.id, other.id, plain.id].filter((t) => t !== shape.parent && !(t && subtree(doc, [shape.id]).has(t)));
    for (const into of targets) expect(off(corners(doc, shape.id), corners(dropRow(shape.id, into), shape.id))).toBeLessThan(0.03);
  });
}

it("takes on the turn between its two parents and no more", () => {
  const next = byId(dropRow(shapes[4].id, inner.id)).get(shapes[4].id)!, back = byId(dropRow(shapes[0].id, null)).get(shapes[0].id)!;
  expect([next.style.rotate, next.style.scale]).toEqual(["353deg", "1 -1"]);
  expect([back.style.rotate, back.style.scale]).toEqual(["30deg", undefined]);
});

it("moves a frame with a layer an older command put in it, which the document stores ahead of the frame", () => {
  const early = make("Rectangle", "Early", null, 5, 5, { width: "20px", height: "20px" });
  const late = make("Frame", "Late", null, 500, 500, { width: "100px", height: "100px" });
  const document: Document = { ...turned, elements: [{ ...early, parent: late.id }, late, plain] };
  for (const into of [plain.id, null]) {
    const next = dropRow(late.id, into, into ? document : { ...document, elements: document.elements.map((l) => (l.id === late.id ? { ...l, parent: plain.id } : l)) });
    expect(next.elements.map((l) => l.id).sort()).toEqual([early.id, late.id, plain.id].sort());
    expect(byId(next).get(early.id)).toMatchObject({ name: "Early", parent: late.id, x: 5, y: 5 });
  }
});

/** The editor with a row for every layer, which a drag of one needs. */
function withRows(document: Document) {
  const edits: Document[] = [];
  const { api, destroy } = canvasEditor({ id: "drops", document, onDocumentChange: (next) => void edits.push(next) });
  for (const l of document.elements) api.tree.bind(window.document.body.appendChild(window.document.createElement("div")), l.id);
  return { api, edits, destroy };
}

it("saves a canvas that opens again wherever a row is dropped", () => {
  const depths = rowsOf(turned, "p").length;
  let moved = 0;
  for (const { id } of turned.elements)
    for (let slot = 0; slot < depths; slot++)
      for (const depth of [0, 1, 9]) {
        const { api, edits, destroy } = withRows(turned);
        api.tree.grab(id);
        api.tree.place(slot, depth);
        api.tree.drop();
        destroy();
        moved += edits.length;
        for (const next of edits) expect(() => readDocument(JSON.stringify(next))).not.toThrow();
      }
  expect(moved).toBeGreaterThan(200);
});

it("puts a row beside a layer that is not a frame, never inside it", () => {
  const rect = shapes[0], { api, edits, destroy } = withRows(turned);
  const rows = rowsOf(turned, "p").filter((r) => r.key !== plain.id);
  api.tree.grab(plain.id);
  api.tree.place(rows.findIndex((r) => r.key === rect.id) + 1, 9);
  api.tree.drop();
  expect(byId(edits[0]).get(plain.id)!.parent).toBe(rect.parent);
  // A call from code has no draft to put right, so it is refused.
  expect(api.tree.move(other.id, plain.id, 9)).toBe(false);
  expect(edits.length).toBe(1);
  destroy();
});

it("leaves alone a size it has no way to measure", () => {
  const half = make("Rectangle", "Half", outer, 20, 30, { width: "50%", height: "auto" });
  const next = dropRow(half.id, null, { ...turned, elements: [...turned.elements, half] });
  expect(byId(next).get(half.id)!.style).toMatchObject({ width: "50%", height: "auto" });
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

/** The frames a page point is in, the last drawn first, as the browser's hit test answers. */
function under(doc: Document, x: number, y: number) {
  return doc.elements.filter((l) => {
    const [w, h] = size(l), [a, b, c, d, e, f] = matrix(doc, l), dx = x - e, dy = y - f, det = a * d - b * c;
    const at = [(d * dx - c * dy) / det, (a * dy - b * dx) / det];
    return l.kind === "Frame" && at[0] >= 0 && at[1] >= 0 && at[0] <= w && at[1] <= h;
  }).reverse().map((l) => l.id);
}

/** Draws with a tool from one page point to another, as a drag on the board does, and answers the new layer. `hits` is what the browser finds under a point. */
function drawn(tool: "Rectangle" | "Frame" | "Text" | "Line" | "Arrow" | "Ellipse", from: number[], to: number[], document = doc, hits = (x: number, y: number) => under(document, x, y)) {
  const { api, destroy } = canvasEditor({ id: "drawn", document });
  const board = window.document.createElement("div");
  const els = new Map(document.elements.map((l) => {
    const el = window.document.createElement("div");
    el.dataset.layer = l.id;
    board.append(el);
    return [l.id, el];
  }));
  window.document.elementsFromPoint = (x, y) => [...hits(x, y).map((id) => els.get(id)!), board];
  const event = ([x, y]: number[]) => ({ clientX: x, clientY: y, pointerId: 1 }) as PointerEvent;
  api.setTool(tool);
  api.startDrawing(event(from), board);
  api.followDrawing(event(to), true);
  const next = api.view().doc;
  destroy();
  return { doc: next, layer: next.elements.at(-1)! };
}
const bounds = (points: number[][]) => [Math.min, Math.max].flatMap((end) => [0, 1].map((axis) => end(...points.map((p) => p[axis]))));

const mirrored = { ...outer, id: "Mirrored", name: "Mirrored", style: { ...outer.style, scale: "-1 1", rotate: "200deg" } };
const bare = { ...outer, id: "Bare", name: "Turned, no border", effects: [] };
const flipped = { ...bare, id: "Flipped", name: "Flipped, no border", style: { ...outer.style, scale: "-1 1", rotate: "0deg" } };
const part = { ...card, id: "Part", name: "Part", effects: [border("1.5px")] };
// Both ends are inside each frame as the page shows it.
for (const [frame, from, to] of [[card, [720, 520], [790, 560]], [part, [720, 520], [790, 560]], [outer, [480, 240], [540, 270]], [mirrored, [480, 240], [540, 270]], [bare, [480, 240], [540, 270]], [flipped, [480, 240], [540, 270]]] as const) {
  it(`draws where the pointer went in the frame "${frame.name}"`, () => {
    const only = { ...doc, elements: [frame] };
    for (const [a, b] of [[from, to], [to, from]]) {
      for (const tool of ["Rectangle", "Frame", "Text", "Ellipse"] as const) {
        const { doc: next, layer } = drawn(tool, [...a], [...b], only);
        expect(layer.parent).toBe(frame.id);
        expect(off([bounds(corners(next, layer.id)).slice(0, 2), bounds(corners(next, layer.id)).slice(2)], [[...from], [...to]])).toBeLessThan(0.03);
      }
      const line = drawn("Line", [...a], [...b], only);
      expect(off(corners(line.doc, line.layer.id), [[...a], [...b]])).toBeLessThan(0.03);
    }
  });
}

it("draws into a turned frame where the page shows it, not where its unturned box is", () => {
  for (const effects of [outer.effects, []]) {
    const only = { ...doc, elements: [{ ...outer, effects, style: { ...outer.style, width: "400px", height: "40px", rotate: "90deg" } }] };
    // The box is 300 to 700 across and 100 to 140 down; turned, 480 to 520 across and -80 to 320 down.
    expect(drawn("Rectangle", [490, 200], [510, 260], only).layer.parent).toBe(outer.id);
    expect(drawn("Rectangle", [320, 110], [360, 130], only).layer).toMatchObject({ parent: null, x: 320, y: 110 });
  }
});

it("keeps every digit of what is drawn in a frame with no border and no turn", () => {
  const only = { ...doc, elements: [{ ...plain, x: 700.3 }] };
  const { layer } = drawn("Arrow", [740, 80], [803, 83], only);
  expect(layer.parent).toBe(plain.id);
  // An arrow's head reaches past its line by a long fraction, which rounding would cut.
  expect(layer.y).not.toBe(Math.round(layer.y * 100) / 100);
  expect(layer).toEqual({ ...drawnLayer(only, "p", "Arrow", { x: 740, y: 80 }, { x: 63, y: 3 }, { id: plain.id, origin: { x: 700.3, y: plain.y } }), id: layer.id, effects: layer.effects });
});

it("draws into the innermost frame under the press, past what covers it, groups and locked frames", () => {
  const into = (elements: Layer[], hits: Layer[]) => {
    const parents = (["Rectangle", "Text", "Ellipse"] as const).map((tool) =>
      drawn(tool, [740, 550], [780, 580], { ...doc, elements }, () => hits.map((l) => l.id)).layer.parent);
    expect(new Set(parents).size).toBe(1);
    return parents[0];
  };
  const cover = make("Rectangle", "Cover", null, 700, 500, { width: "300px", height: "200px" });
  const group = make("Frame", "Group", fine, 0, 0, { width: "50px", height: "50px" }, { group: true });
  expect(into([card, fine], [fine, card])).toBe(fine.id);
  expect(into([card, fine, cover], [cover, fine, card])).toBe(fine.id);
  expect(into([card, fine, group], [group, fine, card])).toBe(fine.id);
  expect(into([{ ...group, parent: null }], [group])).toBeNull();
  expect(into([card, { ...fine, locked: true }], [fine, card])).toBe(card.id);
  expect(into([{ ...card, locked: true }, fine], [fine, card])).toBeNull();
  // A frame drawn away from the point is not under it, whatever the document says of its place.
  expect(into([card, fine], [])).toBeNull();
});

it("keeps to the frame under the press wherever the drag ends, and looks for it once", () => {
  let asked = 0;
  const once = () => (asked++ ? [] : [card.id]);
  expect(drawn("Rectangle", [720, 520], [1400, 600], { ...doc, elements: [card] }, once).layer.parent).toBe(card.id);
  expect(asked).toBe(1);
});

it("puts a layer larger than the frame under the press into one round it with room, else onto the page", () => {
  const into = (to: number[], elements: Layer[] = [card, fine], hits = [fine, card]) =>
    drawn("Rectangle", [740, 550], to, { ...doc, elements }, () => hits.map((l) => l.id)).layer.parent;
  // Fine is 200 by 120 and Card, round it, 300 by 200.
  expect(into([940, 670])).toBe(fine.id);
  expect(into([941, 671])).toBe(card.id);
  expect(into([1041, 751])).toBeNull();
  expect(into([2000, 600])).toBe(fine.id);
  expect(into([760, 2000])).toBe(fine.id);
  // A click has no size of its own.
  expect(into([740, 550], [{ ...card, style: { ...card.style, width: "30px", height: "30px" } }], [card])).toBe(card.id);
  // A frame behind the one pressed is not round it, and one not shown at the press is no place either.
  const behind = make("Frame", "Behind", null, 600, 400, { width: "900px", height: "900px" });
  expect(into([1041, 751], [behind, card, fine], [fine, card, behind])).toBeNull();
  expect(into([941, 671], [card, fine], [fine])).toBeNull();
});
