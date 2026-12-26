import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { canvasPatch, CanvasSaveState } from "./canvasSave";
import { canvasContent, newLayer, readDocument, type Document, type Layer, type LayerKind } from "./document";
import { editRefusal, openDocument, openVersions } from "./openable";

/**
 * All written by the app as it was before #218. `reparent` made the first two: "Label" dropped on the
 * rectangle "Box", and "Header" dragged into "Side" after `layer parent` had put "Icon", which holds
 * "Dot", inside it. The rest were dragged in its editor, on a canvas like the second.
 */
const fixture = (name: string) => readFileSync(new URL(`./fixtures/damaged/${name}.canvas.json`, import.meta.url), "utf8");
const dropped = fixture("dropped-on-rectangle");
const twice = fixture("frame-stored-twice");
const GONE = "An older version of Carbon could lose a layer when it saved a frame twice, so one may be missing.";
const DOT = "“Dot” was inside a layer that is gone from the file, and is now in “Header”.";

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

  it("opens with a frame stored twice once, where it was drawn, and keeps what the lost layer held", () => {
    expect(message(() => readDocument(twice))).toBe("Duplicate canvas identifiers.");
    const { doc, repairs } = openDocument(twice);
    expect(places(doc)).toEqual(["side in null at 500,80", "dot in header at 2,3", "header in null at 100,80", "title in header at 8,8"]);
    expect(repairs).toEqual(["“Header” was in the file twice, in “Side” and on the page. The copy on the page is kept.", DOT, GONE]);
  });

  /** Each layer by name, with the name of its parent and its place. */
  const tree = (doc: Document) => {
    const names = new Map(doc.elements.map((l) => [l.id, l.name]));
    return doc.elements.map((l) => `${l.name} in ${l.parent && names.get(l.parent)} at ${l.x},${l.y}`);
  };
  const side = ["Side in null at 420,60", "Note in Side at 20,20"];
  const header = ["Dot in Header at 10,10", "Header in null at 40,40", "Title in Header at 16,70"];
  const badge = "Badge in null at 760,60";
  const both = "“Header” was in the file twice, in “Side” and on the page. The copy on the page is kept";
  it.each<[string, string, string[], string[]]>([
    ["dragged where its new frame clips it away", "dragged-out-of-sight", [...side, ...header, badge], [both + ".", DOT, GONE]],
    ["edited after the drag", "edited-after", [...side, ...header, badge], [both + ", with the look of the last one.", DOT, GONE]],
    ["dragged in the list and brought to the front", "restacked", [...side, badge, ...header.slice(1), "Dot in null at 10,10"],
      ["“Header” was in the file 4 times, with layers inside it. The copy in front is kept.", DOT.replace("in “Header”", "on the page"), GONE]],
    ["held by a frame that was duplicated", "holder-duplicated",
      [...side, ...header, "Side copy in null at 436,76", "Note in Side copy at 20,20", "Header in Side copy at -380,-20", "Title in Header at 16,70", badge],
      [both + ".", "“Header” was in the file twice. The copy in “Side copy” is kept.", DOT, GONE]],
    ["dragged with ⌥", "alt-dragged", [...side, "Header in Side at 60,300", "Title in Header at 16,70", ...header, badge],
      [both + ".", "“Header” was in the file twice. The copy in “Side” is kept.", DOT, GONE]],
  ])("opens with a doubled frame %s", (_, name, expected, said) => {
    const { doc, repairs } = openDocument(fixture(name));
    expect(tree(doc)).toEqual(expected);
    // In no set order: a repair is said where its layer comes in the file.
    expect([...repairs].sort()).toEqual([...said].sort());
  });

  it("keeps the edits made after the drag, which went to the last copy", () => {
    const { doc } = openDocument(fixture("edited-after"));
    expect(doc.elements.filter((l) => l.name === "Header").map((l) => l.style.opacity)).toEqual(["50%"]);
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

  it("never moves a leftover layer into a frame it was not stored in", () => {
    const f = layer("Frame", "f", null), g = layer("Frame", "g", null), t = layer("Text", "t", "gone", 7, 8);
    // What `g` lost is all that is left of it, since `g` was deleted.
    expect(places(openDocument(text(f, layer("Text", "own", "f"), f, t)).doc)).toEqual(["own in f at 0,0", "f in null at 0,0", "t in null at 7,8"]);
    expect(places(openDocument(text(f, f, g, t, g)).doc)).toEqual(["f in null at 0,0", "t in g at 7,8", "g in null at 0,0"]);
  });

  it("takes the place of a copy that was drawn when the last one was not", () => {
    const f = layer("Frame", "f", null, 5, 5);
    const { doc } = openDocument(text(f, { ...f, parent: "gone", x: 1, y: 1 }));
    expect(places(doc)).toEqual(["f in null at 5,5"]);
  });

  it("opens a layer that a Git merge repeated, and says which copy is kept", () => {
    const t = layer("Text", "t", null, 1, 2), r = layer("Rectangle", "r", null);
    const { doc, repairs } = openDocument(text(t, r, t));
    expect(places(doc)).toEqual(["r in null at 0,0", "t in null at 1,2"]);
    expect(repairs).toEqual(["“t” was in the file twice. The copy in front is kept."]);
  });

  it.each(["dropped-on-rectangle", "frame-stored-twice", "restacked", "holder-duplicated", "alt-dragged"])("is repaired the same way each time, and is sound once saved: %s", (name) => {
    const raw = fixture(name);
    const { doc } = openDocument(raw);
    expect(openDocument(raw).doc).toEqual(doc);
    expect(openDocument(canvasContent(doc))).toEqual({ doc, repairs: [] });
  });
});

