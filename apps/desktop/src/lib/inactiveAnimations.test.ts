import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The app-wide half of the pause: while <html> carries data-app-inactive
// (lib/appActive.ts), spinners, shimmers and the recording blink hold.
describe("App.css", () => {
  it("pauses shimmer, spin and rec-blink while Carbon is inactive", () => {
    const css = readFileSync(resolve(__dirname, "../App.css"), "utf8");
    const rule = css.match(/:root\[data-app-inactive\]\s*:is\(([^)]*)\)\s*\{\s*animation-play-state:\s*paused\s*!important;?\s*\}/);
    const classes = rule?.[1].split(",").map((name) => name.trim());
    expect(classes).toEqual(expect.arrayContaining([".animate-shimmer", ".shimmer-text", ".animate-spin", ".animate-rec-blink"]));
  });
});
