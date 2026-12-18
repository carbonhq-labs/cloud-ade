import { useEffect, useState } from "react";
import type { TurnUsage } from "@/lib/apiCost";
import { invoke, LOCAL } from "@/lib/transport";
import { isCloudConversation, request, type Machine, type Overview, type Workspace } from "@/lib/workspaceCloud";
import { day, shift, type Interval, type Session } from "./report";

type Snapshot = { spend?: { model: string; partial?: boolean; turns: (TurnUsage & { at?: number })[] }; pending?: boolean };
type Data = {
  local: Session[]; cloud: Session[]; intervals: Interval[];
  notes: string[]; now: number;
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

export function useUsage(w: Workspace | undefined, overview: Overview | undefined, revision: number) {
  const [data, setData] = useState<Data>();
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let cancelled = false;
    const now = Date.now();
    const since = w?.period ? w.period * 1000 : shift(day(now), -29);
    const notes: string[] = [];
    setLoading(true);
    const split = !!(overview?.sandbox || overview?.hosted);
    const local = invoke<Session[]>("session_usage", { since }, LOCAL).catch(() => {
      notes.push("Local session usage is unavailable.");
      return [];
    });
    const intervals = w && (!split || w.period) ? request<Interval[]>("usage", { workspace: w.id }).catch(() => {
      notes.push("Machine breakdown unavailable.");
      return [];
    }) : [];
    const machines = visibleMachines(w, overview);
    const cloud = w && (w.period || !w.plan) ? taskUsage(w, split, machines, () => cancelled) : { sessions: [], missing: false };
    void Promise.all([local, intervals, cloud]).then(([sessions, rows, tasks]) => {
      if (cancelled) return;
      if (tasks.missing) notes.push("Some Cloud tasks have incomplete usage history.");
      if (w && !split && machines.length) notes.push("Cloud model totals cover the latest 30 turns on running machines.");
      if (w?.plan && !w.period) notes.push("Update Carbon Cloud for dated task usage.");
      setData({ local: sessions ?? [], cloud: tasks.sessions, intervals: rows, notes, now });
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [revision]);
  return { data, loading };
}
