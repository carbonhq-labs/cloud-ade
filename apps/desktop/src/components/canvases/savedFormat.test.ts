import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { CanvasSaveState, canvasPatch } from "./canvasSave";
import { canvasContent, newEffect, newLayer, readDocument, savedContent, type Document } from "./document";

const bundle = new URL("../../../src-tauri/src/canvas_agent.generated.js", import.meta.url);
const agent = runInNewContext(readFileSync(bundle, "utf8") + "\nCanvasAgent", { crypto, TextEncoder });
const indented = (doc: Document) => JSON.stringify(doc, null, 2) + "\n";
const command = (raw: string, group: string, args: object): string =>
  JSON.parse(agent.run(raw, JSON.stringify({ group, args }), "")).content;

function sample(): Document {
  const doc = readDocument('{"version":1,"elements":[],"extra":{"unicode":"é ☁️"},"empty":[]}');
  doc.pages[0].comments = [{ id: "pin", x: 1, y: 2, text: 'a\n      "b" \\ \u2028', status: "open", replies: [], author: null, timestamp: null }];
  doc.tokens = [{ id: "ink", kind: "Color", name: "Ink", value: "#111" }];
  doc.elements = ["a", "b", "c"].map((id, x) => ({ ...newLayer("Rectangle", "page-1", null, x, 0), id, name: id, effects: [{ ...newEffect("Fill"), id: "fill" }] }));
  return doc;
}

/** The editor's save, as its worker runs it. */
async function editorSaves(raw: string, edit: (doc: Document) => Document) {
  const state = new CanvasSaveState();
  await state.request({ type: "reset", raw });
  const doc = readDocument(raw);
  const reply = await state.request({ type: "prepare", patch: canvasPatch(doc, edit(doc)) });
  return (reply as { content: string }).content;
}

const rename = (id: string, name: string) => (doc: Document) => ({
  ...doc, elements: doc.elements.map((l) => (l.id === id ? { ...l, name } : l)),
});

it("puts each layer, page and token on one line and keeps every value", () => {
  const doc = sample();
  const content = canvasContent(doc);
  expect(JSON.parse(content)).toEqual(JSON.parse(JSON.stringify(doc)));
  const lines = content.split("\n");
  for (const item of [...doc.elements, ...doc.pages, ...doc.tokens])
    expect(lines.filter((line) => line.replace(/,$/, "") === "    " + JSON.stringify(item))).toHaveLength(1);
  expect(lines).toContain('  "empty": [],');
  // What Rust writes for a new canvas is already in this form.
  expect(canvasContent({ version: 1, elements: [] } as unknown as Document)).toBe('{\n  "version": 1,\n  "elements": []\n}\n');
});

it("changes one line when one layer changes", () => {
  const before = canvasContent(sample()).split("\n");
  const after = canvasContent(rename("b", "Card")(sample())).split("\n");
  const changed = after.filter((line, i) => line !== before[i]);
  expect(after).toHaveLength(before.length);
  expect(changed).toHaveLength(1);
  expect(changed[0]).toContain('"id":"b"');
});

it.each([["older", indented], ["current", canvasContent]])("writes the same bytes from the editor and the commands, from an %s file", async (_, write) => {
  const raw = write(sample());
  const expected = canvasContent(rename("b", "Card")(sample()));
  expect(await editorSaves(raw, rename("b", "Card"))).toBe(expected);
  const args = { op: "rename", id: "b", name: "Card" };
  expect(command(raw, "layer", args)).toBe(expected);

  // `agentCommands.js` answers these itself.
  const faded = structuredClone(sample());
  faded.elements[1].effects[0].fields.opacity = "40%";
  expect(command(raw, "effect", { op: "opacity", layer: "b", id: "fill", percent: 40 })).toBe(canvasContent(faded));
  expect(await editorSaves(raw, () => faded)).toBe(canvasContent(faded));
});

it("leaves an older file's bytes alone until something in it changes", async () => {
  const raw = indented(sample());
  expect(await editorSaves(raw, (doc) => ({ ...doc }))).toBe(raw);
  expect(command(raw, "layer", { op: "rename", id: "b", name: "b" })).toBe(raw);
  const faded = sample();
  faded.elements[1].effects[0].fields.opacity = "40%";
  expect(command(indented(faded), "effect", { op: "opacity", layer: "b", id: "fill", percent: 40 })).toBe(indented(faded));
  expect(savedContent(raw, sample())).toBe(raw);
  // Undone back to its first state, a converted file stays converted.
  expect(savedContent(canvasContent(rename("b", "Card")(sample())), sample())).toBe(canvasContent(sample()));
});
