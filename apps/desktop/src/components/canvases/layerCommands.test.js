// @vitest-environment happy-dom
import { applyAttrs, attrs, bind } from "@ui-sdk/core/renderer";
import { expect, it, vi } from "vitest";
import { run, render } from "./agentCommands.js";
import { importHtml } from "./htmlImport.js";
import { newLayer, readDocument } from "./document";
import { reparent } from "./sdk/doc";
import { canvasEditor } from "./sdk/primitive";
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

it("points at --also when a further layer is named without it", () => {
  const doc = documentWith(layer("a"), layer("b"), layer("c"), layer("width"));
  for (const words of [{ property: "b", value: "opacity=60%" }, { property: "b", value: "c", pairs: ["opacity=60%"] }, { property: "b" },
    { property: "opacity=60%", value: "b" }, { property: "opacity=60%", value: "gap=1px", pairs: ["b"] }])
    expect(() => edit(doc, { op: "style", id: "a", ...words })).toThrow("b is a layer, not a style. To style it too, use --also b.");
  expect(() => edit(doc, { op: "style", id: "a", property: "bogus", value: "1px" })).toThrow("Unsupported style property: bogus");
  expect(edit(doc, { op: "style", id: "a", property: "width", value: "7px" }).doc.elements[0].style.width).toBe("7px");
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

it("gives what the editor's own Group, Frame, Flip and stacking give", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const at = (id, kind, parent, x, y) => { const l = layer(id, kind, parent, x, y); Object.assign(l.style, { width: "40px", height: "20px" }); return l; };
  const doc = readDocument(raw(documentWith(layer("f", "Frame"), at("a", "Rectangle", "f", 10, 20), at("b", "Text", "f", 70, 5), at("c", "Rectangle", "f", 200, 5))));
  doc.elements[2].style.rotate = "30deg";
  const edited = (ids, act) => {
    let shown;
    const editor = canvasEditor({ id: "board", document: doc, onDocumentChange: next => void (shown = next) });
    const [root, board] = [document.createElement("div"), document.createElement("div")];
    root.append(board);
    document.body.append(root);
    const unbind = [["root", root], ["board", board]].map(([slot, el]) => {
      const part = editor.part(slot, {});
      applyAttrs(el, attrs(part));
      return bind(part, el);
    });
    editor.api.select(ids);
    act(editor.api);
    expect(editor.get().notice).toBe("");
    for (const off of unbind) off();
    editor.destroy();
    root.remove();
    return shown;
  };
  // Each wrapper gets a fresh ID.
  const named = next => JSON.parse(JSON.stringify(next).replaceAll(next.elements.find(l => !doc.elements.some(o => o.id === l.id))?.id, "wrapper"));
  expect(named((await wrap(doc, "group", "a", "b")).doc)).toEqual(named(edited(["a", "b"], api => api.wrap("Group"))));
  expect(named((await wrap(doc, "frame", "a", "b")).doc)).toEqual(named(edited(["a", "b"], api => api.wrap("Frame"))));
  for (const id of ["f", "b"]) for (const direction of ["horizontal", "vertical"])
    expect(edit(doc, { op: "flip", id, direction }).doc).toEqual(edited([id], api => api.flip(direction === "horizontal")));
  for (const to of ["forward", "backward", "front", "back"])
    expect(edit(doc, { op: "order", id: "b", to }).doc).toEqual(edited(["b"], api => api.reorder(to)));
  vi.unstubAllGlobals();
});

it("takes commands on a locked layer, keeps the lock, and names the locked ones in the reply", async () => {
  const locked = (id, ...rest) => ({ ...layer(id, ...rest), locked: true });
  const doc = documentWith(locked("a"), layer("b"), layer("f", "Frame"), locked("p", "Frame", "f"), layer("x", "Rectangle", "p"), layer("y", "Rectangle", "f"));
  const locks = next => next.elements.filter(l => l.locked).map(l => l.id).toSorted().join("");
  for (const args of [
    { op: "order", id: "a", to: "front" }, { op: "order", id: "a", after: "b" }, { op: "flip", id: "a", direction: "horizontal" },
    { op: "style", id: "b", also: ["a"], property: "opacity", value: "50%" }, { op: "rotate", id: "a", angle: 90 },
    { op: "move", id: "a", x: 4, y: 4 }, { op: "rename", id: "a", name: "A" }, { op: "duplicate", id: "a" },
  ]) {
    const next = edit(doc, args);
    expect(next.data.locked, args.op).toEqual(["a"]);
    expect(["a", "p"].map(id => next.doc.elements.find(l => l.id === id).locked), args.op).toEqual([true, true]);
  }
  expect(edit(doc, { op: "order", id: "a", to: "front" }).doc.elements.at(-1).id).toBe("a");
  // One held by the frame round it, one added to that frame, and one that is gone after the edit.
  expect(edit(doc, { op: "style", id: "x", property: "opacity", value: "50%" }).data).toEqual({ id: "x", locked: ["x"] });
  expect(edit(doc, { op: "add", kind: "Rectangle", page, parent: "p" }).data.locked).toEqual(["p"]);
  expect(edit(doc, { op: "remove", id: "y", also: ["p"] }).data.locked).toEqual(["p"]);
  expect(edit(doc, { op: "style", id: "b", property: "opacity", value: "50%" }).data).toEqual({ id: "b" });
  const effect = JSON.parse(run(raw(doc), JSON.stringify({ group: "effect", args: { op: "add", layer: "a", kind: "Shadow" } })));
  expect(effect.data.locked).toEqual(["a"]);
  for (const op of ["group", "frame"]) {
    const { data, content } = JSON.parse(await render(raw(doc), command({ op, ids: ["a", "b"] }), "", [800, 600], ""));
    const next = readDocument(content);
    expect([data.locked, next.elements.find(l => l.id === data.ids[0]).locked, locks(next)], op).toEqual([["a"], undefined, "ap"]);
  }
});

it("answers about a damaged canvas whose names hold half an emoji", async () => {
  const twice = { ...layer("a", "Frame"), name: "Hi \ud83d" };
  const doc = documentWith(twice, twice);
  const { repaired, data } = JSON.parse(run(raw(doc), command({ op: "tree" })));
  expect([data[0].name, repaired.every(said => said.isWellFormed()), repaired[0].includes("Hi \ufffd")]).toEqual(["Hi \ufffd", true, true]);
  // Chromium would drop the whole message such an error arrives in, and the command waits for it.
  const refused = render(raw(documentWith({ ...layer("a"), name: "Hi \ud83d" }, layer("b"))), command({ op: "parent", id: "b", parent: "a" }), "", [1, 1]);
  await expect(refused).rejects.toThrow('"Hi \ufffd" is a Rectangle layer');
});

it("hugs a text without wrapping it, and places one from HTML on the page the same way", () => {
  const sized = edit(documentWith(layer("t", "Text"), layer("r", "React")), { op: "sizing", id: "t", axis: "width", mode: "hug" }).doc;
  expect(sized.elements[0].style.width).toBe("max-content");
  expect(edit(sized, { op: "sizing", id: "r", axis: "width", mode: "hug" }).doc.elements[1].style.width).toBe("fit-content");
  const doc = documentWith();
  importHtml(doc, { page, markup: "<p>Several words that wrap</p>" });
  importHtml(doc, { page, markup: "<div><p>Several words that wrap</p></div>" });
  expect(doc.elements.map(l => [l.kind, l.style.width])).toEqual([["Text", "max-content"], ["Frame", "fit-content"], ["Text", "fit-content"]]);
});

it("turns a row's gap to Auto with no minimum, and back to a number, in one edit each", () => {
  const row = layer("row", "Frame");
  Object.assign(row.style, { display: "flex", flexDirection: "row", width: "200px", gap: "12px" });
  const doc = documentWith(row);
  const auto = edit(doc, { op: "gap", id: "row", axis: "main", value: "auto" }).doc;
  expect(auto.elements[0].style).toEqual({ ...row.style, gap: "0px", justifyContent: "space-between" });
  const style = { op: "style", id: "row", property: "gap", value: "8px" };
  // `layer style` writes plain CSS, where a gap beside space-between is the least room between children.
  expect(edit(auto, style).doc.elements[0].style).toMatchObject({ gap: "8px", justifyContent: "space-between" });
});

it("fixes a hugging frame at no less than it showed when its gap turns to Auto", async () => {
  Object.defineProperty(document, "fonts", { configurable: true, value: { load: async () => [] } });
  const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 104.1875, 22.4));
  try {
    for (const [flexDirection, size] of [["row", { width: "104.19px", height: "fit-content" }], ["column", { width: "fit-content", height: "22.4px" }]]) {
      const frame = layer("f", "Frame");
      Object.assign(frame.style, { display: "flex", flexDirection, gap: "12px", width: "fit-content", height: "fit-content" });
      const { content } = JSON.parse(await render(raw(documentWith(frame)), command({ op: "gap", id: "f", axis: "main", value: "auto" }), "", [800, 600]));
      expect(readDocument(content).elements[0].style).toMatchObject({ ...size, gap: "0px", justifyContent: "space-between" });
    }
  } finally {
    rect.mockRestore();
  }
});
