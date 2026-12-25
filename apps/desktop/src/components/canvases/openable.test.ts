import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { canvasContent, canvasPatch, CanvasSaveState } from "./canvasSave";
import { newLayer, readDocument, type Document, type Layer, type LayerKind } from "./document";
import { editRefusal, openDocument } from "./openable";

/**
 * Written by the app as it was before #218: "Label" dropped on the rectangle "Box", and "Header"
 * dragged into "Side" after `layer parent` had put "Icon", which holds "Dot", inside it.
 */
const fixture = (name: string) => readFileSync(new URL(`./fixtures/damaged/${name}.canvas.json`, import.meta.url), "utf8");
const dropped = fixture("dropped-on-rectangle");
const twice = fixture("frame-stored-twice");

const layer = (kind: LayerKind, id: string, parent: string | null, x = 0, y = 0): Layer => ({ ...newLayer(kind, "page-1", parent, x, y), id, name: id });
const text = (...elements: Layer[]) => JSON.stringify({ version: 1, elements });
const places = (doc: Document) => doc.elements.map((l) => `${l.id} in ${l.parent} at ${l.x},${l.y}`);
const message = (read: () => unknown) => {
  try {
    read();
  } catch (error) {
    return (error as Error).message;
  }
};

describe("a canvas the layers list damaged", () => {
  it("opens with a layer dropped on a rectangle back where it was on the page, painting over the rectangle alone", () => {
    expect(message(() => readDocument(dropped))).toBe("Invalid layer hierarchy.");
    const { doc, repairs } = openDocument(dropped);
    expect(places(doc)).toEqual(["box in null at 40,30", "label in null at 60,50", "over in null at 200,30"]);
    expect(repairs).toEqual(["“Label” was inside “Box”, which is not a frame, and is now in front of it."]);
  });

  it("opens with a frame stored twice once, where it was dragged, and keeps what the lost layer held", () => {
    expect(message(() => readDocument(twice))).toBe("Duplicate canvas identifiers.");
    const { doc, repairs } = openDocument(twice);
    expect(places(doc)).toEqual(["side in null at 500,80", "header in side at -400,0", "dot in header at 2,3", "title in header at 8,8"]);
    expect(repairs).toEqual([
      "“Header” was stored twice, over a layer inside it that is no longer in the file.",
      "“Dot” was inside the missing layer and is now in “Header”.",
    ]);
  });

  it("lifts a layer through every layer that is not a frame, in the order they were painted", () => {
    const { doc } = openDocument(text(
      layer("Frame", "frame", null, 100, 100), layer("Rectangle", "a", "frame", 10, 1), layer("Rectangle", "top", "frame"),
      layer("Text", "b", "a", 20, 2), layer("Text", "c", "b", 30, 3), layer("Text", "d", "a", 40, 4),
    ));
    expect(places(doc)).toEqual([
      "frame in null at 100,100", "a in frame at 10,1", "b in frame at 30,3", "c in frame at 60,6", "d in frame at 50,5", "top in frame at 0,0",
    ]);
  });

  it("keeps both copies of a frame when one was edited after the damage", () => {
    const moved = layer("Frame", "f", "g", 5, 5);
    const edited = { ...layer("Frame", "f", null, 9, 9), effects: moved.effects, style: { ...moved.style, opacity: "50%" } };
    const { doc } = openDocument(text(layer("Frame", "g", null), moved, { ...edited }, layer("Text", "t", "f"), layer("Text", "f-2", null)));
    expect(places(doc)).toEqual(["g in null at 0,0", "f in g at 5,5", "f-3 in null at 9,9", "t in f at 0,0", "f-2 in null at 0,0"]);
    expect(doc.elements[2].style.opacity).toBe("50%");
  });

  it("puts what lost its frame on the page when either of two frames may have held it", () => {
    const f = layer("Frame", "f", null), g = layer("Frame", "g", null);
    const { doc } = openDocument(text(f, f, g, g, layer("Text", "t", "gone", 7, 8)));
    expect(places(doc)).toEqual(["f in null at 0,0", "g in null at 0,0", "t in null at 7,8"]);
  });

  it.each([["dropped", dropped], ["twice", twice]])("is repaired the same way each time, and is sound once saved: %s", (_, raw) => {
    const { doc } = openDocument(raw);
    expect(openDocument(raw).doc).toEqual(doc);
    expect(openDocument(canvasContent(doc))).toEqual({ doc, repairs: [] });
  });
});

it("reads a sound canvas as before, with nothing repaired", () => {
  const raw = text(layer("Frame", "f", null, 1, 2), layer("Text", "t", "f", 3, 4), layer("Rectangle", "r", null));
  expect(openDocument(raw)).toEqual({ doc: readDocument(raw), repairs: [] });
});

