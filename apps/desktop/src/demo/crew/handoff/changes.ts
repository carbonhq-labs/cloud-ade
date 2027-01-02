import type { ChangeSet, FileVersions } from "@/types/events";
import { handoffJob } from "../model";
import { threadIndex } from "../sessions";
import script from "./summarize.mjs.txt?raw";
import tests from "./summarize.test.mjs.txt?raw";
import guide from "./summarize.md?raw";
import diagram from "./summarize.svg?raw";

export const origin = threadIndex(handoffJob);
const contents = new Map([
  ["examples/summarize.mjs", script],
  ["test/summarize.test.mjs", tests],
  ["docs/summarize.md", guide],
  ["docs/summarize.svg", diagram],
]);

const files = Array.from(contents, ([path, text]) => ({
  path, oldPath: null, status: "added" as const, binary: false,
  added: text.trimEnd().split("\n").length, removed: 0,
}));

export const changes: ChangeSet = {
  base: "handoff-before", head: "handoff-after", files,
  added: files.reduce((total, file) => total + file.added, 0), removed: 0,
};

export function fileChange(path: string): FileVersions {
  const newText = contents.get(path);
  if (newText === undefined) throw new Error("Unknown file in the HandoffSDK preview.");
  return { oldText: null, newText, unreadable: null };
}
