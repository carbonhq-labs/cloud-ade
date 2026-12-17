import { expect, it } from "vitest";
import { guideChapters } from "./PullDiff";

const file = (path: string) => ({ path, added: 1, removed: 0, raw: "" });

it("orders files by chapter, drops unknown paths and keeps unplaced files last", () => {
  const files = ["a.ts", "b.ts", "c.ts"].map(file);
  const chapters = guideChapters({ chapters: [
    { title: "Second first", summary: "s", files: ["b.ts", "gone.ts"] },
    { title: "Repeat", summary: "", files: ["b.ts"] },
    { title: "Then a", summary: "t", files: ["a.ts"] },
  ] }, files);
  expect(chapters.map(c => [c.title, c.files.map(f => f.path)])).toEqual([
    ["Second first", ["b.ts"]], ["Then a", ["a.ts"]], ["Other changes", ["c.ts"]],
  ]);
});
