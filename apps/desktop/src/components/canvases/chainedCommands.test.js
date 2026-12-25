// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";

// Every command edits the document the last one left, as a list of edits does, where the file
// would hand each a fresh one. An index of the layers kept from an earlier edit shows up here.
const shared = vi.hoisted(() => ({ doc: null }));
vi.mock("./model.js", async original => ({
  ...await original(),
  readDocument: () => shared.doc,
  editedContent: (_raw, doc) => { shared.doc = doc; return ""; },
}));

const { render } = await import("./agentCommands.js");
const { newLayer } = await import("./document");

const layer = (id, kind = "Rectangle", parent = null) => ({ ...newLayer(kind, "page-1", parent, 0, 0), id });
const act = async args => JSON.parse(await render("", JSON.stringify({ group: "layer", args }), "", [800, 600])).data;

const firsts = {
  "an order that moves nothing": { op: "order", id: "b", to: "front" },
  "an order that moves": { op: "order", id: "a", to: "front" },
  "an order beside a sibling": { op: "order", id: "a", before: "b" },
  "a flip": { op: "flip", id: "a", direction: "horizontal" },
  "a group": { op: "group", ids: ["a", "b"] },
  "a frame": { op: "frame", ids: ["a", "b"] },
};
const nexts = {
  order: id => ({ op: "order", id, to: "back" }),
  "order beside a sibling": id => ({ op: "order", id, before: "c" }),
  flip: id => ({ op: "flip", id, direction: "horizontal" }),
  group: id => ({ op: "group", ids: [id, "c"] }),
  frame: id => ({ op: "frame", ids: [id, "c"] }),
};

it.each(Object.keys(firsts).flatMap(first => Object.keys(nexts).map(next => [first, next])))("after %s, a layer added next takes %s as it would from a fresh file", async (first, next) => {
  Object.defineProperty(document, "fonts", { configurable: true, value: { load: async () => [] } });
  const turned = layer("f", "Frame");
  turned.style.rotate = "30deg";
  shared.doc = { version: 1, pages: [{ id: "page-1", name: "Page", background: "#fff" }], tokens: [], elements: [turned, layer("c", "Rectangle", "f"), layer("a"), layer("b")] };
  await act(firsts[first]);
  const { id } = await act({ op: "add", kind: "Rectangle", page: "page-1", parent: "f" });
  const fresh = structuredClone(shared.doc);
  const ids = vi.spyOn(crypto, "randomUUID").mockReturnValue("wrapper");
  const before = JSON.stringify(shared.doc);
  await act(nexts[next](id));
  const chained = JSON.stringify(shared.doc);
  shared.doc = fresh;
  await act(nexts[next](id));
  ids.mockRestore();
  expect(chained).not.toBe(before);
  expect(chained).toBe(JSON.stringify(shared.doc));
});
