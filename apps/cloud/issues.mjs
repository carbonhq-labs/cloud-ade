import { randomUUID } from "node:crypto";
import { forget, notify } from "./inbox.mjs";
import { field, now, requireThat } from "./plans.mjs";
import { workflow } from "./settings.mjs";

/** Issues, and on the private service the pages, folders and canvases apps shared there before Spaces. */
export const sharedSchema = postgres => `
  CREATE TABLE IF NOT EXISTS shared_items(
    id TEXT PRIMARY KEY, workspace TEXT NOT NULL REFERENCES workspaces ON DELETE CASCADE,
    creator TEXT NOT NULL, kind TEXT NOT NULL, parent TEXT, title TEXT NOT NULL,
    body TEXT NOT NULL, state TEXT, assignee TEXT, revision INTEGER NOT NULL, updated INTEGER NOT NULL${postgres ? ", rowid BIGSERIAL" : ""}
  );
  CREATE INDEX IF NOT EXISTS shared_listing ON shared_items(workspace,kind);`;

export const issueBody = 256 * 1024;
/** A request carries a whole issue, and JSON may escape its text. */
export const issueLimit = 2 * 1024 * 1024;
export const issueActions = new Set(["sharedList", "sharedRead", "sharedWrite", "sharedDelete"]);

/** Takes someone who is leaving off their issues, or those could never be saved again. */
export const unassign = (store, workspace, member) =>
  store.run("UPDATE shared_items SET assignee=NULL,revision=revision+1 WHERE workspace=? AND assignee=?", workspace, member);

/** What a workspace's issues answer. Everything here finds issues alone, whatever else the table holds. */
export function issues(store, verify) {
  const { one, all, run } = store;

  async function find(w, id) {
    const row = await one("SELECT * FROM shared_items WHERE workspace=? AND id=? AND kind='issue'", w.id, field(id, "item"));
    requireThat(row, "This item is no longer available.", 404);
    return row;
  }
  async function labelled(w, rows) {
    const details = new Map((await all("SELECT * FROM issue_details WHERE workspace=?", w.id)).map(d => [d.issue, d]));
    for (const row of rows) {
      const info = details.get(row.id);
      if (info) Object.assign(row, { number: info.number, labels: JSON.parse(info.labels) });
    }
    return rows;
  }
  async function list(w) {
    return labelled(w, await all(`SELECT id,creator,kind,parent,title,state,assignee,revision,updated
      FROM shared_items WHERE workspace=? AND kind='issue' ORDER BY updated DESC,rowid DESC`, w.id));
  }
  async function read(w, data) {
    const row = await find(w, data.id);
    if (data.known !== undefined && row.revision === data.known) return { unchanged: true, revision: row.revision };
    return (await labelled(w, [row]))[0];
  }
  /** Tells whoever is now assigned, and the creator of an issue somebody else changed. Nobody hears twice about one save. */
  async function tell(w, user, old, issue) {
    const event = { workspace: w.id, actor: user.id, kind: "issue", target: issue.id, title: issue.title };
    const revision = (old?.revision ?? 0) + 1;
    const assigned = issue.assignee && issue.assignee !== old?.assignee ? [issue.assignee] : [];
    await notify(store, { ...event, members: assigned, source: `assigned:${issue.id}:${revision}` });
    if (!old || assigned.includes(old.creator)) return;
    const moved = issue.state !== old.state;
    if (!moved && ["title", "body", "assignee", "labels"].every(key => issue[key] === old[key])) return;
    await notify(store, { ...event, members: [old.creator], excerpt: moved ? issue.state : "",
      source: `${moved ? "state" : "edited"}:${issue.id}:${revision}` });
  }
  /** The one way an issue is created or changed. The caller holds the workspace's lock. */
  async function write(w, user, data) {
    const old = data.id ? await find(w, data.id) : null;
    requireThat(!old || old.revision === data.revision, "Someone edited this item. Reload before saving.", 409);
    requireThat(old || data.kind === "issue", "Choose a workspace item.");
    const title = field(data.title, "title", 200);
    const body = data.body ?? "";
    requireThat(typeof body === "string" && !body.includes("\0"), "Check the description.");
    requireThat(Buffer.byteLength(body) <= issueBody, "Document too large.");
    const assignee = data.assignee ? field(data.assignee, "assignee") : null;
    if (assignee) await store.access(w.id, assignee);
    const flow = await workflow(store, w.id);
    const state = data.state ?? old?.state ?? flow.states[0];
    requireThat(flow.states.includes(state), "Invalid issue status.");
    const prev = old && await one("SELECT number,labels FROM issue_details WHERE issue=?", old.id);
    const labels = data.labels ?? JSON.parse(prev?.labels ?? "[]");
    requireThat(Array.isArray(labels) && labels.length <= 50 && labels.every(v => flow.labels.includes(v)), "Invalid issue labels.");
    const id = old?.id ?? randomUUID();
    if (old) await run("UPDATE shared_items SET title=?,body=?,state=?,assignee=?,revision=revision+1,updated=? WHERE id=?", title, body, state, assignee, now(), id);
    else await run("INSERT INTO shared_items VALUES(?,?,?,'issue',NULL,?,?,?,?,1,?)", id, w.id, user.id, title, body, state, assignee, now());
    const number = prev?.number ?? (await one("SELECT COALESCE(MAX(number),0)+1 AS n FROM issue_details WHERE workspace=?", w.id)).n;
    const tagged = JSON.stringify([...new Set(labels)]);
    await run("INSERT INTO issue_details VALUES(?,?,?,?) ON CONFLICT(issue) DO UPDATE SET labels=excluded.labels", w.id, id, number, tagged);
    await tell(w, user, old && { ...old, labels: prev?.labels ?? "[]" }, { id, title, body, state, assignee, labels: tagged });
    return { id };
  }
  async function remove(w, user, data) {
    const row = await find(w, data.id);
    requireThat(row.creator === user.id || w.owner === user.id, "Only the creator or owner can remove this.", 403);
    requireThat(row.revision === data.revision, "This item has changed. Refresh first.", 409);
    // The details stay, so a later issue never takes this one's number.
    await run("UPDATE issue_details SET labels='[]' WHERE issue=?", row.id);
    await run("DELETE FROM shared_items WHERE id=?", row.id);
    await forget(store, { workspace: w.id, target: row.id });
  }

  /** Answers one request of a member, for a service whose every check is `verify`. */
  async function dispatch(action, user, data) {
    const workspace = field(data.workspace, "workspace");
    async function enter(writing) {
      const w = await store.access(workspace, user.id, false, writing);
      await verify(w);
      return w;
    }
    if (action === "sharedList") return list(await enter(false));
    if (action === "sharedRead") return read(await enter(false), data);
    return store.atomic(async () => {
      const w = await enter(true);
      return action === "sharedDelete" ? remove(w, user, data) : write(w, user, data);
    });
  }
  return { labelled, read, write, remove, dispatch };
}
