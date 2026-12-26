import { expect, it } from "vitest";
import { newLayer, readDocument } from "./model.js";
import { editText, segments, shorten, styleRange, validRuns, wholeRuns } from "./textRuns.js";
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

it("takes a whole emoji into a range that starts or ends inside it", () => {
  const layer = newLayer("Text", "page-1", null, 0, 0);
  layer.text = "a😀b🌙c";
  const styled = (start: number, end: number) => styleRange(layer, start, end, { color: "red" }).map((r) => [r.start, r.end]);
  expect(styled(2, 3)).toEqual([[1, 3]]);
  expect(styled(0, 2)).toEqual([[0, 3]]);
  expect(styled(2, 5)).toEqual([[1, 6]]);
  expect(styled(3, 4)).toEqual([[3, 4]]);
  for (const [start, end] of [[2, 2], [5, 2], [-1, 2], [2, 9], [1.5, 3]]) expect(() => styled(start, end)).toThrow();
  // Only the halves of one code point are kept together.
  layer.text = "👍🏽";
  expect(styled(0, 2)).toEqual([[0, 2]]);
});

it("gives an emoji two runs meet inside to the first", () => {
  const style = { color: "red" };
  const whole = (...runs: number[][]) => (wholeRuns("a😀b", runs.map(([start, end]) => ({ start, end, style }))) as { start: number; end: number }[]).map((r) => [r.start, r.end]);
  expect(whole([0, 2], [2, 4])).toEqual([[0, 3], [3, 4]]);
  expect(whole([1, 2], [2, 3])).toEqual([[1, 3]]);
  // Runs that overlap by themselves are still refused.
  expect(validRuns("a😀b", wholeRuns("a😀b", [{ start: 0, end: 3, style }, { start: 1, end: 4, style }]))).toBe(false);
});

it("keeps the styles around an emoji replaced by one that shares a half", () => {
  const layer = newLayer("Text", "page-1", null, 0, 0);
  const style = { color: "red" };
  // 😀 and 😁 begin with the same half.
  layer.text = "a😀xb";
  layer.runs = [{ start: 0, end: 3, style }];
  expect(editText(layer, "a😁b", 3, { start: 1, end: 4 }).runs).toEqual([{ start: 0, end: 1, style }]);
});

it("shortens a text before an emoji it would cut", () => {
  expect([1, 2, 3, 9].map((length) => shorten("a😀b", length))).toEqual(["a", "a", "a😀", "a😀b"]);
});
