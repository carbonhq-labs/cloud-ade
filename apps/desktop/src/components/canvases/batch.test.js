import { expect, it } from "vitest";
import { run } from "./agentCommands.js";

const empty = JSON.stringify({ version: 1, elements: [] });
const edit = (group, args, name) => ({ name, command: { group, args } });
const batch = (raw, edits, inputs = edits.map(() => "")) =>
  JSON.parse(run(raw, JSON.stringify({ group: "batch", args: { edits } }), JSON.stringify(inputs)));
const add = (kind, name, more) => edit("layer", { op: "add", kind, page: "page-1", parent: null, ...more }, name);

it("applies edits in order and hands each ID to the edits after it", () => {
  const { data, content } = batch(empty, [
    edit("token", { op: "add", kind: "Color", name: "accent", value: "#112233" }, "accent"),
    edit("page", { op: "add", name: "Checkout" }, "page"),
    add("Frame", "card", { page: "{page}" }),
    add("Text", "title", { page: "{page}", parent: "{card}" }),
    edit("layer", { op: "text", id: "{title}", text: "{card}" }),
    edit("layer", { op: "text-range", id: "{title}", start: 0, end: 2, style: '{"color":"@{accent}"}' }),
    edit("effect", { op: "add", layer: "{card}", kind: "Shadow" }, "shadow"),
    edit("effect", { op: "set", layer: "{card}", id: "{shadow}", field: "color", value: "@{accent}" }),
    edit("layer", { op: "duplicate", id: "{card}", count: 2 }, "copies"),
    edit("layer", { op: "text", id: "{copies.copies.1.idMap.title}", text: "Second" }),
    edit("layer", { op: "rename", id: "{copies}", name: "First copy" }),
  ]);
  const doc = JSON.parse(content);
  const { ids, results } = data;
  expect(results).toHaveLength(11);
  expect(results[2]).toEqual({ id: ids.card });
  const layer = id => doc.elements.find(l => l.id === id);
  expect(layer(ids.card).page).toBe(ids.page);
  // Words stay words, even where they spell a name.
  expect(layer(ids.title)).toMatchObject({ parent: ids.card, text: "{card}", runs: [{ style: { color: "@" + ids.accent } }] });
  expect(layer(ids.card).effects.find(e => e.id === ids.shadow).fields.color).toBe("@" + ids.accent);
  const { copies } = results[8];
  expect(ids.copies).toBe(copies[0].id);
  expect(layer(copies[0].id).name).toBe("First copy");
  expect(layer(copies[0].idMap[ids.title]).text).toBe("{card}");
  expect(layer(copies[1].idMap[ids.title]).text).toBe("Second");
});

it("links a token inside property pairs", () => {
  const { data, content } = batch(empty, [
    edit("token", { op: "add", kind: "Radius", name: "card", value: "12px" }, "radius"),
    add("Frame", "card"),
    edit("layer", { op: "style", id: "{card}", property: "width=200px", value: "borderRadius=@{radius}", pairs: ["gap=4px"] }),
  ]);
  expect(JSON.parse(content).elements[0].style).toMatchObject({ width: "200px", borderRadius: "@" + data.ids.radius, gap: "4px" });
});

it("matches the same edits run one by one", () => {
  const start = batch(empty, [add("Frame", "card"), add("Text", "title", { parent: "{card}" })]);
  const { card, title } = start.data.ids;
  const edits = [
    edit("layer", { op: "move", id: card, x: 4, y: 8 }),
    edit("layer", { op: "flow", id: card, mode: "vertical" }),
    edit("layer", { op: "text", id: title, text: "Hello" }),
    edit("page", { op: "rename", id: "page-1", name: "Home" }),
    edit("layer", { op: "resize", id: card, width: "20px", height: "10px" }),
  ];
  let content = start.content;
  for (const { command } of edits) content = JSON.parse(run(content, JSON.stringify(command), "")).content;
  expect(batch(start.content, edits).content).toBe(content);
});

it("names the edit that fails and returns no document", () => {
  const fails = edits => {
    const reply = batch(empty, [add("Frame", "card"), ...edits]);
    expect(reply.content).toBeUndefined();
    return reply.failed;
  };
  const rename = edit("layer", { op: "rename", id: "{card}", name: "Card" });
  expect(fails([rename, edit("layer", { op: "rename", id: "gone", name: "x" }), rename])).toEqual({ edit: 2, message: "Unknown Canvas ID: gone" });
  // Values only the document check refuses, still blamed on the edit that wrote them.
  expect(fails([edit("layer", { op: "resize", id: "{card}", width: "url(http://x)", height: "1px" }), rename])).toMatchObject({ edit: 1, message: expect.stringMatching(/unsupported data/) });
  expect(fails([edit("effect", { op: "add", layer: "{card}", kind: "Shadow" }, "s"), edit("effect", { op: "set", layer: "{card}", id: "{s}", field: "color", value: "url(http://x)" }), rename])).toMatchObject({ edit: 2 });
  expect(fails([add("Frame", "lost", { page: "nowhere" }), rename])).toMatchObject({ edit: 1, message: expect.stringMatching(/page/) });
  // A loop of parents would hang a later edit that walks up them.
  expect(fails([add("Frame", "inner", { parent: "{card}" }), edit("layer", { op: "parent", id: "{card}", parent: "{inner}" }), rename])).toMatchObject({ edit: 2, message: expect.stringMatching(/inside itself/) });
});

it("refuses a name that is unknown, taken or without an ID", () => {
  const message = edits => batch(empty, edits).failed.message;
  expect(message([edit("layer", { op: "remove", id: "{card}" }), add("Frame", "card")])).toBe('No earlier edit is named "card".');
  expect(message([add("Frame", "card"), add("Frame", "card")])).toMatch(/already named "card"/);
  expect(message([edit("layer", { op: "presets" }, "sizes"), edit("layer", { op: "remove", id: "{sizes}" })])).toMatch(/returned no ID/);
  expect(message([add("Frame", "card"), edit("layer", { op: "remove", id: "{card.ids.4}" })])).toMatch(/no ID at "ids.4"/);
});

it("takes a name that every object has as a property", () => {
  const { data } = batch(empty, [
    add("Frame", "card"), add("Text", "constructor", { parent: "{card}" }), edit("layer", { op: "duplicate", id: "{card}", count: 1 }, "c"),
    edit("layer", { op: "text", id: "{c.copies.0.idMap.constructor}", text: "Copy" }),
  ]);
  expect(data.results[3].id).toBe(data.results[2].copies[0].idMap[data.ids.constructor]);
  expect(batch(empty, [add("Frame", "card"), edit("layer", { op: "remove", id: "{card.toString}" })]).failed.message).toMatch(/no ID at "toString"/);
});

it("reports what a read saw at its place, and saves nothing for reads alone", () => {
  const { data, content } = batch(empty, [
    add("Frame", "card"),
    edit("layer", { op: "list" }),
    edit("layer", { op: "rename", id: "{card}", name: "Later" }),
  ]);
  expect(data.results[1][0].name).toBe("Frame");
  expect(batch(content, [edit("layer", { op: "list" })]).content).toBeUndefined();
});

it("gives each edit its own file", () => {
  const png = "data:image/png;base64,iVBORw0KGgo=";
  const { content } = batch(empty, [
    add("Frame", "card"),
    edit("effect", { op: "add", layer: "{card}", kind: "Fill" }, "photo"),
    edit("effect", { op: "image", layer: "{card}", id: "{photo}", path: "photo.png" }),
  ], ["", "", png]);
  expect(JSON.parse(content).elements[0].effects[0].fields.image).toBe(png);
});
