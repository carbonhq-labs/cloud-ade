// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { run, render } from "./agentCommands.js";
import { newLayer, readDocument } from "./document";
import { reparent } from "./sdk/doc";
import { flipSelection } from "./sdk/transform";

const page = "page-1";
const documentWith = (...elements) => ({
  version: 1, pages: [{ id: page, name: "Page", background: "#fff" }, { id: "page-2", name: "Other", background: "#fff" }], tokens: [], elements,
});
const layer = (id, kind = "Rectangle", parent = null, x = 0, y = 0) => ({ ...newLayer(kind, page, parent, x, y), id, name: id });
const command = args => JSON.stringify({ group: "layer", args });
const raw = doc => JSON.stringify(doc);
function edit(doc, args) {
  const { data, content } = JSON.parse(run(raw(doc), command(args)));
  return { data, doc: readDocument(content) };
}
const siblings = (doc, parent = null) => doc.elements.filter(l => l.parent === parent).map(l => l.id).join("");

it.each([
  [{ to: "forward" }, "acbd"], [{ to: "backward" }, "bacd"], [{ to: "front" }, "acdb"], [{ to: "back" }, "bacd"],
  [{ before: "a" }, "bacd"], [{ before: "c" }, "abcd"], [{ before: "d" }, "acbd"],
  [{ after: "a" }, "abcd"], [{ after: "c" }, "acbd"], [{ after: "d" }, "acdb"],
])("restacks a layer among its siblings with %o", (place, order) => {
  const doc = documentWith(layer("a"), layer("b", "Frame", null, 0.1, 0.7), layer("x", "Text", "b"), layer("c", "Frame"), layer("y", "Text", "c"), layer("d"));
  const next = edit(doc, { op: "order", id: "b", ...place });
  expect(next.data).toEqual({ id: "b" });
  expect(siblings(next.doc)).toBe(order);
  expect(next.doc.elements.toSorted((a, b) => a.id.localeCompare(b.id))).toEqual(readDocument(raw(doc)).elements.toSorted((a, b) => a.id.localeCompare(b.id)));
});

it("lands where the editor's layers panel would drop it", () => {
  const doc = documentWith(layer("f", "Frame"), layer("a", "Frame", "f"), layer("x", "Text", "a"), layer("b", "Rectangle", "f"), layer("c", "Rectangle", "f"));
  expect(edit(doc, { op: "order", id: "a", after: "b" }).doc.elements).toEqual(readDocument(raw(reparent(doc, "a", "f", 1))).elements);
});

it("keeps every layer when a child is stored ahead of its parent, and stops at either end", () => {
  const doc = documentWith(layer("x", "Text", "b"), layer("a"), layer("b", "Frame"));
  const next = edit(doc, { op: "order", id: "b", to: "back" }).doc;
  expect(siblings(next)).toBe("ba");
  expect(siblings(next, "b")).toBe("x");
  expect(edit(doc, { op: "order", id: "b", to: "forward" }).doc.elements.map(l => l.id)).toEqual(["x", "a", "b"]);
});

it("refuses a neighbour that is not a sibling", () => {
  const doc = documentWith(layer("f", "Frame"), layer("a", "Rectangle", "f"), layer("b"), { ...layer("p"), page: "page-2" });
  for (const before of ["a", "b", "p"]) expect(() => edit(doc, { op: "order", id: "b", before })).toThrow(/sibling/);
  expect(() => edit(doc, { op: "order", id: "b", before: "missing" })).toThrow(/Unknown Canvas ID/);
  expect(() => edit(doc, { op: "order", id: "b" })).toThrow(/forward, backward/);
});

it.each(["Frame", "Rectangle", "Text", "React", "Vector"])("flips a %s as the inspector does, inside a turned and mirrored frame", kind => {
  const parent = layer("f", "Frame");
  Object.assign(parent.style, { rotate: "30deg", scale: "-1 1" });
  const child = layer("a", kind, "f", 12, 8);
  child.style.rotate = "20deg";
  const doc = documentWith(parent, child);
  for (const direction of ["horizontal", "vertical"]) {
    const next = edit(doc, { op: "flip", id: "a", direction }).doc;
    expect(next).toEqual(readDocument(raw(flipSelection(doc, ["a"], direction === "horizontal", () => undefined))));
    expect(next.elements[1]).not.toEqual(readDocument(raw(doc)).elements[1]);
    expect(edit(next, { op: "flip", id: "a", direction }).doc.elements[1]).toEqual(readDocument(raw(doc)).elements[1]);
  }
  expect(() => edit(doc, { op: "flip", id: "a", direction: "sideways" })).toThrow(/horizontal or vertical/);
});

