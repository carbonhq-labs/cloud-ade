import { expect, it } from "vitest";
import { boardLayerStyle, newLayer, readDocument, type Document, type Layer } from "../document";
import { exportSvg } from "../svgExport";
import { withBoxes } from "./doc";
import { paintBounds } from "./paintBounds";
import { boardAngle, flipSelection, localResize, outgrows, parentTransform, snapProportionally, withDimension } from "./transform";

function documentWith(...elements: Layer[]): Document {
  return { version: 1, pages: [{ id: "p", name: "Page", background: "#fff" }], elements, tokens: [] };
}

const left = newLayer("Rectangle", "p", null, 10, 20);
const right = newLayer("Text", "p", null, 100, 20);
const boxes = (id: string) => id === left.id
  ? { left: 10, top: 20, right: 40, bottom: 60 }
  : { left: 100, top: 20, right: 160, bottom: 60 };

it("reflects unequal layers about one center and restores their positions on the next flip", () => {
  const ids = [left.id, right.id];
  const flipped = flipSelection(documentWith(left, right), ids, true, boxes);
  expect(flipped.elements.map(l => l.x)).toEqual([130, 10]);
  expect(flipped.elements.map(l => l.style.scale)).toEqual(["-1 1", "-1 1"]);
  const back = flipSelection(flipped, ids, true, id => {
    const box = boxes(id);
    return { ...box, left: 170 - box.right, right: 170 - box.left };
  });
  expect(back.elements).toEqual([left, right]);
});

it("reflects an ancestor once, preserving the child's coordinates, rotation and flow", () => {
  const parent = newLayer("Frame", "p", null, 0, 0);
  parent.style.rotate = "30deg";
  parent.style.display = "flex";
  const child = { ...left, parent: parent.id };
  const doc = documentWith(parent, child);
  const flipped = flipSelection(doc, [child.id, parent.id], false, boxes);
  expect(flipped.elements[1]).toBe(child);
  expect(flipped.elements[0].style).toMatchObject({ rotate: "330deg", scale: "1 -1" });
  expect(boardLayerStyle(flipped.elements[0], [], false).scale).toBe("1 -1");
  expect(exportSvg(flipped, parent.id)).toContain("scale(1 -1)");
  expect(readDocument(JSON.stringify(flipped))).toEqual(flipped);
});

it("keeps the aspect through edits from either axis, a token, and a save", () => {
  const layer = { ...left, lockedRatio: 1.5 };
  const tokens = [{ id: "width", name: "Width", kind: "Spacing" as const, value: "150px" }];
  const resized = withDimension(layer, "width", "@width", tokens);
  expect(resized.style).toMatchObject({ width: "@width", height: "100px" });
  const doc = readDocument(JSON.stringify({ ...documentWith(resized), tokens }));
  expect(withDimension(doc.elements[0], "height", "50px", tokens).style).toMatchObject({ width: "75px", height: "50px" });
  expect(() => readDocument(JSON.stringify(documentWith({ ...layer, lockedRatio: -1 })))).toThrow();
});

it("keeps the opposite corner or edge midpoint fixed when snapping", () => {
  const box = { x: 10, y: 20, width: 120, height: 60 };
  const edges = { left: -4, top: -5, right: 0, bottom: 0 };
  expect(snapProportionally(box, "nw", edges)).toEqual({ x: 6, y: 18, width: 124, height: 62 });
  expect(snapProportionally(box, "w", { ...edges, top: 0 })).toEqual({ x: 6, y: 19, width: 124, height: 62 });
  const doc = documentWith({ ...left, lockedRatio: 2 });
  const next = withBoxes(doc, { [left.id]: { ...box, height: 40 } }, true);
  expect(next.elements[0].lockedRatio).toBe(3);
});

it("maps drags and resize anchors through mirrored frames", () => {
  const frame = newLayer("Frame", "p", null, 0, 0);
  frame.style.scale = "-1 1";
  const child = { ...left, parent: frame.id };
  const doc = documentWith(frame, child);
  const from = { x: 10, y: 20, width: 30, height: 40 };
  expect(parentTransform(doc, child.id)).toEqual({ x: -1, y: 1, angle: 0 });
  expect(localResize(doc, child.id, from, { ...from, width: 44 })).toEqual({ ...from, x: -4, width: 44 });
  expect(localResize(doc, child.id, from, { ...from, x: 5, width: 35 })).toEqual({ ...from, width: 35 });
});

