import { expect, it } from "vitest";
import { cleanCopies, hex, palette } from "./palettes";
import { THEMES } from "./theme";
import { categories, hiddenFile } from "./viewPreferences";

it("has a complete palette for every mode and ignores invalid synced edits", () => {
  for (const { id } of THEMES) {
    for (const mode of ["dark", "light"] as const) {
      expect(Object.values(palette(id, mode)).every(color => hex.test(color))).toBe(true);
    }
  }
  expect(cleanCopies({ unknown: {}, default: { dark: { background: "url(example)", foreground: "#ffeeaa", x: 2 } } }))
    .toEqual({ default: { dark: { foreground: "#ffeeaa" } } });
});

it("only hides matching review categories", () => {
  for (const [category, paths] of [
    ["Tests", ["tests/demo.ts", "src/a.spec.js", "lib/a_test.go"]],
    ["Database", ["sql/a.sql", "db/user.ts", "prisma/schema.prisma"]],
    ["Generated", ["app.min.js", "pnpm-lock.yaml", "src/generated/actions.ts"]],
  ] as const) {
    for (const path of paths) {
      expect(hiddenFile(path, [category])).toBe(true);
      expect(hiddenFile(path, categories.filter(c => c !== category))).toBe(false);
    }
  }
  expect(hiddenFile("src/latest.ts", categories)).toBe(false);
  expect(hiddenFile("tests/foo.sql", [])).toBe(false);
});
