// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render, run } from "./agentCommands.js";
import { canvasContent, newLayer } from "./document";

const layer = (id, kind = "Rectangle", parent = null) => ({ ...newLayer(kind, "page-1", parent, 0, 0), id });
const file = elements => canvasContent({ version: 1, pages: [{ id: "page-1", name: "Page", background: "#fff" }], tokens: [], elements });
const send = async (raw, command, input = "") => JSON.parse(await render(raw, JSON.stringify(command), input, [800, 600]));
const edit = (args, name, group = "layer") => ({ name, command: { group, args } });

beforeEach(() => {
  Object.defineProperty(document, "fonts", { configurable: true, value: { load: async () => [] } });
});
afterEach(() => vi.restoreAllMocks());

/** Fresh IDs count up from one, so two runs that make the same calls give the same document. */
function countIds() {
  let next = 0;
  vi.spyOn(crypto, "randomUUID").mockImplementation(() => "fresh-" + ++next);
}

function vector() {
  const command = edit({ op: "add", kind: "Vector", page: "page-1", parent: null, path: "M0 0 L10 20 L30 5" }).command;
  const { content } = JSON.parse(run(file([]), JSON.stringify(command), ""));
  return { ...JSON.parse(content).elements[0], id: "v" };
}

const add = (name, more) => edit({ op: "add", kind: "Rectangle", page: "page-1", parent: null, ...more }, name);
const batches = {
  "styles several layers": [add("new"), edit({ op: "style", id: "a", property: "opacity=40%", value: "width=30px", pairs: [], also: ["v", "{new}"] })],
  "removes several layers": [add("new", { parent: "f" }), edit({ op: "remove", id: "a", also: ["{new}", "f"] }), edit({ op: "rename", id: "b", name: "Left" })],
  "restacks": [
    add("new"), edit({ op: "order", id: "{new}", to: "back" }), edit({ op: "order", id: "a", to: "front" }),
    edit({ op: "order", id: "{new}", to: "forward" }), edit({ op: "order", id: "b", to: "backward" }),
    edit({ op: "order", id: "{new}", before: "b" }), edit({ op: "order", id: "f", after: "{new}" }),
  ],
  "groups, then edits the group": [
    add("new"), edit({ op: "group", ids: ["a", "{new}"] }, "group"), edit({ op: "rename", id: "{group}", name: "Pair" }),
    edit({ op: "order", id: "{group}", to: "front" }), edit({ op: "duplicate", id: "{group}" }, "copy"),
    edit({ op: "text", id: "t", text: "After" }), edit({ op: "flip", id: "{copy}", direction: "vertical" }),
  ],
  "takes a group apart": [
    edit({ op: "group", ids: ["a", "b"] }, "group"), edit({ op: "parent", id: "a", parent: null }),
    edit({ op: "parent", id: "b", parent: null }), edit({ op: "remove", id: "{group}" }), edit({ op: "rename", id: "a", name: "Free" }),
  ],
  "frames across parents": [edit({ op: "frame", ids: ["a", "b", "c", "d"] }, "frames"), edit({ op: "remove", id: "{frames.ids.1}" })],
  "flips twice and moves on": [
    edit({ op: "flip", id: "v", direction: "horizontal" }), edit({ op: "flip", id: "a", direction: "vertical" }),
    edit({ op: "flip", id: "f", direction: "horizontal" }), edit({ op: "flip", id: "a", direction: "vertical" }), add("new", { parent: "f" }),
    edit({ op: "flip", id: "{new}", direction: "horizontal" }), edit({ op: "nudge", id: "a", dx: 3, dy: 4 }),
  ],
};

it.each(Object.keys(batches))("a batch that %s saves what the edits save one by one", async key => {
  const edits = batches[key];
  const raw = file([layer("f", "Frame"), layer("c", "Rectangle", "f"), layer("d", "Rectangle", "f"), layer("a"), layer("b"), layer("t", "Text"), vector()]);
  countIds();
  const together = await send(raw, { group: "batch", args: { edits } }, JSON.stringify(edits.map(() => "")));
  expect(together.failed).toBeUndefined();
  countIds();
  let content = raw;
  for (const { command } of edits) {
    const text = JSON.stringify(command).replace(/\{(\w+)(?:\.ids\.(\d))?\}/g, (_, name, at) =>
      at ? together.data.results[edits.findIndex(e => e.name === name)].ids[at] : together.data.ids[name]);
    content = (await send(content, JSON.parse(text))).content ?? content;
  }
  expect(content).not.toBe(raw);
  expect(together.content).toBe(content);
});

it("names the edit that writes a bad value on a layer named by --also", async () => {
  const edits = [
    edit({ op: "style", id: "a", property: "width=10px", value: null, pairs: [], also: ["b"] }),
    // Fits the plain layer it names, and leaves the vector beside it with a width its path lacks.
    edit({ op: "style", id: "a", property: "width=auto", value: null, pairs: [], also: ["v"] }),
    edit({ op: "rename", id: "b", name: "B" }),
  ];
  const { failed } = await send(file([layer("a"), layer("b"), vector()]), { group: "batch", args: { edits } }, '["","",""]');
  expect(failed.edit).toBe(1);
});

// These read the document they are given, never the file again.
it("draws a shape and sets an effect's opacity and place, alone and in a batch", () => {
  const act = (raw, command, input = "") => JSON.parse(run(raw, JSON.stringify(command), input));
  const shape = { op: "shape", kind: "Star", page: "page-1", parent: null, x: 0, y: 0, count: 7 };
  const alone = act(file([]), { group: "layer", args: shape });
  const [star] = JSON.parse(alone.content).elements;
  expect(star.shape).toEqual({ kind: "Star", count: 7 });
  const fill = star.effects.find(e => e.kind === "Fill").id;
  const faded = act(alone.content, { group: "effect", args: { op: "opacity", layer: star.id, id: fill, percent: 40 } });
  expect(JSON.parse(faded.content).elements[0].effects.find(e => e.id === fill).fields.opacity).toBe("40%");

  const edits = [
    edit(shape, "star"),
    edit({ op: "pen", page: "page-1", parent: null, path: "M0 0 L10 10" }),
    edit({ op: "pencil", page: "page-1", parent: null, points: "[[0,0],[5,9],[20,20]]", zoom: 1 }),
    edit({ op: "add", layer: "{star}", kind: "Fill" }, "fill", "effect"),
    edit({ op: "opacity", layer: "{star}", id: "{fill}", percent: 43 }, undefined, "effect"),
    edit({ op: "reorder", layer: "{star}", id: "{fill}", index: 1 }, undefined, "effect"),
  ];
  const { content, data } = act(file([]), { group: "batch", args: { edits } }, JSON.stringify(edits.map(() => "")));
  const doc = JSON.parse(content);
  expect(doc.elements).toHaveLength(3);
  const fills = doc.elements[0].effects.filter(e => e.kind === "Fill");
  expect(fills[1]).toMatchObject({ id: data.ids.fill, fields: { opacity: "43%" } });
});
