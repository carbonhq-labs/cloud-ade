import { createHash } from "node:crypto";
import { readPosts, teammateMentions } from "./board.mjs";
import { cut, field, now, requireThat } from "./plans.mjs";

/** What teammates sent each member. A row goes with the membership it belongs to. */
export const inboxSchema = postgres => `
  CREATE TABLE IF NOT EXISTS inbox(
    id ${postgres ? "SERIAL PRIMARY KEY" : "INTEGER PRIMARY KEY AUTOINCREMENT"}, workspace TEXT NOT NULL, member TEXT NOT NULL,
    actor TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL, title TEXT NOT NULL, excerpt TEXT NOT NULL,
    source TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER NOT NULL DEFAULT 0,
    UNIQUE(workspace,member,source), FOREIGN KEY(workspace,member) REFERENCES members ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS inbox_target ON inbox(workspace,target);`;

/** Rows kept per member and workspace. */
export const kept = 200;

// Where a target lives, for the kinds every member may open. Whoever shares a thread or an Atom has just chosen who may.
const page = "SELECT 1 FROM space_items WHERE workspace=? AND id=? AND pending=0 AND trashed=0";
const targets = {
  comment: page,
  mention: page,
  issue: "SELECT 1 FROM shared_items WHERE workspace=? AND id=? AND kind='issue'",
  share_thread: null,
  share_atom: null,
};

const line = (text, length) => cut(String(text ?? "").replaceAll("\0", "").replace(/\s+/g, " ").trim(), length);

/**
 * Tells `members` that `actor` did something. Call it inside the transaction that did it, so both land or neither does.
 *
 * `target` is the id a row opens: the Page for `comment` and `mention`, the issue for `issue`, the share for the others.
 * `source` names the one thing that happened, such as `comment:<id>`. Each member gets a single row per source, so a
 * retry adds nothing. An issue's source starts with what happened to it, which the app puts in words: `assigned:`,
 * `state:` with the new status as its excerpt, or `edited:`. A comment that both mentions someone and answers them
 * counts once: send the mention first.
 *
 * The actor is left out, and so is anyone outside the workspace. Nobody is told about a target that isn't there.
 * Returns the ids of the members told.
 */
export async function notify(store, { workspace, members, actor, kind, target, title, excerpt = "", source }) {
  requireThat(Object.hasOwn(targets, kind), "Unknown notification.", 500);
  requireThat([workspace, actor, target, source].every(value => typeof value === "string" && value), "Check the notification.", 500);
  const people = [...new Set(members)].filter(member => member !== actor);
  if (!people.length) return [];
  return store.atomic(async () => {
    if (targets[kind] && !await store.one(targets[kind], workspace, target)) return [];
    const told = [];
    for (const member of people) {
      const { changes } = await store.run(`INSERT INTO inbox(workspace,member,actor,kind,target,title,excerpt,source,created)
        SELECT workspace,"user",?,?,?,?,?,?,CAST(? AS INTEGER) FROM members WHERE workspace=? AND "user"=?
        ON CONFLICT(workspace,member,source) DO NOTHING`,
        actor, kind, target, line(title, 240) || "Untitled", line(excerpt, 240), source, now(), workspace, member);
      if (!Number(changes)) continue;
      told.push(member);
      await store.run(`DELETE FROM inbox WHERE workspace=? AND member=? AND id<=
        (SELECT id FROM inbox WHERE workspace=? AND member=? ORDER BY id DESC LIMIT 1 OFFSET ${kept})`, workspace, member, workspace, member);
    }
    return told;
  });
}

/**
 * Removes the rows about `target`, for everyone or for `members` alone. Call it where the target is deleted, or where
 * somebody stops being able to open it. Leaving the workspace needs no call.
 */
export async function forget(store, { workspace, target, members }) {
  if (!members) return void await store.run("DELETE FROM inbox WHERE workspace=? AND target=?", workspace, target);
  for (const member of new Set(members)) {
    await store.run("DELETE FROM inbox WHERE workspace=? AND target=? AND member=?", workspace, target, member);
  }
}

const onBoard = "board:";

async function list(store, workspace, user) {
  const stored = await store.all(`SELECT i.id,i.kind,i.target,i.title,i.excerpt,i.source,i.created,i.seen,i.actor,
    (SELECT name FROM "user" u WHERE u.id=i.actor) AS name FROM inbox i WHERE i.workspace=? AND i.member=?
    AND (i.kind NOT IN ('comment','mention') OR EXISTS (SELECT 1 FROM space_items s
      WHERE s.workspace=i.workspace AND s.id=i.target AND s.pending=0 AND s.trashed=0)) ORDER BY i.id DESC`, workspace, user.id);
  const mentions = await teammateMentions(store, workspace, user, kept);
  return [
    ...stored.map(({ seen, actor, name, ...row }) => ({ ...row, id: String(row.id), created: Number(row.created), unread: !seen,
      actor: { id: actor, name: name ?? null } })),
    ...mentions.map(post => ({ id: onBoard + post.id, kind: "mention", target: post.thread, title: post.channel, excerpt: line(post.text, 240),
      source: onBoard + post.id, channel: post.channel, created: Math.floor(Date.parse(post.created) / 1000), unread: post.unread,
      actor: { id: post.member, name: post.name } })),
  ].sort((a, b) => b.created - a.created);
}

/** What teammates sent the person asking, newest first. Board mentions are read from the Board, whose read state they share. */
export async function inbox(store, user, data, verify = store.paid) {
  const workspace = field(data.workspace, "workspace");
  requireThat(data.expectedMember === undefined || data.expectedMember === user.id, "Account changed.", 403);
  if (data.command === "read") {
    const { ids } = data;
    requireThat(Array.isArray(ids) && ids.length <= 2 * kept && ids.every(id => typeof id === "string"), "Choose notifications.");
    const posts = ids.filter(id => id.startsWith(onBoard)).map(id => id.slice(onBoard.length));
    const rows = ids.filter(id => !id.startsWith(onBoard));
    requireThat(rows.every(id => /^[1-9]\d{0,8}$/.test(id)), "Choose notifications.");
    return store.atomic(async () => {
      await verify(await store.access(workspace, user.id, false, true));
      if (rows.length) await store.run(`UPDATE inbox SET seen=1 WHERE workspace=? AND member=? AND id IN (${rows.map(() => "?").join(",")})`,
        workspace, user.id, ...rows.map(Number));
      await readPosts(store, workspace, user.id, posts);
      return {};
    });
  }
  requireThat(data.command === "list", "Unknown Inbox action.");
  await verify(await store.access(workspace, user.id));
  const rows = await list(store, workspace, user);
  const version = createHash("sha256").update(JSON.stringify(rows)).digest("hex");
  return version === data.known ? { unchanged: true, version } : { version, rows };
}
