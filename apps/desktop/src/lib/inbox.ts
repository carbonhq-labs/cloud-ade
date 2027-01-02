import { withHiddenAsks, inSidebar } from "@/lib/crew";
import { wantsReader } from "@/lib/attention";
import { translate } from "@/lib/i18n";
import type { SessionIndexItem, SessionStatus } from "@/types/events";

/// Something a teammate sent, as `apps/cloud/inbox.mjs` answers it.
export type TeammateRow = {
  id: string;
  kind: "comment" | "mention" | "issue" | "share_thread" | "share_atom";
  /// What the row opens: a Page, a Board thread's first message, an issue or a share.
  target: string;
  title: string;
  excerpt: string;
  /// The one thing that happened. For an issue its first word says what: `assigned`, `state` or `edited`.
  source: string;
  /// Set on a Board mention alone.
  channel?: string;
  created: number;
  unread: boolean;
  actor: { id: string; name: string | null };
};

export type AgentRow = Pick<SessionIndexItem, "sessionId" | "title" | "harness" | "modified"> & { asking: boolean };

/// The reader's own threads that want them, by the sidebar's own rule. Nothing is stored: a row lasts as long as the
/// thread's mark does.
export function agentRows(
  items: SessionIndexItem[], statuses: Record<string, SessionStatus>, asking: ReadonlySet<string>,
): AgentRow[] {
  const active = items.filter(item => !item.archived);
  const waiting = withHiddenAsks(active, asking);
  return inSidebar(active)
    .filter(item => wantsReader(waiting.has(item.sessionId), statuses[item.sessionId] ?? item.status))
    .map(({ sessionId, title, harness, modified }) => ({ sessionId, title, harness, modified, asking: waiting.has(sessionId) }));
}

export type InboxEntry = { at: number } & ({ agent: AgentRow; row?: undefined } | { row: TeammateRow; agent?: undefined });

/// Both halves as one list, newest first.
export function inboxEntries(agents: AgentRow[], rows: TeammateRow[]): InboxEntry[] {
  return [
    ...agents.map(agent => ({ at: Date.parse(agent.modified), agent })),
    ...rows.map(row => ({ at: row.created * 1000, row })),
  ].sort((a, b) => b.at - a.at);
}

/// What happened, for the line under the teammate's name. Whole sentences, so each language orders its own.
export function rowAction({ kind, title, source, excerpt }: TeammateRow): string {
  switch (kind) {
    case "comment": return translate("Commented on {{0}}", title);
    case "mention": return translate("Mentioned you in {{0}}", title);
    case "share_thread": return translate("Shared the thread {{0}}", title);
    case "share_atom": return translate("Shared the Atom {{0}}", title);
    case "issue":
      if (source.startsWith("assigned:")) return translate("Assigned {{0}} to you", title);
      if (source.startsWith("state:")) return translate("Moved {{0}} to {{1}}", title, excerpt);
      return translate("Edited {{0}}", title);
    default: return title;
  }
}

/// The teammate's own words, where the row has any.
export const rowExcerpt = (row: TeammateRow) => row.kind === "issue" ? "" : row.excerpt;

export const actorName = (row: TeammateRow) => row.actor.name ?? translate("Former member");
