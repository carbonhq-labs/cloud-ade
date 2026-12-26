import { expect, it } from "vitest";
import { newLayer, type Document, type Layer } from "../document";
import { boxOf, drawnLayer, duplicate, place, placeOfRow, remove, reorder, reparent, rowsOf, shownRows, takesLayers, topmost, underFrames, withBoxes, withPositions } from "./doc";

const named = (layer: Layer, name: string) => ({ ...layer, name });
const frame = named(newLayer("Frame", "p", null, 100, 50), "frame");
const inner = named(newLayer("Frame", "p", frame.id, 20, 10), "inner");
const leaf = named(newLayer("Rectangle", "p", inner.id, 5, 5), "leaf");
const loose = named(newLayer("Rectangle", "p", null, 400, 300), "loose");
const text = named(newLayer("Text", "p", null, 0, 0), "text");
const other = named(newLayer("Rectangle", "q", null, 0, 0), "other page");
const doc: Document = { version: 1, pages: [], tokens: [], elements: [frame, inner, leaf, loose, text, other] };
const names = (d: Document) => d.elements.map((l) => l.name).join(",");
const find = (d: Document, name: string) => d.elements.find((l) => l.name === name)!;

it("lists a page's rows depth-first in paint order", () => {
  expect(rowsOf(doc, "p")).toEqual([
    { key: frame.id, depth: 0 },
    { key: inner.id, depth: 1 },
    { key: leaf.id, depth: 2 },
    { key: loose.id, depth: 0 },
    { key: text.id, depth: 0 },
  ]);
});

it("hides what sits under a closed layer, and keeps a carried block showing inside one", () => {
  const rows = rowsOf(doc, "p");
  const flags = (open: string[], moving?: string[]) =>
    shownRows(rows, new Set(open), moving).map((r) => `${doc.elements.find((l) => l.id === r.key)!.name}${r.parent ? (r.open ? "-" : "+") : ""}`);
  expect(flags([])).toEqual(["frame+", "loose", "text"]);
  expect(flags([frame.id])).toEqual(["frame-", "inner+", "loose", "text"]);
  expect(flags([frame.id, inner.id])).toEqual(["frame-", "inner-", "leaf", "loose", "text"]);
  // An open layer under a closed one still hides.
  expect(flags([inner.id])).toEqual(["frame+", "loose", "text"]);
  // A drag carrying `inner` shows it, by its own fold, though `frame` is closed; what follows hides again.
  const carried = [...rows.slice(0, 1), ...rows.slice(1, 3), { key: text.id, depth: 1 }, rows[3]];
  expect(shownRows(carried, new Set(), [inner.id, leaf.id]).map((r) => r.key)).toEqual([frame.id, inner.id, loose.id]);
});

it("takes a dragged block out of layers that hold nothing, with what is under it", () => {
  const rows = [["frame", 0], ["rect", 1], ["moved", 2], ["inside", 3], ["last", 0]].map(([key, depth]) => ({ key: key as string, depth: depth as number }));
  const depths = (holds: string[]) => underFrames(rows, ["moved", "inside"], (k) => holds.includes(k)).map((r) => r.depth).join("");
  expect(depths(["frame", "rect"])).toBe("01230");
  expect(depths(["frame"])).toBe("01120");
  expect(depths([])).toBe("01010");
  expect(placeOfRow(rows, "moved")).toEqual({ parent: "rect", level: 3, position: 1, total: 1 });
  expect(placeOfRow(rows, "last")).toEqual({ parent: undefined, level: 1, position: 2, total: 2 });
});

it("puts a dragged block above or below a layer that takes none in, never between its children", () => {
  const rows = [["shut", 0], ["one", 1], ["moved", 1], ["two", 1], ["three", 1], ["last", 0]].map(([key, depth]) => ({ key: key as string, depth: depth as number }));
  const to = (from: typeof rows, up?: boolean) => underFrames(from, ["moved"], () => false, up).map((r) => r.key + r.depth).join(" ");
  expect(to(rows, true)).toBe("moved0 shut0 one1 two1 three1 last0");
  expect(to(rows, false)).toBe("shut0 one1 two1 three1 moved0 last0");
  // A pointer goes to the nearer side.
  expect(to(rows)).toBe("moved0 shut0 one1 two1 three1 last0");
  expect(to([rows[0], rows[1], rows[3], rows[2], rows[4], rows[5]])).toBe("shut0 one1 two1 three1 moved0 last0");
});