it("leaves auto layout placement to its frame while reflecting each child's content", () => {
  const frame = newLayer("Frame", "p", null, 0, 0);
  frame.style.display = "flex";
  const doc = documentWith(frame, { ...left, parent: frame.id }, { ...right, parent: frame.id });
  const result = flipSelection(doc, [left.id, right.id], true, boxes);
  expect(result.elements.slice(1).map(l => [l.x, l.style.scale])).toEqual([[10, "-1 1"], [100, "-1 1"]]);
});

it("mirrors the board positions of siblings in a rotated frame and reverses the edit", () => {
  const frame = newLayer("Frame", "p", null, 0, 0);
  frame.style.rotate = "90deg";
  const a = { ...left, parent: frame.id, x: 20, y: 100 };
  const b = { ...right, parent: frame.id, x: 20, y: 0 };
  const ids = [a.id, b.id];
  const rect = (x: number) => ({ left: x, right: x + 20, top: 20, bottom: 40 });
  const doc = documentWith(frame, a, b);
  const next = flipSelection(doc, ids, true, id => rect(id === a.id ? 0 : 100));
  expect(next.elements.slice(1).map(l => [l.x, l.y])).toEqual([[20, 0], [20, 100]]);
  expect(boardAngle(next, a.id)).toBe(270);
  expect(flipSelection(next, ids, true, id => rect(id === a.id ? 100 : 0))).toEqual(doc);
});

it("accounts for an outer mirror when reflecting a rotated descendant", () => {
  const frame = newLayer("Frame", "p", null, 0, 0);
  frame.style.scale = "-1 1";
  const nested = newLayer("Frame", "p", frame.id, 0, 0);
  nested.style.rotate = "30deg";
  const doc = documentWith(frame, nested, { ...left, parent: nested.id });
  expect(boardAngle(doc, left.id)).toBe(-30);
  const next = flipSelection(doc, [left.id], false, boxes);
  expect((boardAngle(next, left.id) + 360) % 360).toBe(30);
});

it("reflects a child's overflow before rotating the frame for viewport culling", () => {
  const frame = newLayer("Frame", "p", null, 10, 20);
  Object.assign(frame.style, { width: "100px", height: "100px", overflow: "visible", scale: "1 -1", rotate: "90deg" });
  const child = newLayer("Rectangle", "p", frame.id, 20, 150);
  Object.assign(child.style, { width: "40px", height: "10px" });
  const bounds = paintBounds(frame, new Map([[frame.id, [child]]]), [])!;
  expect(bounds.x).toBeCloseTo(10);
  expect(bounds.y).toBeCloseTo(20);
  expect(bounds.w).toBeCloseTo(160);
  expect(bounds.h).toBeCloseTo(100);
});

it("reads a rotate of none as no turn, and a flip leaves it", () => {
  const [plain, none] = [left, { ...left, style: { ...left.style, rotate: "none" } }];
  const read = (l: Layer) => [boardAngle(documentWith(l), l.id), exportSvg(documentWith(l), l.id), paintBounds(l, new Map(), []), parentTransform(documentWith(l, { ...right, parent: l.id }), right.id)];
  expect(read(none)).toEqual(read(plain));
  expect(readDocument(JSON.stringify(documentWith(none))).elements[0].style.rotate).toBe("none");
  const once = flipSelection(documentWith(none), [none.id], true, boxes);
  expect(flipSelection(once, [none.id], true, boxes).elements).toEqual([none]);
});

it("calls a layer larger than a frame only where it is both wider and taller, along the frame's own sides", () => {
  const box = (width: number, height: number) => ({ style: { width: width + "px", height: height + "px" } });
  const turn = (angle: number, x = 1) => ({ x, y: 1, angle });
  expect(outgrows(box(81, 53), { width: 80, height: 52 })).toBe(true);
  expect(outgrows(box(80, 52), { width: 80, height: 52 })).toBe(false);
  expect(outgrows(box(900, 52), { width: 80, height: 52 })).toBe(false);
  expect(outgrows(box(80, 900), { width: 80, height: 52 })).toBe(false);
  // Turned a quarter, the layer's height runs along the frame's width.
  expect(outgrows(box(80, 52), { width: 60, height: 40 }, turn(90))).toBe(false);
  expect(outgrows(box(80, 52), { width: 45, height: 70 }, turn(-90, -1))).toBe(true);
  expect(outgrows(box(80, 52), { width: 80, height: 52 }, turn(180))).toBe(false);
  // A path counts by its own points: a line along a frame's side is only long.
  const line = { ...box(100, 100), path: { d: "M0 0 L100 100", width: 100, height: 100, fillRule: "nonzero" as const } };
  expect(outgrows(line, { width: 50, height: 50 })).toBe(true);
  expect(outgrows(line, { width: 50, height: 50 }, turn(45))).toBe(false);
});
