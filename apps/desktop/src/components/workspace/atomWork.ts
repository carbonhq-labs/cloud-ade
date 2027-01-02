import type { SessionIndexItem as Thread, SessionStatus } from "@/types/events";

// Cloud allocates one server per session. Only the Machines view groups them.
export const CLOUD_GROUP = "cloud-";
export function machineGroup(server: string) {
  return server.startsWith(CLOUD_GROUP) ? CLOUD_GROUP : server;
}

export function matchesMachine(filter: string, server?: string | null) {
  return !filter || filter === server || (server != null && filter === machineGroup(server));
}

export const groups = ["Blocked", "Queued", "Running", "Finished", "Stopped", "Offline"] as const;
export type Group = typeof groups[number];
export type Work = {
  group: Group;
  requests: number;
  attention?: "Needs approval" | "Needs an answer" | "Needs a secret";
  unread: boolean;
  queued: number;
};

export function atomWork(
  items: Thread[], statuses: Record<string, SessionStatus>,
  asks: Record<string, { replyAsMessage?: boolean; type?: "questions_asked" | "permission_requested" }[]>, secrets: ReadonlySet<string>,
  queues: Record<string, readonly unknown[]>, connected: (thread: Thread) => boolean,
) {
  const work = new Map<string, Work>();
  for (const item of items) {
    if (item.archived) continue;
    const id = item.sessionId;
    const status = statuses[id] ?? item.status;
    const pending = asks[id] ?? [];
    const blocked = secrets.has(id) || pending.some(ask => !ask.replyAsMessage);
    const queued = queues[id]?.length ?? 0;
    const group = !connected(item) ? "Offline" : blocked ? "Blocked" : status === "in_progress" ? "Running"
      : queued || item.continueAt ? "Queued" : item.interruption && !item.interruption.resumedAt ? "Stopped" : "Finished";
    const attention = pending.some(ask => ask.type === "permission_requested") ? "Needs approval"
      : secrets.has(id) ? "Needs a secret" : pending.length ? "Needs an answer" : undefined;
    work.set(id, { group, attention, requests: pending.length + Number(secrets.has(id)), unread: status === "completed", queued });
  }
  return work;
}

export function workSummary(owner: string, items: Thread[], work: Map<string, Work>) {
  const counts = { Blocked: 0, Queued: 0, Running: 0, Finished: 0, Stopped: 0, Offline: 0 };
  let requests = work.get(owner)?.requests ?? 0;
  let unread = 0;
  let total = 0;
  for (const item of items) {
    if (item.parentSessionId !== owner || item.sessionId === owner || item.archived) continue;
    const row = work.get(item.sessionId);
    if (!row) continue;
    counts[row.group]++;
    requests += row.requests;
    unread += Number(row.unread);
    total++;
  }
  return { counts, requests, unread, total };
}
