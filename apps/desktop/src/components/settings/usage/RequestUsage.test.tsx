// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import * as transport from "@/lib/transport";
import RequestUsage from "./RequestUsage";
import { outcomes, reliability, requestRows, timing, type RequestReport } from "./requestReport";

const model = "gpt-5.4";
function reading(request: number | null, inputTokens: number, cachedInputTokens: number) {
  const counts = { model, inputTokens, cachedInputTokens, outputTokens: 0, costUsd: null, cacheWriteTokens: 0 };
  return { request, harness: "codex", usage: { ...counts, perModel: [{ ...counts, model: "codex" }] } };
}
const row = {
  at: 1000, agent: "codex" as const, model, inferredModel: false, origin: null, queued: false,
  outcome: "Completed", elapsed: 2000, first: 500, turns: 1, steers: 0, retries: 1, errors: 0, subagents: 1,
  tools: [
    { name: "Read", failed: true, duration: 200, child: true },
    { name: "Read", failed: false, duration: 400, child: false },
    { name: "Read", failed: null, duration: null, child: false },
  ],
};
const report: RequestReport = {
  skipped: 0, unreadable: 1, unmatched: 0, ambiguous: 0,
  sessions: [{
    title: "Check changes", parent: "Main", requests: [row, { ...row, tools: [], elapsed: 6000, outcome: "Stopped" }],
    readings: [reading(null, 100000, 200000), reading(0, 300000, 600000), reading(1, 10000, 0)],
  }],
};

it("subtracts inherited spend, handles resets and keeps simultaneous requests separate", () => {
  const [a, b] = requestRows(report);
  expect(a).toMatchObject({ tokens: 600000, cached: 400000, input: 200000, model, usd: 0.6 });
  expect(b).toMatchObject({ tokens: 10000, cached: 0, usd: 0.025 });
});

it("counts each steered or stopped request once, regardless of retries or number of turns", () => {
  const [done, stopped] = requestRows(report);
  const stats = outcomes([
    done, stopped, { ...done, turns: 3, steers: 4 }, { ...stopped, steers: 2 },
    { ...done, outcome: "Failed" }, { ...done, outcome: "Running" }, { ...done, outcome: "Incomplete" },
  ]);
  expect(stats).toEqual({ completed: 2, failed: 1, stopped: 2, finished: 5, steered: 2, interventions: 3 });
});

it("omits missing durations and results from percentiles and success rates", () => {
  expect(reliability(requestRows(report))).toEqual([
    { name: "Read", count: 3, missing: 1, success: 50, failed: 1, median: 300, p95: 400, n: 2 },
  ]);
  expect(timing([null])).toEqual({ n: 0, median: null, p95: null });
  expect(timing(Array.from({ length: 20 }, (_, i) => i + 1)).p95).toEqual(19);
});

it("asks only the local server and recovers after an upgrade", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  const sample = { ...report, sessions: [...report.sessions, {
    title: "Test", parent: null, readings: [],
    requests: [{ ...row, model: "custom", steers: 2, elapsed: null, outcome: "Running", tools: [] }],
  }] };
  const invoke = vi.spyOn(transport, "invoke").mockRejectedValueOnce("unknown command").mockResolvedValue(sample);
  try {
    await act(async () => root.render(<RequestUsage />));
    expect(el.textContent).toContain("Update the local server");
    await act(async () => el.querySelector<HTMLButtonElement>('[aria-label="Refresh requests"]')!.click());
    expect(invoke.mock.calls).toEqual(Array(2).fill(["request_usage", { since: expect.any(Number) }, transport.LOCAL]));
    expect(el.querySelector('[data-setting="Requests"]')).toBeTruthy();
    expect(el.querySelector('[data-setting="Tool reliability"]')?.textContent).toContain("50%");
    expect(el.textContent).toContain("Crew of Main");
    expect(el.textContent).toContain("Stopped");
    const comparison = (by: string) => [...el.querySelectorAll('table[aria-label="Requests by ' + by + '"] tbody tr')]
      .map(tr => [...tr.querySelectorAll("td")].slice(0, 5).map(td => td.firstChild?.textContent));
    expect(comparison("agent")).toEqual([["50%", "33.3%", "66.7%", "4s", "6s"]]);
    await act(async () => [...el.querySelectorAll("button")].find(b => b.textContent === "Model")!.click());
    expect(comparison("model")).toEqual([
      ["50%", "0%", "50%", "4s", "6s"], ["—", "100%", "100%", "—", "—"],
    ]);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    invoke.mockRestore();
    vi.unstubAllGlobals();
  }
});
