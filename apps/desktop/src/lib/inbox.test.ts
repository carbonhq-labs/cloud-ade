import { expect, it } from "vitest";
import { attentionCount } from "@/lib/attention";
import { agentRows, inboxEntries, rowAction, rowExcerpt, type TeammateRow } from "@/lib/inbox";
import type { SessionIndexItem } from "@/types/events";

const item = (sessionId: string, more: Partial<SessionIndexItem> = {}) => ({
  sessionId, title: sessionId, harness: "codex", modified: "2027-01-02T10:00:00Z", status: "idle",
  archived: false, hidden: false, parentSessionId: null, ...more,
}) as SessionIndexItem;
const row = (more: Partial<TeammateRow>): TeammateRow => ({
  id: "1", kind: "comment", target: "page", title: "Plan", excerpt: "Looks good", source: "comment:1", created: 1_798_884_000, unread: true,
  actor: { id: "ada", name: "Ada" }, ...more,
});

it("lists exactly the threads the sidebar marks", () => {
  const items = [item("idle"), item("unread", { status: "completed" }), item("running", { status: "in_progress" }),
    item("read", { status: "completed" }), item("blocked", { status: "in_progress" }), item("settled", { status: "completed", archived: true })];
  const statuses = { read: "idle", running: "completed" } as const;
  const rows = agentRows(items, statuses, new Set(["blocked"]));
  expect(rows.map(r => [r.sessionId, r.asking])).toEqual([["unread", false], ["running", false], ["blocked", true]]);
  expect(attentionCount(statuses, { blocked: ["ask"] }, items.filter(i => !i.archived))).toBe(rows.length);
});

it("puts a hidden thread's question on its parent, as the sidebar does", () => {
  const items = [item("parent"), item("review", { hidden: true, parentSessionId: "parent" }),
    item("done", { hidden: true, parentSessionId: "parent", status: "completed" })];
  expect(agentRows(items, {}, new Set(["review"])).map(r => r.sessionId)).toEqual(["parent"]);
});

it("keeps both halves newest first", () => {
  const entries = inboxEntries(agentRows([item("old", { status: "completed" })], {}, new Set()),
    [row({ id: "before", created: Date.parse("2027-01-02T09:00:00Z") / 1000 }), row({ id: "after", created: Date.parse("2027-01-02T11:00:00Z") / 1000 })]);
  expect(entries.map(e => e.agent?.sessionId ?? e.row?.id)).toEqual(["after", "old", "before"]);
});

it("says what happened to an issue and keeps a status out of the excerpt", () => {
  const issue = (source: string, excerpt = "") => row({ kind: "issue", title: "Fix login", source, excerpt });
  expect(rowAction(issue("assigned:i:2"))).toBe("Assigned Fix login to you");
  expect(rowAction(issue("state:i:3", "Done"))).toBe("Moved Fix login to Done");
  expect(rowAction(issue("edited:i:4"))).toBe("Edited Fix login");
  expect(rowExcerpt(issue("state:i:3", "Done"))).toBe("");
  expect(rowExcerpt(row({}))).toBe("Looks good");
});
