import { usageSpend, type TurnUsage } from "@/lib/apiCost";
import { basename } from "@/lib/format";
import { AGENT_NAMES } from "@/lib/model";
import { usesSubscription, type Machine } from "@/lib/workspaceCloud";
import type { Harness } from "@/types/events";

export type Session = {
  id: string; title: string; model: string; deleted?: boolean;
  turns: { at: number; harness: string; usage: TurnUsage }[];
};
/// What one agent spent in one folder outside Carbon's own threads. Each quarter hour counts from the epoch, and the
/// last figure is tokens the record never split by kind. An empty model was not recorded.
export type OutsideRuns = {
  harness: Harness; cwd: string;
  /// Carbon's own are threads it deleted before it kept their usage or ran before it counted, and Codex subagents,
  /// whose tokens their session's log leaves out.
  starter: "other" | "carbon" | "carbonSubagent";
  spent: [quarter: number, model: string, input: number, output: number, cached: number, writes: number, unsplit: number][];
};
export type Interval = {
  period?: number; machine?: string; creator: string; size: string; kind: string; started: number; seconds: number; weight: number;
};
export type Metric = "minutes" | "usd" | "tokens";
export type Group = "Total" | "Models" | "Members" | "Private work" | "Token type" | "Machines" | "Type";
export type Unit = "day" | "week" | "month";
export type Source = "Local" | "Outside Carbon" | "Subscription" | "API key" | "Cloud";
type Amount = { minutes: number; usd: number; tokens: number; cached: number; unpriced: boolean };
type Entry = Amount & {
  at: number; thread?: string; owner: string; source: Source; privacy: string;
  model?: string; size?: string; kind?: string; input?: number; output?: number; writes?: number; unsplit?: number;
};

export const day = (ms: number) => shift(ms, 0);
/// The start of the day `days` away. Built from the calendar, never moved along it: where the clocks go forward at
/// midnight a day starts at 01:00, and a date carried on from there keeps that hour.
export function shift(ms: number, days: number) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
}
const empty = (): Amount => ({ minutes: 0, usd: 0, tokens: 0, cached: 0, unpriced: false });
const sourceOf = (m: Machine): Source => usesSubscription(m) ? "Subscription" :
  m.modelProvider.startsWith("route:") ? "Cloud" : "API key";
const privacyOf = (m: Machine) => m.audience === "private" && !m.handoff ? "Private" : "Shared";

export function sessionEntries(session: Session, since: number, machine?: Machine) {
  const entries: Entry[] = [];
  const turns = session.turns.map(turn => ({ ...turn, inherited: turn.at < since }));
  usageSpend(session.model, turns, part => {
    const tokens = part.input + part.output + part.cached + part.writes;
    if (!tokens && !part.usd) return;
    entries.push({
      ...part, minutes: 0, tokens, usd: part.usd ?? 0, unpriced: part.usd == null,
      thread: machine ? "cloud:" + machine.id : "local:" + session.id,
      owner: machine?.creator ?? "", source: machine ? sourceOf(machine) : "Local",
      privacy: machine ? privacyOf(machine) : "Private",
    });
  });
  return entries;
}

/// One row per agent and project: a worktree belongs to the project it was cut from.
export function outsideThread({ harness, starter, cwd }: OutsideRuns) {
  const folder = cwd.replace(/[\\/]\.claude[\\/]worktrees[\\/].*$/, "");
  const agent = AGENT_NAMES[harness] + { other: "", carbon: " (earlier threads)", carbonSubagent: " subagents" }[starter];
  // Carbon gives no folder for a thread since deleted.
  const place = basename(folder) || (starter === "carbon" ? "Deleted threads" : "Unknown folder");
  return { id: ["outside", agent, folder].join(":"), title: place + " · " + agent };
}

export function outsideEntries(runs: OutsideRuns) {
  const entries: Entry[] = [];
  const shared = { minutes: 0, thread: outsideThread(runs).id, owner: "", privacy: "Private",
    source: runs.starter === "other" ? "Outside Carbon" as const : "Local" as const };
  for (const [quarter, model, inputTokens, outputTokens, cachedInputTokens, cacheWriteTokens, unsplit] of runs.spent) {
    const at = quarter * 900000;
    if (unsplit) entries.push({ ...empty(), ...shared, at, model: model || "Unknown model", tokens: unsplit, unsplit, unpriced: true });
    const counts = { model, inputTokens, outputTokens, cachedInputTokens, cacheWriteTokens, costUsd: null };
    usageSpend(model, [{ at, harness: runs.harness, usage: { ...counts, perModel: [] } }], part => {
      const tokens = part.input + part.output + part.cached + part.writes;
      if (tokens) entries.push({ ...part, ...shared, tokens, usd: part.usd ?? 0, unpriced: part.usd == null });
    });
  }
  return entries;
}

