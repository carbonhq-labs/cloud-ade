import { expect, it } from "vitest";
import type { Machine } from "@/lib/workspaceCloud";
import { day, machineEntries, report, sessionEntries, shift, type Session } from "./report";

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
  expect(data.days[0][1].get("Input")).toBe(150000);
});

it("clips weighted time across local midnight and leaves idle dates on the axis", () => {
  const entries = machineEntries([interval], machines, start, midnight + 30000);
  const data = report(entries, shift(start, -1), end, "Subscription", "minutes", "Machines");
  expect(data.days.map(([, bar]) => bar.get("large") ?? 0)).toEqual([0, 6, 2]);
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
