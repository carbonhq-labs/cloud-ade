import { distribute, hour, type Entry, type Origin } from "./data";

export type Range = "24h" | "7d" | "30d" | "90d" | "Custom";
export type Filters = { range: Range; from: string; to: string; source: Origin | "All"; projects: string[]; members: string[] };
export const shift = (at: number, days: number) => {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
};
export function day(at: number) {
  const d = new Date(at);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
}
export function defaults(now: number): Filters {
  return { range: "30d", from: day(shift(now,-29)), to: day(now), source: "All", projects: [], members: [] };
}

type Bucket = ReturnType<typeof bucket>;
function bucket(at: number) {
  return { at, issues: 0, pulls: new Set<string>(), merged: 0, without: 0, loops: 0, hours: 0,
    authors: new Map<string, number>(), others: new Map<string, number>(), agents: new Map<string, number>(),
    triggers: new Map<string, number>(), responders: new Map<string, number>() };
}
function increment(map: Map<string, number>, key: string, value: number) {
  map.set(key, (map.get(key) ?? 0) + value);
}
export function contribution(b: Bucket) {
  return b.merged + b.without ? Math.round(100 * b.merged / (b.merged + b.without)) : null;
}

export function summarize(entries: Entry[], filters: Filters, now: number) {
  const { range, source, projects, members, from, to } = filters;
  const hourly = range === "24h";
  const length = hourly ? 24 : range === "Custom" ? 1 + (Date.parse(to) - Date.parse(from)) / (24 * hour) : parseInt(range);
  const end = hourly ? now : shift(range === "Custom" ? Date.parse(to + "T00:00") : now, 1);
  const time = (i: number) => hourly ? end + i * hour : shift(end, i);
  const bins = Array.from({ length: 2 * length }, (_, i) => bucket(time(i - 2 * length)));
  const byTime = new Map(bins.map(b => [b.at, b]));
  const locate = (at: number) => byTime.get(hourly ? end + Math.floor((at - end) / hour) * hour : shift(at, 0));
  const annual = Array.from({ length: 365 }, (_, i) => ({ at: shift(now, i - 364), count: 0 }));
  const days = new Map(annual.map(d => [d.at, d]));
  const heat = Array.from({ length: 168 }, () => 0);
  const current = bucket(time(-length)), last = bucket(time(-2 * length));
  const merged = new Set<string>();
  let first = Infinity;
  for (const e of entries) {
    if (projects.length && !projects.includes(e.project)) continue;
    if (members.length && !members.includes(e.member)) continue;
    if (!e.unassisted && source !== "All" && e.source !== source) continue;
    if (!e.unassisted) first = Math.min(first, e.at);
    const date = days.get(shift(e.at, 0));
    if (date) date.count += e.touches ?? 0;
    if (e.duration) {
      // Synced hours are pre-split and timestamped at the start of their bucket.
      const start = e.bucketed ? e.at : e.at - e.duration;
      const stop = e.bucketed ? e.at + hour : e.at;
      let t = Math.max(last.at, start);
      while (t < Math.min(end, stop)) {
        const b = locate(t)!;
        const next = Math.min(hourly ? b.at + hour : shift(b.at, 1), stop);
        distribute(t, next, (at, ms) => {
          const value = ms / hour * (e.bucketed ? e.duration! / hour : 1);
          const total = at >= current.at ? current : last;
          b.hours += value;
          total.hours += value;
          increment(b.agents, e.member, value);
          if (total === current) {
            const d = new Date(at);
            heat[((d.getDay() + 6) % 7) * 24 + d.getHours()] += value;
          }
        });
        t = next;
      }
    }
    const b = locate(e.at);
    if (!b) continue;
    const total = e.at >= current.at ? current : last;
    const key = e.project + ":" + e.pull;
    if (e.finding) { b.issues++; total.issues++; }
    if (e.pull && !e.unassisted) { b.pulls.add(key); total.pulls.add(key); }
    if (e.merged && !merged.has(key)) {
      merged.add(key);
      const metric = e.unassisted ? "without" : "merged";
      b[metric]++;
      total[metric]++;
      increment(e.unassisted ? b.others : b.authors, e.member, 1);
    }
    if (e.trigger) {
      const count = e.count ?? 1;
      b.loops += count;
      total.loops += count;
      increment(b.triggers, e.trigger, count);
      increment(b.responders, e.member, count);
    }
  }
  return { current, last, bins: bins.slice(length), heat, annual, hourly, first };
}

export type Report = ReturnType<typeof summarize>;
