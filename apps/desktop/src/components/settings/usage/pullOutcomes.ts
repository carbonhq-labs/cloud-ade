import { AGENT_NAMES } from "@/lib/model";
import { sessionBranch } from "@/lib/pr";
import type { SessionIndexItem } from "@/types/events";
import type { Pull } from "../activity/data";

type Candidate = Pick<SessionIndexItem, "harness" | "worktreeName" | "worktreeRemoved" | "branch" | "created" | "model">;
type Group = { agent: string; model: string; merged: number; closed: number; open: number; hours: number[] };

export function pullOutcomes(sessions: Candidate[], pulls: Pull[]) {
  const branches = new Map<string, Candidate | null>();
  for (const item of sessions) {
    const branch = sessionBranch(item);
    if (!branch) continue;
    branches.set(branch, branches.has(branch) || !item.worktreeName ? null : item);
  }
  const groups = new Map<string, Group>();
  let matched = 0;
  for (const pull of pulls) {
    const session = branches.get(pull.headRefName);
    const start = Date.parse(pull.createdAt);
    if (!session || pull.isCrossRepository || !(start >= Date.parse(session.created))) continue;
    matched++;
    const { harness, model } = session;
    const key = JSON.stringify([harness, model]);
    const row: Group = groups.get(key) ?? {
      agent: AGENT_NAMES[harness] || harness, model, merged: 0, closed: 0, open: 0, hours: [],
    };
    if (pull.mergedAt) {
      row.merged++;
      const hours = (Date.parse(pull.mergedAt) - start) / 3600000;
      if (hours >= 0) row.hours.push(hours);
    } else if (pull.closedAt) row.closed++;
    else row.open++;
    groups.set(key, row);
  }
  const rows = [...groups.values()].map(({ hours, ...row }) => {
    hours.sort((a, b) => a - b);
    const mid = hours.length / 2;
    const resolved = row.merged + row.closed;
    return {
      ...row, resolved, rate: resolved ? Math.round(row.merged * 100 / resolved) : null,
      median: hours.length ? (hours[Math.floor(mid)] + hours[Math.ceil(mid) - 1]) / 2 : null,
    };
  });
  return { matched, total: pulls.length, rows: rows.sort((a, b) => b.resolved - a.resolved) };
}
