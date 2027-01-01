import { describe, expect, it } from "vitest";
import { mergeDeck, mergeMarkdown, movedCaret } from "./mergeDocument";

const base = "# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n\n- one\n- two\n- three\n";

describe("mergeMarkdown", () => {
  it("keeps edits to different paragraphs", () => {
    expect(mergeMarkdown(base, base.replace("First", "My first"), base.replace("Second", "Their second")))
      .toBe(base.replace("First", "My first").replace("Second", "Their second"));
  });
  it("asks when both changed one paragraph", () => {
    expect(mergeMarkdown(base, base.replace("First", "My"), base.replace("First", "Their"))).toBeNull();
    expect(mergeMarkdown(base, base.replace("First paragraph.\n\n", ""), base.replace("First", "Their"))).toBeNull();
    expect(mergeMarkdown("a\nb\n", "A\nb\n", "a\nB\n")).toBeNull();
  });
  it("joins neighbouring list items and rows", () => {
    expect(mergeMarkdown(base, base.replace("- one", "- ONE"), base.replace("- two", "- TWO")))
      .toBe(base.replace("- one", "- ONE").replace("- two", "- TWO"));
    const table = "| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n";
    expect(mergeMarkdown(table, table.replace("| 1", "| x"), table.replace("4 |", "y |"))).toBe("| a | b |\n| --- | --- |\n| x | 2 |\n| 3 | y |\n");
  });
  it("keeps both when each adds at the same spot, theirs first", () => {
    expect(mergeMarkdown(base, `${base}\nMine.\n`, `${base}\nTheirs.\n`)).toBe(`${base}\nTheirs.\n\nMine.\n`);
    expect(mergeMarkdown(base, `${base}\nSame.\n`, `${base}\nSame.\n`)).toBe(`${base}\nSame.\n`);
  });
  it("adds at the top, and beside an edited or deleted block", () => {
    expect(mergeMarkdown(base, `Top\n\n${base}`, base.replace("- three\n", ""))).toBe(`Top\n\n${base.replace("- three\n", "")}`);
    expect(mergeMarkdown(base, base.replace("First paragraph.", "First paragraph.\n\nNew."), base.replace("Second", "2nd")))
      .toBe(base.replace("First paragraph.", "First paragraph.\n\nNew.").replace("Second", "2nd"));
    expect(mergeMarkdown("a\n\nb\n", "b\n", "a\n\nb\n\nc\n")).toBe("b\n\nc\n");
  });
  it("treats a fence as one block", () => {
    const code = "x\n\n```js\na\n\nb\n```\n\ny\n";
    expect(mergeMarkdown(code, code.replace("a\n\n", "A\n\n"), code.replace("b\n", "B\n"))).toBeNull();
    expect(mergeMarkdown(code, code.replace("a\n\n", "A\n\n"), code.replace("y", "z"))).toBe(code.replace("a\n\n", "A\n\n").replace("y", "z"));
  });
  it("does not take the editor's own spelling for an edit", () => {
    const written = "* one\n* two\n\nsome _word_ here\n";
    const saved = "- one\n- two\n\nsome *word* here\n\nMine.\n";
    expect(mergeMarkdown(written, saved, written.replace("two", "TWO"))).toBe("- one\n* TWO\n\nsome *word* here\n\nMine.\n");
  });
  it("keeps an edit that reads like another spelling", () => {
    for (const [from, to] of [["- b", "  - b"], ["a_b", "a*b"], ["\\*", "*"], ["| --- |", "| ---: |"]]) {
      const before = `Top\n\n- a\n- b\n\nname a_b and \\*\n\n| x |\n| --- |\n| 1 |\n\nEnd\n`;
      const theirs = before.replace(from, to);
      expect(mergeMarkdown(before, before.replace("Top", "Mine"), theirs)).toBe(theirs.replace("Top", "Mine"));
      expect(mergeMarkdown(before, theirs, before.replace("Top", "Theirs"))).toBe(theirs.replace("Top", "Theirs"));
    }
  });
  it("asks where both respelled one block differently", () => {
    expect(mergeMarkdown("a \\* b\n\nc\n", "a * b\n\nC\n", "a  \\* b\n\nc\n\nd\n")).toBeNull();
    expect(mergeMarkdown("a\n", "a\n\n* x\n", "a\n\n- x\n")).toBeNull();
  });
  it("starts from an empty Page", () => {
    expect(mergeMarkdown("", "Mine.", "Theirs.")).toBe("Theirs.\n\nMine.");
  });
});

describe("mergeDeck", () => {
  const slide = (id: string, title: string) => ({ id, title });
  const deck = (slides: unknown[], rest = {}) => JSON.stringify({ name: "Deck", ...rest, slides });
  const start = deck([slide("a", "A"), slide("b", "B"), slide("c", "C")]);
  it("keeps edits to different slides, and a new theme", () => {
    const merged = mergeDeck(start, deck([slide("a", "mine"), slide("b", "B"), slide("c", "C")]), deck([slide("a", "A"), slide("b", "theirs"), slide("c", "C"), slide("d", "D")], { theme: "ink" }));
    expect(JSON.parse(merged!)).toEqual({ name: "Deck", theme: "ink", slides: [slide("a", "mine"), slide("b", "theirs"), slide("c", "C"), slide("d", "D")] });
  });
  it("asks about one slide changed twice, or moved twice", () => {
    expect(mergeDeck(start, deck([slide("a", "mine"), slide("b", "B"), slide("c", "C")]), deck([slide("a", "theirs"), slide("b", "B"), slide("c", "C")]))).toBeNull();
    expect(mergeDeck(start, deck([slide("b", "B"), slide("c", "C"), slide("a", "A")]), deck([slide("b", "B"), slide("a", "A"), slide("c", "C")]))).toBeNull();
  });
});

it("moves a caret with the text around it", () => {
  expect(movedCaret("one two", "zero one two", 4)).toBe(9);
  expect(movedCaret("one two", "one two three", 3)).toBe(3);
});
