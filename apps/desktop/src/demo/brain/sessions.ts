import type { Atom } from "@/components/atoms/types";
import type { SessionIndexItem } from "@/types/events";
import type { OrgAtom } from "./data";
import type { ThreadRow } from "./store";

/// A demo thread in the shape the app's own sidebar and home cards read.
export const asSession = (t: ThreadRow): SessionIndexItem => ({
  sessionId: t.id, title: t.title, harness: "claude_code", cwd: t.project, projectPath: t.project, branch: "main", worktreeName: null, worktreeRemoved: false, titleLocked: false,
  model: "opus", effort: "high", permissionMode: "auto", fast: false, status: t.unread ? "completed" : "idle", forkFrom: null, threadId: null, issues: [], parentSessionId: null,
  created: t.at, modified: t.at, archived: !!t.archived, pinned: !!t.pinned, hidden: false, aside: !!t.aside, continueOff: false,
});

const since = new Date(Date.now() - 3 * 3_600_000).toISOString();
/// An Atom's chat goes by the Atom's own id.
export const asAtom = (a: OrgAtom): Atom => ({
  id: a.id, name: a.name, role: a.role, look: a.look, harness: "claude_code", sessionId: a.id, folder: `/demo/atoms/${a.id}`,
  template: null, created: a.isNew ? new Date().toISOString() : since, routines: [], favorite: false,
});
