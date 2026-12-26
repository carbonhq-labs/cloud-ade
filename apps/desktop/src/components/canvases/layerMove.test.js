// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render, run } from "./agentCommands.js";
import { canvasContent, newEffect, newLayer } from "./document";
import { rowsOf, subtree } from "./sdk/doc";
import { canvasEditor } from "./sdk/primitive";

const page = "page-1";
const layer = (id, kind, parent, x, y, style = {}) => {
  const l = { ...newLayer(kind, page, parent, x, y), id, name: id };
  return { ...l, style: { ...l.style, ...style } };
};
const bordered = (l, width) => {
  const border = newEffect("Border");
  return { ...l, effects: [...l.effects, { ...border, fields: { ...border.fields, width } }] };
};
const file = elements => canvasContent({
  version: 1, pages: [{ id: page, name: "Page", background: "#fff" }, { id: "page-2", name: "Other", background: "#fff" }],
  tokens: [], elements,
});
const parent = (id, to, more) => ({ group: "layer", args: { op: "parent", id, parent: to, ...more } });
/** What QuickJS answers: `measure` where it has to leave the edit to Chromium. */
const quick = (elements, command, input = "") => {
  const { content, ...rest } = JSON.parse(run(file(elements), JSON.stringify(command), input));
  return { ...rest, layers: content && JSON.parse(content).elements };
};
const moved = (elements, ...args) => {
  const { layers, measure } = quick(elements, parent(...args));
  expect(measure).toBeUndefined();
  return layers.find(l => l.id === args[0]);
};
const box = { width: "60px", height: "40px" };

it("keeps a layer in place on its way into a frame and back out", () => {
  const frame = layer("frame", "Frame", null, 100, 100), rect = layer("rect", "Rectangle", null, 150, 150, box);
  expect(moved([rect, frame], "rect", "frame")).toMatchObject({ parent: "frame", x: 50, y: 50 });
  expect(moved([frame, { ...rect, parent: "frame" }], "rect", null)).toMatchObject({ parent: null, x: 250, y: 250 });
});

it("counts borders, rotation and flips on the way", () => {
  const edge = bordered(layer("edge", "Frame", null, 100, 100), "6px");
  expect(moved([edge, layer("rect", "Rectangle", null, 150, 150, box)], "rect", "edge")).toMatchObject({ x: 44, y: 44 });
  const turned = layer("turned", "Frame", null, 0, 0, { width: "200px", height: "100px", rotate: "90deg" });
  // A quarter turn about 100,50 takes the layer's centre, 130,70, to 120,20.
  expect(moved([turned, layer("rect", "Rectangle", null, 100, 50, box)], "rect", "turned")).toMatchObject({ x: 90, y: 0, style: { rotate: "270deg" } });
  const mirrored = layer("mirrored", "Frame", null, 0, 0, { width: "200px", height: "100px", scale: "-1 1" });
  expect(moved([mirrored, layer("rect", "Rectangle", null, 10, 20, { ...box, rotate: "20deg" })], "rect", "mirrored"))
    .toMatchObject({ x: 130, y: 20, style: { rotate: "340deg", scale: "-1 1" } });
});

it("puts a layer last in an auto layout, with no place to work out", () => {
  const row = layer("row", "Frame", null, 0, 0, { display: "flex", width: "fit-content" });
  const text = layer("text", "Text", null, 5, 5, { width: "fit-content" });
  const { layers } = quick([text, row, layer("a", "Rectangle", "row", 0, 0), layer("b", "Rectangle", "row", 0, 0)], parent("text", "row"));
  expect(layers.filter(l => l.parent === "row").map(l => l.id)).toEqual(["a", "b", "text"]);
  expect(layers.find(l => l.id === "text").style).toEqual(text.style);
});

it("gives a layer exactly the position asked for, and changes nothing else about it", () => {
  const turned = bordered(layer("turned", "Frame", null, 100, 100, { rotate: "30deg", scale: "-1 1" }), "1.5px");
  const text = layer("text", "Text", null, 150, 150, { width: "50%", rotate: "10deg" });
  expect(moved([text, turned], "text", "turned", { x: -7.25, y: 0 })).toEqual({ ...text, parent: "turned", x: -7.25, y: 0 });
  expect(moved([turned, { ...text, parent: "turned" }], "text", "turned", { x: 3, y: 4 })).toEqual({ ...text, parent: "turned", x: 3, y: 4 });
  expect(() => quick([text, turned], parent("text", "turned", { x: 3 }))).toThrow(/both x and y/);
});

