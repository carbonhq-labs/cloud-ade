import { expect, it } from "vitest";
import { FILE_PATH_CLASS, type HastNode } from "@/lib/markdownPlugins";
import { linkReferences, shorthand } from "@/components/workspace/threadReferences";

const text = (value: string): HastNode => ({ type: "text", value });

it("keeps option numbers out of GitHub lookups", () => {
  const value = "I'd prioritize #1, #2 and #3 for the next release. Option #42 can wait.";
  const node: HastNode = { type: "root", children: [text(value)] };
  linkReferences(node);
  expect(node.children).toEqual([text(value)]);
});

it("limits GitHub shorthand to the reference list that introduced it", () => {
  const node: HastNode = { type: "root", children: [
    text("PRs #1, #2 and #3 fix #4. Pick #5 or #6. See issue #7 and pull request #8."),
  ] };
  linkReferences(node);
  expect(node.children?.flatMap(child => child.properties?.href ?? [])).toEqual(
    [1, 2, 3, 4, 7, 8].map(number => shorthand + "#" + number),
  );
});

it("keeps parenthesized PRs distinct from parenthesized options", () => {
  const node: HastNode = { type: "root", children: [text("PR (#1) implements option (#2).")] };
  linkReferences(node);
  expect(node.children?.map(child => child.value ?? child.properties?.href)).toEqual([
    "PR (", shorthand + "#1", ") implements option (#2).",
  ]);
});

it("continues a list after a GitHub link but not after an unrelated link", () => {
  const link = (href: string): HastNode => ({
    type: "element", tagName: "a", properties: { href }, children: [text("#1")],
  });
  const pr = "https://github.com/example/ade/pull/1";
  const other = "https://example.com/options";
  const node: HastNode = { type: "root", children: [
    text("PRs "), link(pr), text(" and #2. Options "), link(other), text(" and #3."),
  ] };
  linkReferences(node);
  expect(node.children?.flatMap(child => child.properties?.href ?? [])).toEqual([pr, shorthand + "#2", other]);
});

it("recognizes explicit references across emphasis without carrying context into another paragraph", () => {
  const bold = (value: string): HastNode => ({ type: "element", tagName: "strong", children: [text(value)] });
  const pr = bold("#1");
  const option = bold("#2");
  linkReferences({ type: "root", children: [
    { type: "element", tagName: "p", children: [text("PR "), pr, text(" fixes")] },
    { type: "element", tagName: "p", children: [option] },
  ] });
  expect(pr.children?.[0].properties?.href).toBe(shorthand + "#1");
  expect(option).toEqual(bold("#2"));
});

it("keeps punctuation and emphasis around separate inline references", () => {
  const node: HastNode = { type: "element", tagName: "strong", children: [
    text("Compare ade#59, carbonhq-labs/ade#56 and #52 (4334b9e)."),
  ] };
  linkReferences(node);
  expect(node.children?.map(child => child.value ?? child.properties?.href)).toEqual([
    "Compare ", shorthand + "ade#59", ", ", shorthand + "carbonhq-labs/ade#56", " and ",
    shorthand + "#52", " (", shorthand + "4334b9e", ").",
  ]);
});

it("skips code, existing links and file path spans", () => {
  const nodes: HastNode[] = ["pre", "code", "a", "kbd", "span"].map(tagName => ({
    type: "element", tagName, properties: tagName === "span" ? { className: [FILE_PATH_CLASS] } : {},
    children: [text("ade#59 74517a9")],
  }));
  const original = structuredClone(nodes);
  linkReferences({ type: "root", children: nodes });
  expect(nodes).toEqual(original);
});