it("drops keys an ancestor already carries", () => {
  expect(topmost(doc, [leaf.id, frame.id, loose.id])).toEqual([frame.id, loose.id]);
});

it("moves a layer among its new siblings, as it is told to read there", () => {
  const out = reparent(doc, leaf.id, null, 0, { ...leaf, x: 125, y: 65 });
  expect(find(out, "leaf")).toMatchObject({ parent: null, x: 125, y: 65 });
  expect(names(out)).toBe("leaf,frame,inner,loose,text,other page");

  const into = reparent(doc, loose.id, inner.id, 1);
  expect(find(into, "loose")).toMatchObject({ parent: inner.id, x: 400, y: 300 });
  expect(names(into)).toBe("frame,inner,leaf,loose,text,other page");
});

it("moves a frame with everything inside it", () => {
  const out = reparent(doc, frame.id, null, 3);
  expect(names(out)).toBe("loose,text,frame,inner,leaf,other page");
  expect(find(out, "leaf").parent).toBe(inner.id);
});

it("removes a layer with its descendants and nothing else", () => {
  expect(names(remove(doc, [inner.id]))).toBe("frame,loose,text,other page");
});

it("duplicates a subtree under fresh ids, right after the original", () => {
  const { doc: out, copies } = duplicate(doc, [frame.id]);
  expect(names(out)).toBe("frame,inner,leaf,frame copy,inner,leaf,loose,text,other page");
  const copy = out.elements.find((l) => l.id === copies[0])!;
  expect(copy).toMatchObject({ x: 116, y: 66, parent: null });
  const copiedInner = out.elements.find((l) => l.parent === copy.id)!;
  expect(copiedInner.id).not.toBe(inner.id);
  expect(new Set(out.elements.map((l) => l.id)).size).toBe(out.elements.length);
});

it("writes only the boxes and positions that changed, and leaves content-sized text alone", () => {
  expect(withPositions(doc, { [loose.id]: { x: 400, y: 300 } }).elements[3]).toBe(loose);
  expect(find(withPositions(doc, { [loose.id]: { x: 10.4, y: 300 } }), "loose").x).toBe(10);

  expect(text.style.height).toBe("fit-content");
  expect(boxOf(text, { width: 80, height: 22 })).toEqual({ x: 0, y: 0, width: 120, height: 22 });
  expect(withBoxes(doc, {}).elements[4]).toBe(text);
  const sized = find(withBoxes(doc, { [loose.id]: { x: 400, y: 300, width: 64.6, height: 10 } }), "loose");
  expect(sized.style).toMatchObject({ width: "65px", height: "10px" });
});

const host = { id: frame.id, origin: { x: 100, y: 50 } };

it("places a new layer inside the frame it is given, in that frame's coordinates", () => {
  const within = place(doc, "p", "Rectangle", { x: 130, y: 70 }, undefined, host);
  expect(within).toMatchObject({ parent: frame.id, x: 30, y: 20 });
  expect(place(doc, "p", "Rectangle", { x: 900, y: 900 })).toMatchObject({ parent: null, x: 900, y: 900 });
});

it("draws a dragged box from whichever corner the drag ended at, and a shape as a sized vector", () => {
  expect(drawnLayer(doc, "p", "Rectangle", { x: 900, y: 900 }, { x: -90, y: -60 })).toMatchObject({
    parent: null, x: 810, y: 840, style: expect.objectContaining({ width: "90px", height: "60px" }),
  });
  const ellipse = drawnLayer(doc, "p", "Ellipse", { x: 130, y: 70 }, { x: 40, y: 20 }, host);
  expect(ellipse).toMatchObject({ kind: "Vector", parent: frame.id, x: 30, y: 20, name: "Ellipse 1" });
  expect(ellipse.path).toMatchObject({ width: 40, height: 20 });
});