export function machineEntries(intervals: Interval[], machines: Map<string, Machine>, since: number, now: number) {
  const entries: Entry[] = [];
  for (const row of intervals) {
    const m = row.machine && machines.get(row.machine);
    const end = Math.min(now, (row.started + row.seconds) * 1000);
    let at = Math.max(since, row.started * 1000);
    while (at < end) {
      const until = Math.min(end, shift(day(at), 1));
      entries.push({
        ...empty(), minutes: (until - at) * row.weight / 60000, at: until - 1, size: row.size, kind: row.kind,
        owner: row.creator, privacy: m ? privacyOf(m) : "Other", thread: m ? "cloud:" + m.id : undefined,
        source: m ? sourceOf(m) : "Cloud",
      });
      at = until;
    }
  }
  return entries;
}

function add(target: Amount, row: Amount) {
  target.usd += row.usd;
  target.tokens += row.tokens;
  target.cached += row.cached;
  target.minutes += row.minutes;
  target.unpriced ||= row.unpriced;
}

function groups(row: Entry, group: Group): [string, Amount][] {
  switch (group) {
    case "Models": return row.model ? [[row.model, row]] : [];
    case "Machines": return row.size ? [[row.size, row]] : [];
    case "Type": return row.kind ? [[row.kind, row]] : [];
    case "Members": return [[row.owner, row]];
    case "Private work": return [[row.privacy, row]];
    case "Token type": return Object.entries({
      Input: row.input, Output: row.output, "Cache reads": row.cached, "Cache writes": row.writes, "Not recorded": row.unsplit,
    }).flatMap(([name, tokens]) => tokens ? [[name, { ...empty(), tokens }]] : []);
    case "Total": return [["All", row]];
  }
}

/// The bar a moment falls in, by its first day. Weeks start on Monday.
function barOf(ms: number, unit: Unit, ahead = 0) {
  const d = new Date(ms);
  if (unit === "month") return new Date(d.getFullYear(), d.getMonth() + ahead).getTime();
  return unit === "week" ? shift(ms, ahead * 7 - (d.getDay() + 6) % 7) : shift(ms, ahead);
}

export function report(entries: Entry[], start: number, now: number, source: string, metric: Metric, group: Group) {
  const total = empty();
  const series = new Map<string, Amount>();
  const first = day(start);
  const span = (now - first) / 86400000;
  const unit: Unit = span <= 45 ? "day" : span <= 200 ? "week" : "month";
  const bars = new Map<number, Map<string, number>>();
  const threads = new Map<string, Amount & { last: number; owner: string; source: Source }>();
  const members = new Map<string, Amount & { threads: Set<string> }>();
  let unsplit = false;
  for (let d = first; d <= now; d = barOf(d, unit, 1)) bars.set(d, new Map());
  for (const row of entries) {
    if (row.at < start || row.at > now) continue;
    if (source !== "All sources" && source !== row.source && !(source === "Cloud" && row.source !== "Local" && row.source !== "Outside Carbon")) continue;
    add(total, row);
    unsplit ||= !!row.unsplit;
    const member = members.get(row.owner) ?? { ...empty(), threads: new Set<string>() };
    add(member, row);
    members.set(row.owner, member);
    if (row.thread) {
      member.threads.add(row.thread);
      const thread = threads.get(row.thread) ?? { ...empty(), last: 0, owner: row.owner, source: row.source };
      add(thread, row);
      thread.last = Math.max(row.at, thread.last);
      threads.set(row.thread, thread);
    }
    const bar = bars.get(Math.max(first, barOf(row.at, unit)))!;
    for (const [name, part] of groups(row, group)) {
      const item = series.get(name) ?? empty();
      add(item, part);
      series.set(name, item);
      bar.set(name, (bar.get(name) ?? 0) + part[metric]);
    }
  }
  return {
    total, unsplit, unit, end: now, bars: [...bars], threads: [...threads], members: [...members],
    series: [...series].sort((a, b) => b[1][metric] - a[1][metric]),
  };
}

export type Report = ReturnType<typeof report>;
