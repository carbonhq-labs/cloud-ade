import { expect, it } from "vitest";
import type { Machine } from "@/lib/workspaceCloud";
import { day, machineEntries, outsideEntries, report, sessionEntries, shift, type Session } from "./report";

const midnight = day(new Date(2026, 11, 17).getTime());
const start = shift(midnight, -1);
const end = shift(midnight, 1) - 1;
const machine = { id: "same", modelProvider: "chatgpt", creator: "sam", audience: "private" } as Machine;
const machines = new Map([[machine.id, machine]]);
const interval = { machine: machine.id, creator: "sam", size: "large", kind: "task", started: midnight / 1000 - 90, seconds: 180, weight: 4 };
const model = "gpt-6.1-sol";
function turn(at: number, inputTokens: number, cachedInputTokens = 0, outputTokens = 0) {
  const counts = { model, inputTokens, cachedInputTokens, outputTokens, costUsd: null, cacheWriteTokens: 0 };
  return { harness: "codex", at, usage: { ...counts, perModel: [{ ...counts, model: "codex" }] } };
}
const session: Session = { id: "same", title: "Test", model, turns: [
  turn(0, 100000), turn(start + 1, 200000), turn(midnight, 300000, 500000), turn(end, 50000, 0, 1000),
] };

it("subtracts inherited counters before day filtering and counts resets and cache hits once", () => {
  const entries = sessionEntries(session, start);
  const data = report(entries, midnight, end, "All sources", "tokens", "Token type");
  expect(data.total.tokens).toBe(651000);
  expect(data.total.usd).toBeCloseTo(0.36);
  expect(data.series.map(([key, row]) => [key, row.tokens])).toEqual([["Cache reads", 500000], ["Input", 150000], ["Output", 1000]]);
  expect(data.bars[0][1].get("Input")).toBe(150000);
});

it("clips weighted time across local midnight and leaves idle dates on the axis", () => {
  const entries = machineEntries([interval], machines, start, midnight + 30000);
  const data = report(entries, shift(start, -1), end, "Subscription", "minutes", "Machines");
  expect(data.bars.map(([, bar]) => bar.get("large") ?? 0)).toEqual([0, 6, 2]);
  expect(data.total.minutes).toBe(8);
  expect(report(entries, midnight, end, "Cloud", "minutes", "Total").total.minutes).toBe(2);
});

it("keeps local sessions separate from Cloud even with matching IDs and scopes all breakdowns", () => {
  const entries = [...sessionEntries(session, start), ...sessionEntries(session, start, machine), ...machineEntries([interval], machines, start, end)];
  const all = report(entries, start, end, "All sources", "usd", "Members");
  expect(all.threads).toHaveLength(2);
  expect(all.members).toHaveLength(2);
  expect(all.total.tokens).toBe(1502000);
  expect(all.total.usd).toBeCloseTo(1.12);
  const local = report(entries, start, end, "Local", "tokens", "Models");
  expect(local.total.tokens).toBe(751000);
  expect(local.total.minutes).toBe(0);
  expect(local.threads).toHaveLength(1);
  expect(report(entries, start, end, "API key", "tokens", "Total").series).toEqual([]);
});

it("keeps tokens from unpriced models without claiming they cost zero", () => {
  const unknown = turn(midnight, 150);
  unknown.usage.model = "unknown";
  const data = report(sessionEntries({ ...session, turns: [unknown] }, start), start, end, "Local", "usd", "Models");
  expect(data.total.unpriced).toBe(true);
  expect(data.total.tokens).toBe(150);
});

it("draws weeks and months on long ranges without losing or moving a token", () => {
  const at = (month: number, date: number) => new Date(2026, month, date, 12).getTime();
  const spent = [at(8, 30), at(9, 4), at(9, 5), at(11, 17)];
  const entries = sessionEntries({ ...session, turns: spent.map((time, i) => turn(time, 100 * (i + 1))) }, 1);
  const weeks = report(entries, at(8, 30), end, "All sources", "tokens", "Total");
  expect(weeks.unit).toBe("week");
  // September 30 is a Wednesday: the first bar starts there, and the rest on Mondays.
  expect(weeks.bars.slice(0, 3).map(([time, bar]) => [new Date(time).getDate(), bar.get("All")])).toEqual([[30, 200], [5, 100], [12, undefined]]);
  const months = report(entries, new Date(2026, 0, 15).getTime(), end, "All sources", "tokens", "Total");
  expect(months.unit).toBe("month");
  expect(months.bars).toHaveLength(12);
  expect(months.bars.slice(8).map(([, bar]) => bar.get("All"))).toEqual([100, 200, undefined, 100]);
  expect(months.total.tokens).toBe(400);
});

it("prices outside runs by model and keeps tokens of no known model unpriced", () => {
  const quarter = midnight / 900000;
  const runs = { harness: "codex" as const, starter: "other" as const, cwd: "/code/app", spent: [
    [quarter, model, 100000, 1000, 500000, 0, 0], [quarter, "", 0, 0, 0, 0, 7000],
  ] as [number, string, number, number, number, number, number][] };
  const data = report(outsideEntries(runs), midnight, end, "Outside Carbon", "tokens", "Token type");
  expect(data.total).toMatchObject({ tokens: 608000, unpriced: true });
  expect(data.total.usd).toBeCloseTo(0.26);
  expect(data.unsplit).toBe(true);
  expect(data.series.find(([key]) => key === "Not recorded")?.[1].tokens).toBe(7000);
  expect(report(outsideEntries(runs), midnight, end, "Local", "tokens", "Total").total.tokens).toBe(0);
  expect(report(outsideEntries(runs), midnight, end, "Cloud", "tokens", "Total").total.tokens).toBe(0);
  expect(report(outsideEntries({ ...runs, starter: "carbonSubagent" }), midnight, end, "Local", "tokens", "Total").total.tokens).toBe(608000);
});

it("keeps every token where a day, week or month starts at 01:00", () => {
  const zone = process.env.TZ;
  // Clocks went forward at midnight on October 1, 2023, which was also a Sunday and a month's first day.
  process.env.TZ = "America/Asuncion";
  try {
    const at = (month: number, date: number) => new Date(2023, month, date, 12).getTime();
    expect(new Date(day(at(9, 1))).getHours()).toBe(1);
    expect(new Date(shift(day(at(9, 1)), 1)).getHours()).toBe(0);
    const spent = [at(8, 30), at(9, 1), at(9, 2), at(10, 1), at(10, 20)];
    const entries = sessionEntries({ ...session, turns: spent.map((time, i) => turn(time, 100 * (i + 1))) }, 1);
    for (const [start, unit] of [[at(9, 1), "week"], [at(9, 10), "day"], [new Date(2023, 0, 5).getTime(), "month"]] as const) {
      const data = report(entries, start, at(10, 22), "All sources", "tokens", "Total");
      expect(data.unit).toBe(unit);
      expect(data.bars.reduce((sum, [, bar]) => sum + (bar.get("All") ?? 0), 0)).toBe(data.total.tokens);
    }
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});
