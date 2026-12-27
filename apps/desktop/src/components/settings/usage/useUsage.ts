import { useEffect, useEffectEvent, useState } from "react";
import type { TurnUsage } from "@/lib/apiCost";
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
  const [outside, setOutside] = useState<Outside | string>();
  const [counting, setCounting] = useState(true);
  const load = useEffectEvent((cancelled: () => boolean) => {
    const now = Date.now();
    const notes: string[] = [];
    setLoading(true);
    setCounting(true);
    const split = !!(overview?.sandbox || overview?.hosted);
    const local = invoke<Session[]>("session_usage", { since }, LOCAL).catch(() => {
      notes.push("Local session usage is unavailable.");
      return [];
    });
    void invoke<Outside>("outside_usage", { since }, LOCAL).catch(error => String(error).includes("unknown command")
      ? "Runs outside Carbon appear once Carbon’s background server restarts." : "Usage outside Carbon is unavailable.",
    ).then(answer => {
      if (cancelled()) return;
      setOutside(answer);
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
      setData({ local: sessions ?? [], cloud: tasks.sessions, intervals: rows, notes, now, since });
      setLoading(false);
    });
  });
  useEffect(() => {
    let cancelled = false;
    load(() => cancelled);
    return () => { cancelled = true; };
  }, [revision, since]);
  return { data, loading, outside, counting };
}
