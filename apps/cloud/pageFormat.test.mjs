import test from "node:test";
import assert from "node:assert/strict";
import * as Y from "yjs";
import { formOf, readPage, writePage, writeText } from "./pageFormat.mjs";

const sample = "# Title\n\nHello **bold** and [a](https://x.y) ![i](carbon-asset://a/b)\n\n- one\n  - two\n\n- [x] done\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n```js\nlet a = 1;\n```\n\n$$\nx^2\n$$\n\nLast.";

test("a page comes back out of a room as it went in, and a small edit stays small", () => {
  const doc = new Y.Doc();
  writePage(doc, "rich", sample);
  const first = readPage(doc, "rich");
  for (const part of ["# Title", "**bold**", "carbon-asset://a/b", "  - two", "- [x] done", "| 1   | 2   |", "let a = 1;", "x^2"]) assert.ok(first.includes(part), part);
  let sent = 0;
  doc.on("update", update => { sent += update.length; });
  writePage(doc, "rich", first);
  assert.equal(readPage(doc, "rich"), first);
  const before = sent;
  writePage(doc, "rich", first.replace("Last.", "Last one."));
  assert.ok(sent - before < 200, `${sent - before} bytes`);
  assert.ok(readPage(doc, "rich").endsWith("Last one."));
});

test("a page the rich editor cannot keep is shared as its source", () => {
  assert.equal(formOf(sample), "rich");
  assert.equal(formOf("a <b>b</b>"), "source");
  assert.equal(formOf("x".repeat(70_000)), "source");
  const doc = new Y.Doc();
  writePage(doc, "source", "a 😀 b");
  writeText(doc.getText("source"), "a 😁 b");
  assert.equal(readPage(doc, "source"), "a 😁 b");
  assert.ok(readPage(doc, "source").isWellFormed());
});
