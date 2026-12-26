import { expect, it } from "vitest";
import { jsonText, wellFormed } from "./wellFormed";

const high = "\ud83d", low = "\ude00", lost = "\ufffd";

it("replaces each half of an emoji, in values and in keys", () => {
  const broken = { ["key" + high]: ["a" + high, { b: low + "b", n: 1, none: null }], twice: high + high + low };
  const sound = { ["key" + lost]: ["a" + lost, { b: lost + "b", n: 1, none: null }], twice: lost + high + low };
  expect(wellFormed(broken)).toEqual(sound);
  expect(jsonText(broken)).toBe(JSON.stringify(sound));
});

it("leaves whole emoji and text that only spells an escape alone", () => {
  const text = "👩‍👩‍👧 👍🏽 🇫🇷 \\ud83d \\\\ud83d \\" + high;
  expect(jsonText(text)).toBe(JSON.stringify(text.slice(0, -1) + lost));
  // Text that is JSON already keeps its own escapes, as a saved canvas in a reply does.
  const saved = JSON.stringify({ text: high });
  expect(JSON.parse(jsonText({ saved }))).toEqual({ saved });
});

it("passes on what writes itself", () => {
  const bytes = new Uint8Array([1, 2]);
  expect(wellFormed({ bytes }).bytes).toBe(bytes);
});