it("reads a sound canvas as before, with nothing repaired", () => {
  const raw = text(layer("Frame", "f", null, 1, 2), layer("Text", "t", "f", 3, 4), layer("Rectangle", "r", null));
  expect(openDocument(raw)).toEqual({ doc: readDocument(raw), repairs: [] });
});

const one = layer("Frame", crypto.randomUUID(), null);
const card = (x: number): Layer => ({ ...one, x });
const page = { id: "page-1", name: "Page 1", background: "#282828" };
it.each<[string, string]>([
  ["a parent that is gone, with no frame stored twice", text(layer("Text", "t", "gone"))],
  ["two rectangles with one id", text(layer("Rectangle", "r", null), layer("Rectangle", "r", null))],
  ["two frames with one id, by hand", text({ ...layer("Frame", "card", null), name: "Pricing card" }, { ...layer("Frame", "card", null, 400), name: "Login form" }, layer("Text", "t", "card"))],
  ["a frame that two branches moved to two places", text(card(0), layer("Text", "t", null), card(40))],
  ["a frame and a group with one id", text(card(0), { ...card(0), group: true })],
  ["two frames of one name and id that share no effect", text({ ...card(0), id: "f" }, { ...card(0), id: "f", parent: "g", effects: newLayer("Frame", "p", null, 0, 0).effects }, layer("Frame", "g", null))],
  ["a layer with no parent field", text({ ...layer("Frame", "f", null), parent: undefined as never })],
  ["a doubled frame with no parent field, by hand", text({ ...card(0), id: "f" }, { ...card(0), id: "f", parent: undefined as never })],
  ["two copies of a text that differ", text(layer("Text", "t", null), { ...layer("Text", "t", null), text: "Other" })],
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
  // A page is read again only when it changed.
  const strokes = { ...doc, pages: [{ ...doc.pages[0], strokes: [{ id: "s", points: [[0, NaN]] }] }] } as Document;
  expect(editRefusal(doc, strokes)).toContain("unsupported data");
  expect(editRefusal(strokes, { ...strokes, elements: [] })).toBe("");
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

  it("run a batch on a damaged canvas as one edit, and name the one that failed", () => {
    const edits = (...commands: object[]) => ({ edits: commands.map((command) => ({ command })) });
    const batch = (args: object, inputs: string[]) => JSON.parse(agent.run(twice, JSON.stringify({ group: "batch", args }), JSON.stringify(inputs)));
    const rename = (id: string) => ({ group: "layer", args: { op: "rename", id, name: "Renamed" } });
    const done = batch(edits(rename("dot"), rename("title")), ["", ""]);
    expect(done.repaired).toEqual(openDocument(twice).repairs);
    expect(readDocument(done.content).elements.map((l) => l.name)).toEqual(["Side", "Renamed", "Header", "Renamed"]);
    const failed = batch(edits(rename("dot"), rename("nobody")), ["", ""]);
    expect(failed).toMatchObject({ failed: { edit: 1 }, repaired: done.repaired });
    expect(failed.content).toBeUndefined();
  });

  it("put a draft onto a damaged canvas, whichever of the two it was made on", () => {
    const { doc } = openDocument(twice);
    const draft = canvasContent({ ...doc, elements: doc.elements.map((l) => (l.id === "title" ? { ...l, name: "Drafted" } : l)) });
    for (const [base, saved] of [[twice, twice], [twice, canvasContent(doc)], [canvasContent(doc), twice]])
      expect(JSON.parse(agent.merge(base, draft, saved)).content).toBe(draft);
    // A draft that changed nothing gives the repaired canvas, never the damaged file.
    expect(JSON.parse(agent.merge(twice, canvasContent(doc), twice)).content).toBe(canvasContent(doc));
  });

  it("refuse to merge a draft that could not be opened, or one onto a file that cannot be", () => {
    const { doc } = openDocument(twice);
    const loose = canvasContent({ ...doc, elements: [{ ...doc.elements[0], id: "x", parent: "gone" }] });
    expect(message(() => agent.merge(twice, loose, twice))).toBe("Invalid layer hierarchy.");
    expect(message(() => agent.merge(twice, canvasContent(doc), loose))).toBe("Invalid layer hierarchy.");
  });

  it("say nothing of repairs on a sound canvas, and refuse a bad edit with the same message", () => {
    const raw = text(layer("Rectangle", "r", null), layer("Text", "t", null));
    expect(run(raw, "read", {})).not.toHaveProperty("repaired");
    expect(message(() => run(raw, "layer", { op: "add", kind: "Text", page: "page-1", parent: "r" }))).toBe("Invalid layer hierarchy.");
  });
});

