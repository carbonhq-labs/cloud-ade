import { expect, it } from "vitest";
import { cloudEntries, hour, matchBranches, snapshot, withMerges, type Entry, type Local, type Pull } from "./data";
import { contribution, defaults, shift, summarize } from "./report";
import type { Workspace } from "@/lib/workspaceCloud";

const now = new Date(2026, 11, 18, 12).getTime();
const item: Entry = { project: "p", source: "Local", member: "a", at: now - hour };
const filters = defaults(now);

it("splits agent hours at midnight, keeps a rolling year and compares equal calendar periods", () => {
  const end = shift(now, 0) + hour;
  const rows = [
    { ...item, at: end, touches: 1, duration: 3 * hour },
    { ...item, at: shift(now,-30), touches: 3, trigger: "Conflicts" as const },
    { ...item, at: shift(now,-365), touches: 5 },
  ];
  const report = summarize(rows, filters, now);
  expect(report.bins).toHaveLength(30);
  expect(report.bins.slice(-2).map(b => b.hours)).toEqual([2,1]);
  expect(report.heat.reduce((a,b) => a+b)).toBe(3);
  expect(report.annual.reduce((v,d) => v+d.count,0)).toBe(4);
  expect(report.last.loops).toBe(1);
  const single = summarize(rows, { ...filters, range: "Custom", from: filters.to }, now);
  expect(single.current.hours).toBe(1);
  expect(single.last.hours).toBe(2);
});

it("attributes local work by branch, excludes forks and deduplicates assisted merges across sources", () => {
  const p: Pull = { number: 1, headRefName: "topic", createdAt: new Date(now - 2*hour).toISOString(),
    closedAt: new Date(now - 300).toISOString(), mergedAt: new Date(now - 300).toISOString(), isCrossRepository: false };
  const pulls = [p,{ ...p, number: 2, isCrossRepository: true }];
  const local: Local = { projects: [], sessions: [{ project: 0, branch: "topic", turns: [[now-hour,1200]], feedback: [] }] };
  const rows = matchBranches(local, ["p"], "p", pulls, "a");
  expect(rows).toHaveLength(1);
  const entries = withMerges([...rows, { ...item, source: "Cloud", pull: 1, merged: true }], new Map([["p",pulls]]));
  const { current } = summarize(entries, filters, now);
  expect([current.pulls.size, current.merged, current.without, contribution(current)]).toEqual([1,1,1,50]);
  expect(summarize(entries, { ...filters, source: "Local" }, now).current.merged).toBe(1);
});

it("combines another member’s Mac and excludes this installation’s uploaded copy", () => {
  const groups = snapshot([{ ...item, touches: 1, duration: 2*hour }, { ...item, trigger: "CI failures" },
    { ...item, project: "local:/private/path", touches: 2 }]);
  expect(JSON.stringify(groups)).not.toContain("private");
  const rows = cloudEntries({ machines: [] } as unknown as Workspace, { id: "a", name: "A" }, {
    tasks: [], reviews: [], findings: [], local: [{ member: "a", device: "this", groups }, { member: "b", groups }],
  }, "this");
  const { current, bins } = summarize(rows, { ...filters, range: "24h", source: "Local", members: ["b"], projects: ["p"] }, now);
  expect(current.hours).toBe(2);
  expect(bins.at(-1)?.triggers.get("CI failures")).toBe(1);
  expect(summarize(rows, { ...filters, members: ["a"] }, now).current.hours).toBe(0);
  expect(summarize(rows, { ...filters, source: "Cloud" }, now).current.loops).toBe(0);
});