it("lets a frame take new layers, but not a group, a shape or anything locked or hidden", () => {
  const group = { ...named(newLayer("Frame", "p", inner.id, 0, 0), "group"), group: true as const };
  const deep = named(newLayer("Frame", "p", group.id, 0, 0), "deep");
  const nested = { ...doc, elements: [...doc.elements, group, deep] };
  const takes = (d: Document) => d.elements.filter((l) => takesLayers(d, l.id)).map((l) => l.name).join();
  expect(takes(nested)).toBe("frame,inner,deep");
  expect(takes({ ...nested, elements: nested.elements.map((l) => (l.id === inner.id ? { ...l, locked: true as const } : l)) })).toBe("frame");
  const hide = (id: string) => ({ ...nested, elements: nested.elements.map((l) => (l.id === id ? { ...l, style: { ...l.style, visibility: "hidden" } } : l)) });
  expect(takes(hide(inner.id))).toBe("frame");
  expect(takes(hide(frame.id))).toBe("");
  expect(takes(hide(group.id))).toBe("frame,inner");
  expect(takesLayers(doc, "gone")).toBe(false);
});

const stack = (letters: string): Document => ({
  ...doc,
  elements: [...letters].map((name) => ({ ...newLayer("Rectangle", "p", null, 0, 0), id: name, name })),
});

it("steps a layer past one sibling, and to either end", () => {
  const abcd = stack("abcd");
  expect(names(reorder(abcd, ["b"], "forward"))).toBe("a,c,b,d");
  expect(names(reorder(abcd, ["b"], "backward"))).toBe("b,a,c,d");
  expect(names(reorder(abcd, ["b"], "front"))).toBe("a,c,d,b");
  expect(names(reorder(abcd, ["c"], "back"))).toBe("c,a,b,d");
});

it("restacks several layers together in their own order, however they were picked", () => {
  const abcde = stack("abcde");
  expect(names(reorder(abcde, ["d", "a"], "forward"))).toBe("b,a,c,e,d");
  expect(names(reorder(abcde, ["b", "a"], "forward"))).toBe("c,a,b,d,e");
  expect(names(reorder(abcde, ["e", "d"], "forward"))).toBe("a,b,c,d,e");
  expect(names(reorder(abcde, ["e", "b"], "backward"))).toBe("b,a,c,e,d");
  expect(names(reorder(abcde, ["c", "a"], "front"))).toBe("b,d,e,a,c");
  expect(names(reorder(abcde, ["e", "c"], "back"))).toBe("c,e,a,b,d");
});

it("answers the same document when a layer has nowhere to go, so no undo step is made", () => {
  const abc = stack("abc");
  expect(reorder(abc, ["c"], "forward")).toBe(abc);
  expect(reorder(abc, ["c"], "front")).toBe(abc);
  expect(reorder(abc, ["a"], "backward")).toBe(abc);
  expect(reorder(abc, ["a", "b", "c"], "back")).toBe(abc);
  expect(reorder(abc, [], "front")).toBe(abc);
});

it("restacks inside each parent, taking children along and leaving other pages alone", () => {
  expect(names(reorder(doc, [frame.id], "front"))).toBe("loose,text,frame,inner,leaf,other page");
  // A child picked with its frame moves with the frame, not inside it.
  expect(names(reorder(doc, [frame.id, inner.id], "forward"))).toBe("loose,frame,inner,leaf,text,other page");
  const sibling = named(newLayer("Rectangle", "p", frame.id, 0, 0), "sibling");
  const mixed = { ...doc, elements: [...doc.elements, sibling] };
  const next = reorder(mixed, [inner.id, loose.id], "front");
  expect(rowsOf(next, "p").map((r) => next.elements.find((l) => l.id === r.key)!.name))
    .toEqual(["frame", "sibling", "inner", "leaf", "text", "loose"]);
  expect(find(next, "inner")).toBe(inner);
});