const page = { id: "page-1", name: "Page 1", background: "#282828" };
it.each<[string, string]>([
  ["a parent that is gone, with no frame stored twice", text(layer("Text", "t", "gone"))],
  ["two rectangles with one id", text(layer("Rectangle", "r", null), layer("Rectangle", "r", null))],
  ["a frame and a text with one id", text(layer("Frame", "f", null), layer("Text", "f", null))],
  ["frames inside each other", text(layer("Frame", "f", "g"), layer("Frame", "g", "f"))],
  ["rectangles inside each other", text(layer("Rectangle", "r", "s"), layer("Rectangle", "s", "r"))],
  ["a frame inside itself", text(layer("Frame", "f", "f"))],
  ["a parent on another page", JSON.stringify({ version: 1, pages: [page, { ...page, id: "p2" }], elements: [layer("Rectangle", "r", null), { ...layer("Text", "t", "r"), page: "p2" }] })],
  ["two copies of a frame on different pages", JSON.stringify({ version: 1, pages: [page, { ...page, id: "p2" }], elements: [layer("Frame", "f", null), { ...layer("Frame", "f", null), page: "p2" }] })],
  ["two pages with one id", JSON.stringify({ version: 1, pages: [page, page], elements: [] })],
  ["a frame stored twice beside other damage", text(layer("Frame", "f", null), layer("Frame", "f", null), layer("Frame", "g", "g"))],
  ["a layer whose page is gone", text({ ...layer("Text", "t", null), page: "gone" })],
  ["unsupported data", text(layer("Rectangle", "r", null), { ...layer("Text", "t", "r"), x: "1" as never })],
  ["another version", '{"version":2,"elements":[]}'],
  ["no JSON", "{"],
])("still refuses %s, with the same message", (_, raw) => {
  const before = message(() => readDocument(raw));
  expect(before).toBeTruthy();
  expect(message(() => openDocument(raw))).toBe(before);
});

it("says why an edit would leave a canvas that cannot be opened, and nothing about one that would not", () => {
  const doc = readDocument(text(layer("Rectangle", "r", null), layer("Text", "t", null), layer("Frame", "f", null)));
  const edit = (id: string, change: Partial<Layer>) => ({ ...doc, elements: doc.elements.map((l) => (l.id === id ? { ...l, ...change } : l)) });
  expect(editRefusal(doc, edit("t", { parent: "r" }))).toContain("Invalid layer hierarchy.");
  expect(editRefusal(doc, { ...doc, elements: [...doc.elements, doc.elements[2]] })).toContain("Duplicate canvas identifiers.");
  expect(editRefusal(doc, edit("t", { x: NaN }))).toContain("unsupported data");
  expect(editRefusal(doc, { ...doc, pages: [] })).toContain("unsupported data");
  expect(editRefusal(doc, edit("t", { parent: "f" }))).toBe("");
  // An edit may leave a key undefined, which the file then never holds.
  expect(editRefusal(doc, edit("t", { runs: undefined, style: { ...doc.elements[1].style, opacity: undefined as never } }))).toBe("");
});

it("prepares no save of a document that could not be opened again", async () => {
  const raw = text(layer("Rectangle", "r", null), layer("Text", "t", null));
  const doc = readDocument(raw);
  const state = new CanvasSaveState();
  await state.request({ type: "reset", raw });
  const bad = { ...doc, elements: [doc.elements[0], { ...doc.elements[1], parent: "r" }] };
  await expect(state.request({ type: "prepare", patch: canvasPatch(doc, bad) })).rejects.toThrow("Invalid layer hierarchy.");
});

describe("the commands", () => {
  const bundle = readFileSync(new URL("../../../src-tauri/src/canvas_agent.generated.js", import.meta.url), "utf8");
  const agent = runInNewContext(`${bundle}\nCanvasAgent`, { crypto, TextEncoder });
  const run = (raw: string, group: string, args: object) => JSON.parse(agent.run(raw, JSON.stringify({ group, args }), ""));

  it.each([["dropped", dropped, "label"], ["twice", twice, "header"]])("read and edit a damaged canvas as repaired, and say so: %s", (_, raw, id) => {
    const { doc, repairs } = openDocument(raw);
    expect(run(raw, "read", {})).toEqual({ repaired: repairs, data: doc });
    const { content, repaired } = run(raw, "layer", { op: "rename", id, name: "Renamed" });
    expect(repaired).toEqual(repairs);
    expect(readDocument(content).elements).toEqual(doc.elements.map((l) => (l.id === id ? { ...l, name: "Renamed" } : l)));
  });

  it("say nothing of repairs on a sound canvas, and refuse a bad edit with the same message", () => {
    const raw = text(layer("Rectangle", "r", null), layer("Text", "t", null));
    expect(run(raw, "read", {})).not.toHaveProperty("repaired");
    expect(message(() => run(raw, "layer", { op: "parent", id: "t", parent: "r" }))).toBe("Invalid layer hierarchy.");
  });
});
