import { expect, it } from "vitest";
import { newLayer, readDocument } from "./model.js";
import { editText, segments, styleRange, validRuns } from "./textRuns.js";
import { exportSvg } from "./svgExport.js";
import { importSvg } from "./svgImport.js";

it("merges style properties across gaps and keeps UTF-16 boundaries", () => {
  const layer = newLayer("Text", "page-1", null, 0, 0);
  layer.text = "🌙 bright";
  expect(
    validRuns(layer.text, [{ start: 1, end: 3, style: { color: "red" } }]),
  ).toBe(false);
  layer.runs = styleRange(layer, 3, 9, { fontWeight: "700" });
  layer.runs = styleRange(layer, 0, 5, { color: "red" });
  expect(segments(layer).map((s) => [s.text, s.style])).toEqual([
    ["🌙 ", { color: "red" }],
    ["br", { fontWeight: "700", color: "red" }],
    ["ight", { fontWeight: "700" }],
  ]);
  expect(editText(layer, "a🌙 bright", 1).runs?.[0].start).toBe(1);
});

it("round trips mixed SVG text, line breaks and a gradient", () => {
  const layer = newLayer("Text", "page-1", null, 0, 0);
  layer.text = "<A🌙\nB";
  layer.runs = styleRange(layer, 1, 4, {
    fontWeight: "700",
    backgroundImage: "linear-gradient(90deg, #112233, #445566)",
  });
  const doc = readDocument(JSON.stringify({ version: 1, elements: [layer] }));
  const imported = importSvg(exportSvg(doc, layer.id), { page: layer.page })
    .layers[1];
  expect(imported.text).toBe(layer.text);
  expect(imported.runs).toEqual(layer.runs);
});

it("exports a run's capitals as a style, which browsers draw, and reads them back", () => {
  const layer = newLayer("Text", "page-1", null, 0, 0);
  layer.text = "one two";
  layer.runs = styleRange(layer, 0, 3, { textTransform: "uppercase", fontWeight: "700" });
  const markup = exportSvg(readDocument(JSON.stringify({ version: 1, elements: [layer] })), layer.id);
  expect(markup).toContain('style="text-transform:uppercase"');
  expect(markup).not.toContain('text-transform="');
  expect(importSvg(markup, { page: layer.page }).layers[1].runs).toEqual(layer.runs);
});

it("breaks SVG lines where the board wrapped the text, inside a styled run too", () => {
  const layer = newLayer("Text", "page-1", null, 0, 0);
  layer.text = "one two\nthree four";
  layer.runs = styleRange(layer, 2, 11, { fontWeight: "700" });
  const doc = readDocument(JSON.stringify({ version: 1, elements: [layer] }));
  const lines = (wraps?: number[]) => {
    const svg = exportSvg(doc, layer.id, new Map([[layer.id, { x: 0, y: 0, width: 50, height: 90, wraps }]]));
    return svg.split('<tspan x="0"').slice(1).map((line) => line.slice(line.indexOf(">") + 1).replace(/<[^>]*>/g, ""));
  };
  expect(lines()).toEqual(["one two", "three four"]);
  expect(lines([4, 14])).toEqual(["one ", "two", "three ", "four"]);
  layer.text = "hy\u00adphen\u00adation";
  layer.runs = styleRange(layer, 0, 3, { fontWeight: "700" });
  doc.elements = [layer];
  expect(lines([3])).toEqual(["hy-", "phen\u00adation"]);
});

it("keeps the surviving character's style when equal characters are edited", () => {
  const layer = newLayer("Text", "page-1", null, 0, 0);
  layer.text = "AA";
  layer.runs = styleRange(layer, 1, 2, {color: "red"});
  expect(editText(layer, "A", 0).runs).toEqual([{start: 0, end: 1, style: {color: "red"}}]);
  expect(editText(layer, "A", 1).runs).toEqual([]);
  expect(editText(layer, "AAA", 1, {start: 0, end: 0}).runs?.[0].start).toBe(2);
});

it("preserves linked SVG text and reports omitted layout and links", () => {
  const {layers, dropped} = importSvg(
    '<svg><g transform="scale(2)"><text>Hello <a href="#x"><tspan fill="red">world</tspan></a>!</text></g>' +
    '<text><tspan x="0" y="16">A</tspan><tspan x="0" y="32">B</tspan></text></svg>',
    {page: "page-1"},
  );
  expect(layers[1].text).toBe("Hello world!");
  expect(layers[1].runs).toEqual([{start: 6, end: 11, style: {color: "red"}}]);
  expect(dropped.sort()).toEqual(["text link", "text positioning", "text transform"]);
});