it("leaves the file alone where the parent stays the same", () => {
  const frame = layer("frame", "Frame", null, 0, 0), text = layer("text", "Text", "frame", 5, 5, { width: "50%" });
  const { layers } = quick([frame, text, layer("over", "Rectangle", "frame", 0, 0)], parent("text", "frame"));
  expect(layers.map(l => l.id)).toEqual(["frame", "text", "over"]);
  expect(layers[1]).toEqual(text);
});

it("leaves to Chromium what the file does not say", () => {
  const frame = layer("frame", "Frame", null, 100, 100), rect = layer("rect", "Rectangle", null, 150, 150, box);
  const row = layer("row", "Frame", null, 0, 0, { display: "flex" });
  const text = style => layer("rect", "Text", null, 0, 0, style);
  const asks = (...elements) => quick(elements, parent("rect", "frame")).measure === true;
  expect(asks(frame, rect)).toBe(false);
  expect(asks(frame, text({ width: "90px", height: "fit-content" }))).toBe(false);
  expect(asks(frame, text({ width: "fit-content" }))).toBe(true);
  expect(asks(frame, { ...rect, style: { ...rect.style, width: "50%" } })).toBe(true);
  expect(asks(frame, { ...rect, style: { ...rect.style, height: "auto" } })).toBe(true);
  expect(asks(frame, row, { ...rect, parent: "row" })).toBe(true);
  expect(asks(row, { ...frame, parent: "row" }, rect)).toBe(true);
  expect(asks(bordered(frame, "0.4em"), rect)).toBe(true);
  // Which part of 1.5px a screen draws depends on the screen.
  expect(asks(bordered(frame, "1.5px"), rect)).toBe(true);
  // CSS refuses these, and then the browser draws no border.
  const drawn = fields => {
    const l = bordered(frame, "6px");
    Object.assign(l.effects.at(-1).fields, fields);
    return asks(l, rect);
  };
  expect(drawn({})).toBe(false);
  expect(drawn({ color: "#123456", style: "dashed" })).toBe(false);
  expect([{ color: "nope" }, { style: "wavy" }, { width: "-6px" }].map(drawn)).toEqual([true, true, true]);
  const turned = { ...frame, style: { ...frame.style, rotate: "30deg" } };
  expect(asks(turned, rect)).toBe(false);
  expect(asks(turned, text({ width: "90px", height: "fit-content" }))).toBe(true);
  // Its border makes this box larger than the file says.
  expect(asks(turned, bordered({ ...rect, style: { ...rect.style, width: "10px" } }, "9px"))).toBe(true);
});

it("leaves a whole batch to Chromium when one move needs it, and answers with no edits", () => {
  const elements = [layer("frame", "Frame", null, 0, 0), layer("text", "Text", null, 0, 0, { width: "fit-content" }), layer("rect", "Rectangle", null, 0, 0)];
  const edits = [parent("rect", "frame"), parent("text", "frame")].map(command => ({ command }));
  expect(quick(elements, { group: "batch", args: { edits } }, '["",""]')).toEqual({ data: null, measure: true });
  expect(quick(elements, { group: "batch", args: { edits: edits.slice(0, 1) } }, '[""]').measure).toBeUndefined();
});

it("follows a layer through several moves in one batch", () => {
  const elements = [
    layer("a", "Frame", null, 100, 100, { rotate: "30deg" }), bordered(layer("b", "Frame", null, 300, 40, { scale: "1 -1" }), "3px"),
    layer("rect", "Rectangle", null, 150, 150, { ...box, rotate: "15deg" }),
  ];
  const edits = [parent("b", "a"), parent("rect", "b"), parent("rect", "a"), parent("b", null), parent("rect", null)].map(command => ({ command }));
  const { layers } = quick(elements, { group: "batch", args: { edits } }, JSON.stringify(edits.map(() => "")));
  for (const was of [elements[1], elements[2]]) {
    const now = layers.find(l => l.id === was.id);
    expect(now.x).toBeCloseTo(was.x, 1);
    expect(now.y).toBeCloseTo(was.y, 1);
    expect(now).toMatchObject({ parent: null, style: was.style });
  }
});

