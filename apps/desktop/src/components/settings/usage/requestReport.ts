import { usageSpend, type TurnUsage } from "@/lib/apiCost";
import { AGENT_NAMES } from "@/lib/model";
import type { Harness } from "@/types/events";

type Tool = { name: string; failed: boolean | null; duration: number | null; child: boolean };
type Request = {
  at: number; agent: Harness; model: string; inferredModel: boolean; origin: string | null; queued: boolean; queueMs?: number | null; permissionMs?: number | null;
  outcome: string; elapsed: number | null; first: number | null;
  turns: number; steers: number; retries: number; errors: number; subagents: number; tools: Tool[];
};
type Session = {
  title: string; parent: string | null; requests: Request[];
  readings: { request: number | null; harness: string; usage: TurnUsage }[];
};
export type RequestReport = {
  sessions: Session[]; skipped: number; unreadable: number; unmatched: number; ambiguous: number;
};

function sessionRows(session: Session) {
  const rows = session.requests.map(request => ({
    ...request, title: session.title || "Untitled thread", parent: session.parent,
    agent: AGENT_NAMES[request.agent] || request.agent, models: new Set<string>(),
    input: 0, output: 0, cached: 0, writes: 0, tokens: 0, usd: 0, unpriced: false, measured: 0,
  }));
  // Price the entire series before filtering. The index joins parts even when two turns share a timestamp.
  const turns = session.readings.map(({ request, harness, usage }) => ({
    harness, usage, inherited: request == null, at: request ?? undefined,
  }));
  for (const { request, usage } of session.readings) {
    if (request != null && (usage.perModel.length || usage.inputTokens != null || usage.outputTokens != null)) {
      rows[request].measured++;
    }
  }
  usageSpend("", turns, part => {
    const row = rows[part.at];
    const tokens = part.input + part.output + part.cached + part.writes;
    if (!tokens && !part.usd) return;
    row.models.add(part.model);
    row.input += part.input;
    row.output += part.output;
    row.cached += part.cached;
    row.writes += part.writes;
    row.tokens += tokens;
    row.usd += part.usd ?? 0;
    row.unpriced ||= part.usd == null;
  });
  for (const row of rows) {
    row.unpriced ||= !row.measured || row.measured < row.turns;
    if (!row.models.size) row.models.add(row.model || "Unknown model");
    row.model = row.models.size === 1 ? [...row.models][0] : "Multiple models";
  }
  return rows;
}

export type Row = ReturnType<typeof sessionRows>[number];

export function requestRows(report: RequestReport) {
  return report.sessions.flatMap(sessionRows).sort((a, b) => b.at - a.at);
}

export function timing(values: (number | null)[]) {
  const samples = values.filter(v => v != null).sort((a, b) => a - b);
  const n = samples.length;
  return {
    median: n ? (samples[Math.floor((n - 1) / 2)] + samples[Math.floor(n / 2)]) / 2 : null,
    p95: n ? samples[Math.ceil(n * .95) - 1] : null, n,
  };
}

export function groups<T>(rows: T[], key: (row: T) => string) {
  const by = new Map<string, T[]>();
  for (const row of rows) {
    const name = key(row);
    const group = by.get(name);
    if (group) group.push(row);
    else by.set(name, [row]);
  }
  return [...by].sort((a, b) => b[1].length - a[1].length);
}

export function outcomes(rows: Row[]) {
  let completed = 0, failed = 0, stopped = 0, steered = 0, interventions = 0;
  for (const row of rows) {
    if (row.outcome === "Completed") completed++;
    if (row.outcome === "Failed") failed++;
    if (row.outcome === "Stopped") stopped++;
    if (row.steers > 0) steered++;
    if (row.steers > 0 || row.outcome === "Stopped") interventions++;
  }
  return { completed, failed, stopped, steered, interventions, finished: completed + failed + stopped };
}

export function reliability(rows: Row[]) {
  return groups(rows.flatMap(r => r.tools), t => t.name).map(([name, calls]) => {
    const failed = calls.filter(t => t.failed).length;
    const known = calls.filter(t => t.failed != null).length;
    return {
      name, count: calls.length, failed, missing: calls.length - known,
      success: known ? Math.round((known - failed) * 100 / known) : null,
      ...timing(calls.map(t => t.duration)),
    };
  });
}