it("styles several layers at once, or none", () => {
  const vector = layer("v", "Vector");
  const doc = documentWith(layer("a"), vector, layer("c"));
  const next = edit(doc, { op: "style", id: "a", property: "width=50px", value: "opacity=40%", also: ["v", "a"] });
  expect(next.data).toEqual({ ids: ["a", "v"] });
  expect(next.doc.elements.map(l => [l.style.width, l.style.opacity])).toEqual([["50px", "40%"], ["50px", "40%"], [doc.elements[2].style.width, doc.elements[2].style.opacity]]);
  expect(next.doc.elements[1].path.width).toBe(50);
  expect(edit(doc, { op: "style", id: "a", property: "opacity", value: "40%" }).data).toEqual({ id: "a" });
  expect(() => edit(doc, { op: "style", id: "a", property: "opacity", value: "40%", also: ["missing"] })).toThrow(/Unknown Canvas ID/);
});

it("removes several layers with their children, one inside another included", () => {
  const doc = documentWith(layer("f", "Frame"), layer("a", "Frame", "f"), layer("x", "Text", "a"), layer("b"), layer("c"));
  const next = edit(doc, { op: "remove", id: "a", also: ["f", "b"] });
  expect(next.data).toEqual({ ids: ["a", "f", "b"] });
  expect(siblings(next.doc)).toBe("c");
  expect(next.doc.elements).toHaveLength(1);
  expect(() => edit(doc, { op: "remove", id: "a", also: ["missing"] })).toThrow(/Unknown Canvas ID/);
});

async function wrap(doc, op, ...ids) {
  Object.defineProperty(document, "fonts", { configurable: true, value: { load: async () => [] } });
  const { data, content } = JSON.parse(await render(raw(doc), command({ op, ids }), "", [800, 600]));
  return { data, doc: readDocument(content) };
}

it("groups and frames layers where they stand, one wrapper per parent", async () => {
  const at = (id, parent, x, y) => { const l = layer(id, "Rectangle", parent, x, y); Object.assign(l.style, { width: "40px", height: "20px" }); return l; };
  const doc = documentWith(at("a", null, 10, 20), at("b", null, 100, 60), layer("f", "Frame"), at("c", "f", 5, 5), at("d", "f", 50, 5));
  const { data, doc: next } = await wrap(doc, "group", "b", "a", "c", "d");
  const [outer, inner] = data.ids.map(id => next.elements.find(l => l.id === id));
  expect(outer).toMatchObject({ kind: "Frame", group: true, name: "Group", parent: null, x: 10, y: 20, style: { width: "130px", height: "60px" } });
  expect(inner).toMatchObject({ group: true, parent: "f", x: 5, y: 5, style: { width: "85px" } });
  expect(next.elements.filter(l => l.parent === outer.id).map(l => [l.id, l.x, l.y])).toEqual([["a", 0, 0], ["b", 90, 40]]);
  const framed = await wrap(doc, "frame", "a", "b");
  const frame = framed.doc.elements.find(l => l.id === framed.data.ids[0]);
  expect(frame).toMatchObject({ kind: "Frame", name: "Frame", x: 10, y: 20 });
  expect(frame.group).toBeUndefined();
});

it("refuses to wrap one layer, layers of two pages, or one that is missing", async () => {
  const doc = documentWith(layer("a"), { ...layer("p"), page: "page-2" });
  await expect(wrap(doc, "group", "a", "a")).rejects.toThrow(/two or more/);
  await expect(wrap(doc, "group", "a", "p")).rejects.toThrow(/one page/);
  await expect(wrap(doc, "frame", "a", "missing")).rejects.toThrow(/Unknown layer/);
});

it("refuses a wrap that needs the size of a React layer which hugs, and allows one that does not", async () => {
  const react = layer("r", "React");
  react.style.height = "fit-content";
  await expect(wrap(documentWith(layer("a"), react), "group", "a", "r")).rejects.toThrow(/only the open board can measure/);
  expect((await wrap(documentWith(layer("a"), layer("b"), react), "group", "a", "b")).data.ids).toHaveLength(1);
});
