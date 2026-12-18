import { usageSpend, type TurnUsage } from "@/lib/apiCost";
import { usesSubscription, type Machine } from "@/lib/workspaceCloud";

export type Session = {
  id: string; title: string; model: string;
  turns: { at: number; harness: string; usage: TurnUsage }[];
};
export type Interval = {
  machine?: string; creator: string; size: string; kind: string; started: number; seconds: number; weight: number;
};
export type Metric = "minutes" | "usd" | "tokens";
export type Group = "Total" | "Models" | "Members" | "Private work" | "Token type" | "Machines" | "Type";
export type Source = "Local" | "Subscription" | "API key" | "Cloud";
type Amount = { minutes: number; usd: number; tokens: number; cached: number; unpriced: boolean };
type Entry = Amount & {
  at: number; thread?: string; owner: string; source: Source; privacy: string;
  model?: string; size?: string; kind?: string; input?: number; output?: number; writes?: number;
};

export const day = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
export function shift(ms: number, days: number) {
  const d = new Date(ms);
  return d.setDate(d.getDate() + days);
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
      Input: row.input, Output: row.output, "Cache reads": row.cached, "Cache writes": row.writes,
    }).flatMap(([name, tokens]) => tokens ? [[name, { ...empty(), tokens }]] : []);
    case "Total": return [["All", row]];
  }
}

export function report(entries: Entry[], start: number, now: number, source: string, metric: Metric, group: Group) {
  const total = empty();
  const series = new Map<string, Amount>();
  const days = new Map<number, Map<string, number>>();
  const threads = new Map<string, Amount & { last: number; owner: string; source: Source }>();
  const members = new Map<string, Amount & { threads: Set<string> }>();
  for (let d = day(start); d <= now; d = shift(d, 1)) days.set(d, new Map());
  for (const row of entries) {
    if (row.at < start || row.at > now) continue;
    if (source !== "All sources" && source !== row.source && !(source === "Cloud" && row.source !== "Local")) continue;
    add(total, row);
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
    const bar = days.get(day(row.at))!;
    for (const [name, part] of groups(row, group)) {
      const item = series.get(name) ?? empty();
      add(item, part);
      series.set(name, item);
      bar.set(name, (bar.get(name) ?? 0) + part[metric]);
    }
  }
  return {
    total, days: [...days], threads: [...threads], members: [...members],
    series: [...series].sort((a, b) => b[1][metric] - a[1][metric]),
  };
}

export type Report = ReturnType<typeof report>;
