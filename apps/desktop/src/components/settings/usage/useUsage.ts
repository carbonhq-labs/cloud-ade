import { useEffect, useEffectEvent, useState } from "react";
import type { TurnUsage } from "@/lib/apiCost";
import { useAgentRecordsVersion } from "@/lib/agentRecords";
import { invoke, LOCAL } from "@/lib/transport";
import { isCloudConversation, request, type Machine, type Overview, type Workspace } from "@/lib/workspaceCloud";
import type { Interval, OutsideRuns, Session } from "./report";

type Snapshot = { spend?: { model: string; partial?: boolean; turns: (TurnUsage & { at?: number })[] }; pending?: boolean };
type Outside = { readsAgentRecords: boolean; runs: OutsideRuns[] };
type Data = {
  local: Session[]; cloud: Session[]; intervals: Interval[];
  notes: string[]; now: number; since: number;
};

export function visibleMachines(w?: Workspace, overview?: Overview) {
  return w?.machines.filter(m => isCloudConversation(m, overview, w) || (!overview?.privateTasks && m.kind === "atom")) ?? [];
}

type Page = Session[] | { rows: Session[]; next: string | null };

/// Years of turns come a page at a time, a session cut by a page's end going on in the next. A server from before
/// pages answers with all of them.
async function localUsage(since: number, before: Session[], cancelled: () => boolean) {
  const byId = new Map<string, Session>();
  let after: string | null = "";
  try {
    while (after !== null && !cancelled()) {
      const page: Page = await invoke<Page>("session_usage", { since, after }, LOCAL);
      const whole = Array.isArray(page);
      for (const row of whole ? page : page.rows) {
        const begun = byId.get(row.id);
        if (begun) for (const turn of row.turns) begun.turns.push(turn);
        else byId.set(row.id, { ...row, turns: [...row.turns] });
      }
      after = whole ? null : page.next;
    }
    return { sessions: [...byId.values()], failed: false };
  } catch {
    // What an earlier load holds stands in for the rest, and for a session cut off halfway.
    const cut = after?.split("#")[0];
    for (const session of before) if (session.id === cut || !byId.has(session.id)) byId.set(session.id, session);
    return { sessions: [...byId.values()], failed: true };
  }
}

async function taskUsage(w: Workspace, split: boolean, machines: Machine[], cancelled: () => boolean) {
  const queue = machines.filter(m => split || m.state === "running");
  const sessions: Session[] = [];
  let missing = false;
  async function worker() {
    while (!cancelled()) {
      const m = queue.shift();
      if (!m) return;
      try {
        const { spend, pending } = await request<Snapshot>(split ? "desktop/read" : "read",
          { workspace: w.id, id: m.id, project: m.project, usageOnly: true });
        const turns = spend?.turns.flatMap(usage => usage.at ? [{ at: usage.at, harness: m.harness, usage }] : []) ?? [];
        if (pending || !spend || turns.length !== spend.turns.length || spend.partial) missing = true;
        // A truncated page starts with counters that may include usage from before this period.
        if (spend?.partial && turns[0]?.usage.perModel?.length) turns[0].at = 0;
        if (spend && turns.length) sessions.push({ id: m.id, title: m.name, model: spend.model, turns });
      } catch { missing = true; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
  return { sessions, missing };
}

/// Usage from `since` on. `outside` comes on its own: the first read of the agents' records can take minutes.
export function useUsage(w: Workspace | undefined, overview: Overview | undefined, revision: number, since: number) {
  const [data, setData] = useState<Data>();
  const [loading, setLoading] = useState(true);
  const [answered, setAnswered] = useState<{ consent: number; outside: Outside | string }>();
  const [counting, setCounting] = useState(true);
  // An answer stands only for the consent it was asked under: a no takes back one already shown or on its way.
  const consent = useAgentRecordsVersion();
  const outside = answered?.consent === consent ? answered.outside : undefined;
  const load = useEffectEvent((cancelled: () => boolean) => {
    const now = Date.now();
    const notes: string[] = [];
    setLoading(true);
    setCounting(true);
    const split = !!(overview?.sandbox || overview?.hosted);
    const local = localUsage(since, data?.local ?? [], cancelled).then(({ sessions, failed }) => {
      if (failed) notes.push(sessions.length ? "Some local session usage couldn’t be loaded." : "Local session usage is unavailable.");
      return sessions;
    });
    void invoke<Outside>("outside_usage", { since }, LOCAL).catch(error => String(error).includes("unknown command")
      ? "Runs outside Carbon appear once Carbon’s background server restarts." : "Usage outside Carbon is unavailable.",
    ).then(answer => {
      if (cancelled()) return;
      setAnswered({ consent, outside: answer });
      setCounting(false);
    });
    const past = !!w?.period && since < w.period * 1000;
    const history = past && overview?.usageHistory ? { since: Math.floor(since / 1000) } : {};
    if (past && !overview?.usageHistory) notes.push("This Carbon Cloud can’t show earlier billing periods yet.");
    const intervals = w && (!split || w.period) ? request<Interval[]>("usage", { workspace: w.id, ...history }).catch(() => {
      notes.push("Machine breakdown unavailable.");
      return [];
    }) : [];
    const machines = visibleMachines(w, overview);
    const cloud = w && (w.period || !w.plan) ? taskUsage(w, split, machines, cancelled) : { sessions: [], missing: false };
    void Promise.all([local, intervals, cloud]).then(([sessions, rows, tasks]) => {
      if (cancelled()) return;
      if (tasks.missing) notes.push("Some Cloud tasks have incomplete usage history.");
      if (w && !split && machines.length) notes.push("Cloud model totals cover the latest 30 turns on running machines.");
      if (w?.plan && !w.period) notes.push("Update Carbon Cloud for dated task usage.");
      setData({ local: sessions, cloud: tasks.sessions, intervals: rows, notes, now, since });
      setLoading(false);
    });
  });
  useEffect(() => {
    let cancelled = false;
    load(() => cancelled);
    return () => { cancelled = true; };
  }, [revision, since, consent]);
  return { data, loading, outside, counting };
}
