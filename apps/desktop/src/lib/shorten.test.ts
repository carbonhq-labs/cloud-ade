import { afterEach, describe, expect, it, vi } from "vitest";
import { initial, shorten } from "./shorten";

const family = "👨‍👩‍👧", flag = "🇫🇷", hand = "👋🏽";
const half = /[\ud800-\udfff]/u;

describe("shorten", () => {
  it("shortens a text before an emoji it would cut", () => {
    expect([1, 2, 3, 9].map((length) => shorten("a😀b", length))).toEqual(["a", "a", "a😀", "a😀b"]);
  });

  it("returns a text that fits as it is, a half it came with included", () => {
    for (const text of ["", "plain", family, "a\ud83d"]) expect(shorten(text, text.length)).toBe(text);
  });

  it("keeps a joined emoji whole or leaves it out", () => {
    for (const emoji of [family, flag, hand, "é"]) {
      for (let length = 2; length < 2 + emoji.length; length++) expect(shorten(`ab${emoji}c`, length)).toBe("ab");
      expect(shorten(`ab${emoji}c`, 2 + emoji.length)).toBe(`ab${emoji}`);
    }
    expect(shorten(`${flag}${flag}`, 6)).toBe(flag);
  });

  it("still cuts one longer than the room there is, never through a half", () => {
    for (let length = 1; length < family.length; length++) {
      const cut = shorten(family, length);
      expect(cut.length).toBeGreaterThanOrEqual(length - 1);
      expect(cut).not.toMatch(half);
    }
  });
});

it("draws the whole first character of a name", () => {
  expect(["Ada", `${family} Lee`, `${flag}`, "😀", ""].map(initial)).toEqual(["A", family, flag, "😀", ""]);
});

describe("without Intl, as in QuickJS", () => {
  afterEach(() => void vi.unstubAllGlobals());
  it("keeps a single emoji whole", async () => {
    vi.stubGlobal("Intl", undefined);
    vi.resetModules();
    const plain = await import("./shorten");
    expect([1, 2, 3].map((length) => plain.shorten("a😀b", length))).toEqual(["a", "a", "a😀"]);
    expect(plain.initial("😀b")).toBe("😀");
  });
});
