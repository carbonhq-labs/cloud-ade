import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterAll, expect, it } from "vitest";
import { CanvasSaveState, canvasPatch } from "./canvasSave";
import { canvasContent, newEffect, newLayer, readDocument, savedContent, type Document, type Layer } from "./document";

const bundle = new URL("../../../src-tauri/src/canvas_agent.generated.js", import.meta.url);
const agent = runInNewContext(readFileSync(bundle, "utf8") + "\nCanvasAgent", { crypto, TextEncoder });
const indented = (doc: unknown) => JSON.stringify(doc, null, 2) + "\n";
const command = (raw: string, group: string, args: object): string =>
  JSON.parse(agent.run(raw, JSON.stringify({ group, args }), "")).content;
const box = (id: string): Layer => ({ ...newLayer("Rectangle", "page-1", null, 0, 0), id, name: id, effects: [{ ...newEffect("Fill"), id: "fill" }] });

function sample(ids = "abc"): Document {
  const doc = readDocument('{"version":1,"elements":[],"extra":{"unicode":"é ☁️"},"empty":[]}');
  doc.pages[0].comments = [{ id: "pin", x: 1, y: 2, text: 'a\n      "b" \\ \u2028', status: "open", replies: [], author: null, timestamp: null }];
  doc.tokens = [{ id: "ink", kind: "Color", name: "Ink", value: "#111" }];
  doc.elements = [...ids].map(box);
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

const rename = (id: string, name = "Card") => (doc: Document) => ({
  ...doc, elements: doc.elements.map((l) => (l.id === id ? { ...l, name } : l)),
});
const add = (id: string, at: number) => (doc: Document) => ({ ...doc, elements: [...doc.elements.slice(0, at), box(id), ...doc.elements.slice(at)] });
const remove = (id: string) => (doc: Document) => ({ ...doc, elements: doc.elements.filter((l) => l.id !== id) });

it("gives an item's id a line and the rest of it another, and keeps every value", () => {
  const doc = sample();
  doc.elements.push({ ...newLayer("Vector", "page-1", null, 0, 0), id: "vector" });
  const content = canvasContent(doc);
  expect(JSON.parse(content)).toEqual(JSON.parse(JSON.stringify(doc)));
  expect(canvasContent(JSON.parse(content))).toBe(content);
  const lines = content.split("\n");
  for (const item of [...doc.elements, ...doc.pages, ...doc.tokens]) {
    const at = lines.findIndex((line) => line.replace(/^,/, "") === `{"id":"${item.id}",`);
    expect(JSON.parse("{" + lines[at + 1] + "}")).toEqual({ ...JSON.parse(JSON.stringify(item)), id: undefined });
    expect(lines[at + 2]).toBe("}");
  }
  expect(lines).toContain('  "empty": [],');
  // What Rust writes for a new canvas is already in this form.
  expect(canvasContent({ version: 1, elements: [] } as unknown as Document)).toBe('{\n  "version": 1,\n  "elements": []\n}\n');
});

it("writes valid JSON for items with only an id, no id, or no value", () => {
  const odd = { version: 1, odd: [{ id: "alone" }, { name: "no id" }, { id: 7, x: 1 }, {}, null, "text", undefined, [1, 2]] };
  const content = canvasContent(odd as unknown as Document);
  expect(JSON.parse(content)).toEqual(JSON.parse(JSON.stringify(odd)));
  expect(canvasContent(JSON.parse(content))).toBe(content);
});

it("changes one line when one layer changes", () => {
  const before = canvasContent(sample()).split("\n");
  const after = canvasContent(rename("b")(sample())).split("\n");
  const changed = after.flatMap((line, i) => (line === before[i] ? [] : [i]));
  expect(after).toHaveLength(before.length);
  expect(changed).toHaveLength(1);
  expect(after[changed[0] - 1]).toBe(',{"id":"b",');
});

const folder = mkdtempSync(join(tmpdir(), "canvas-merge-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
type Edit = (doc: Document) => Document;
function merge(base: Document, ours: Edit, theirs: Edit) {
  const files = [ours(base), base, theirs(base)].map((doc, i) => {
    const file = join(folder, String(i));
    writeFileSync(file, canvasContent(doc));
    return file;
  });
  const { status, stdout, error } = spawnSync("git", ["merge-file", "-p", ...files], { encoding: "utf8" });
  if (error) throw error;
  return { conflicts: status, content: stdout };
}

it.each<[string, Edit, Edit]>([
  ["two neighbours edited", rename("b"), rename("c", "Other")],
  ["a layer added at the end while the last is edited", add("new", 4), rename("d")],
  ["a layer inserted before an edited one", add("new", 1), rename("b")],
  ["a layer inserted after an edited one", add("new", 2), rename("b")],
  ["the layer before an edited one removed", remove("b"), rename("c")],
  ["the layer after an edited one removed", remove("c"), rename("b")],
])("merges in Git: %s", (_, ours, theirs) => {
  const base = sample("abcd");
  for (const [first, second] of [[ours, theirs], [theirs, ours]]) {
    const { conflicts, content } = merge(base, first, second);
    expect(conflicts).toBe(0);
    const names = (doc: Document) => doc.elements.map((l) => [l.id, l.name]);
    expect(names(readDocument(content))).toEqual(names(first(second(base))));
    expect(canvasContent(readDocument(content))).toBe(content);
  }
});

it("still conflicts in Git when both sides change one layer", () => {
  expect(merge(sample("abcd"), rename("b"), rename("b", "Other")).conflicts).toBe(1);
});

it.each([["older", indented], ["current", canvasContent]])("writes the same bytes from the editor and the commands, from an %s file", async (_, write) => {
  const raw = write(sample());
  const expected = canvasContent(rename("b")(sample()));
  expect(await editorSaves(raw, rename("b"))).toBe(expected);
  expect(command(raw, "layer", { op: "rename", id: "b", name: "Card" })).toBe(expected);

  // `agentCommands.js` answers these itself.
  const faded = structuredClone(sample());
  faded.elements[1].effects[0].fields.opacity = "40%";
  expect(command(raw, "effect", { op: "opacity", layer: "b", id: "fill", percent: 40 })).toBe(canvasContent(faded));
  expect(await editorSaves(raw, () => faded)).toBe(canvasContent(faded));

  // Edits that change no layer still change the file.
  for (const edit of [remove("c"), (doc: Document) => ({ ...doc, pages: [{ ...doc.pages[0], name: "Cover" }] })])
    expect(await editorSaves(raw, edit)).toBe(canvasContent(edit(sample())));
  expect(command(raw, "layer", { op: "remove", id: "c" })).toBe(canvasContent(remove("c")(sample())));
  expect(command(raw, "page", { op: "rename", id: "page-1", name: "Cover" })).toContain('"name":"Cover"');
});

const bare = { version: 1, elements: sample().elements };
const oldPin = sample();
for (const key of ["status", "replies", "author", "timestamp"] as const) delete (oldPin.pages[0].comments![0] as Partial<Record<string, unknown>>)[key];
it.each([
  ["fully indented", indented(sample())],
  ["Windows line endings", indented(sample()).replaceAll("\n", "\r\n")],
  ["no last newline", indented(sample()).trimEnd()],
  ["four spaces", JSON.stringify(sample(), null, 4) + "\n"],
  ["tabs", JSON.stringify(sample(), null, "\t") + "\n"],
  ["one line", JSON.stringify(sample())],
  ["a hand-edited line", indented(sample()).replace('"version": 1', '"version":   1')],
  ["no pages or tokens", indented(bare)],
  ["a comment without a status", indented(oldPin)],
  ["the current layout with Windows line endings", canvasContent(sample()).replaceAll("\n", "\r\n")],
])("keeps the bytes of a file that nothing changed: %s", async (_, raw) => {
  expect(await editorSaves(raw, (doc) => ({ ...doc }))).toBe(raw);
  expect(command(raw, "layer", { op: "rename", id: "b", name: "b" })).toBe(raw);
  const edited = canvasContent(rename("b")(readDocument(raw)));
  expect(await editorSaves(raw, rename("b"))).toBe(edited);
  expect(command(raw, "layer", { op: "rename", id: "b", name: "Card" })).toBe(edited);
});

it("compares an older file once, and saves over one that is no canvas", () => {
  // Undone back to its first state, a converted file stays converted.
  expect(savedContent(canvasContent(rename("b")(sample())), sample())).toBe(canvasContent(sample()));
  for (const broken of ["", "not json", "null", '{"pages":[null]}']) expect(savedContent(broken, sample())).toBe(canvasContent(sample()));
});