it.each([
  ["rect", "vector", /is a Rectangle layer/, "Rectangle"], ["rect", "gone", /Unknown layer: gone/], ["frame", "frame", /inside itself/],
  ["frame", "inner", /inside itself/], ["rect", "far", /another page/], ["gone", "frame", /Unknown layer: gone/],
])("refuses %s into %s, with a position or without", (id, to, message) => {
  const elements = [
    layer("frame", "Frame", null, 0, 0), layer("inner", "Frame", "frame", 0, 0), layer("rect", "Rectangle", null, 0, 0),
    layer("vector", "Rectangle", null, 0, 0), { ...layer("far", "Frame", null, 0, 0), page: "page-2" },
  ];
  for (const more of [{}, { x: 1, y: 2 }]) expect(() => quick(elements, parent(id, to, more))).toThrow(message);
});

/** Drops a row last in `to` through the layers list's own move, on a board that draws nothing. */
function listMove(elements, id, to) {
  const doc = JSON.parse(file(elements));
  let next;
  const { api, destroy } = canvasEditor({ id: "list", document: doc, onDocumentChange: d => void (next = d) });
  const family = subtree(doc, [id]);
  const rows = rowsOf(doc, page).filter(r => !family.has(r.key));
  const at = rows.findIndex(r => r.key === to), depth = to ? rows[at].depth + 1 : 0;
  const after = to ? rows.slice(at + 1).find(r => r.depth < depth) : undefined;
  const done = api.tree.move(id, after?.key ?? null, depth);
  destroy();
  expect(done, `${id} into ${to}`).toBeTruthy();
  return JSON.parse(canvasContent(next)).elements;
}

it("writes what the layers list writes", () => {
  const elements = [
    layer("turned", "Frame", null, 100, 100, { rotate: "30deg", scale: "-1 1" }), bordered(layer("edge", "Frame", "turned", 20, 30, { rotate: "15deg" }), "4px"),
    layer("under", "Rectangle", "edge", 0, 0), layer("row", "Frame", null, 500, 0, { display: "flex" }), layer("rect", "Rectangle", null, 150, 150, { ...box, rotate: "10deg" }),
  ];
  for (const [id, to] of [["rect", "turned"], ["rect", "edge"], ["rect", "row"], ["edge", null], ["edge", "row"], ["row", "edge"], ["under", "turned"], ["under", null]])
    expect(quick(elements, parent(id, to)).layers, `${id} into ${to}`).toEqual(listMove(elements, id, to));
});

beforeEach(() => {
  Object.defineProperty(document, "fonts", { configurable: true, value: { load: async () => [] } });
});
afterEach(() => vi.restoreAllMocks());

it("asks for a fixed size where a component decides how much room it takes", async () => {
  const card = layer("card", "React", null, 0, 0, { width: "fit-content" });
  const send = command => render(file([layer("frame", "Frame", null, 0, 0), card]), JSON.stringify(command), "", [800, 600]);
  await expect(send(parent("card", "frame"))).rejects.toThrow(/only the open board can measure/);
  expect(JSON.parse(await send(parent("card", "frame", { x: 1, y: 2 }))).content).toContain('"x":1,"y":2');
});

it.each([
  ["a row that hugs", { height: "fit-content" }, {}, true],
  ["a share of one that hugs", { height: "100%" }, { display: "flex", height: "auto" }, true],
  ["a share of a fixed one", { height: "100%" }, { display: "flex", height: "90px" }, false],
  ["a fixed row", { height: "60px" }, {}, false],
  ["a frame in free layout", { display: "block", height: "fit-content" }, {}, false],
])("refuses to measure beside a component that takes a share of %s, only where its content counts", async (_, row, outer, refused) => {
  const elements = [
    layer("outer", "Frame", null, 0, 0, { width: "400px", ...outer }), layer("row", "Frame", "outer", 0, 0, { display: "flex", width: "300px", ...row }),
    layer("card", "React", "row", 0, 0, { width: "50px", height: "100%" }), layer("beside", "Rectangle", "row", 0, 0, box),
  ];
  // Free layout says where the layer is, so only a turn asks for the board there.
  if (row.display) elements[3].style.width = "fit-content";
  const send = render(file(elements), JSON.stringify(parent("beside", null)), "", [800, 600]);
  if (refused) await expect(send).rejects.toThrow(/"card" is a React layer that is sized in % of a frame that hugs, which only the open board can measure/);
  else expect(JSON.parse(await send).content).toBeTruthy();
});