describe("versions of one canvas", () => {
  const canvas = (...elements: Layer[]) => canvasContent(readDocument(text(...elements)));
  const [a, b, c] = [layer("Rectangle", "a", null), layer("Text", "b", null), layer("Text", "c", null)];
  const alone = (raw: string) => {
    try {
      return openDocument(raw);
    } catch (error) {
      return String(error);
    }
  };

  it("share the layers they write alike, and read as each does alone", () => {
    const raws = [canvas(a, b, c), canvas(a, { ...b, text: "☕\n,{" }, c), canvas(c, a)];
    const read = openVersions(raws);
    expect(read).toEqual(raws.map(openDocument));
    const [first, second, third] = read.map(({ doc }) => doc.elements);
    expect([second[0], second[2], third[1], third[0]].every((l, i) => l === [first[0], first[2], first[0], first[2]][i])).toBe(true);
    expect(second[1]).not.toBe(first[1]);
  });

  it("read as each does alone whatever the file looks like", () => {
    const sound = canvas(a, b);
    const odd = [
      JSON.stringify(JSON.parse(sound)),
      sound.replaceAll("\n", "\r\n"),
      sound.replace('"x":0', '"x":0.0'),
      sound.replace(/\}\n$/, ',\n  "elements": []\n}\n'),
      sound.replace("{\n", '{\n  "elements": [\n1\n  ],\n'),
      sound.replace('  "version": 1,', '  "version": 1,\n  "more": {\n  "elements": [\n1\n  ]\n},'),
      canvas(a, b).replace('"effects":[', '"effects":[\n,'),
      sound.slice(0, -9),
      canvasContent({ ...readDocument(sound), elements: [a, a, b] }),
      canvasContent({ ...readDocument(sound), elements: [a, { ...b, parent: "gone" }] }),
      canvasContent({ ...readDocument(sound), elements: [a, { ...b, style: undefined as never }] }),
      dropped,
      twice,
    ];
    for (const raw of odd) {
      const read = (() => {
        try {
          return openVersions([sound, raw])[1];
        } catch (error) {
          return String(error);
        }
      })();
      expect(read, raw).toEqual(alone(raw));
    }
  });

  it("are looked into layer by layer unless found sound before", () => {
    const refused = canvas(a, b).replace('"opacity":"100%"', '"opacity":1');
    expect(() => openVersions([refused, canvas(a)])).toThrow("unsupported data");
    expect(() => openVersions([refused, canvas(a)], [false, true])).toThrow("unsupported data");
    expect(openVersions([refused, canvas(a)], [true, false])).toHaveLength(2);
  });
});
