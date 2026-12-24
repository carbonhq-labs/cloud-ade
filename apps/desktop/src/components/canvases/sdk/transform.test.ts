import { expect, it } from "vitest";
import { boardLayerStyle, newLayer, readDocument, type Document, type Layer } from "../document";
import { exportSvg } from "../svgExport";
import { withBoxes } from "./doc";
import { flipSelection, localResize, parentSigns, snapProportionally, withDimension } from "./transform";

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
  expect(parentSigns(doc, child.id)).toEqual({ x: -1, y: 1 });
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
