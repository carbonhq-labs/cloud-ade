import { randomUUID } from "node:crypto";
import { field, requireThat } from "./plans.mjs";

export const boardSchema = postgres => `
  CREATE TABLE IF NOT EXISTS boards(
    workspace TEXT PRIMARY KEY REFERENCES workspaces ON DELETE CASCADE,
    revision INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS board_channels(
    workspace TEXT REFERENCES boards ON DELETE CASCADE, path TEXT NOT NULL, position INTEGER NOT NULL, archived TEXT, purge TEXT,
    PRIMARY KEY(workspace,path)
  );
  CREATE TABLE IF NOT EXISTS board_posts(
    workspace TEXT NOT NULL, id ${postgres ? "SERIAL PRIMARY KEY" : "INTEGER PRIMARY KEY AUTOINCREMENT"}, channel TEXT NOT NULL, parent INTEGER, member TEXT NOT NULL,
    name TEXT NOT NULL, handle TEXT NOT NULL, created TEXT NOT NULL, body TEXT NOT NULL, labels TEXT NOT NULL,
    settled INTEGER NOT NULL DEFAULT 0, task INTEGER NOT NULL DEFAULT 0, done INTEGER NOT NULL DEFAULT 0,
    profile TEXT, request TEXT, revision INTEGER NOT NULL, lease TEXT, epoch INTEGER NOT NULL DEFAULT 0,
    result TEXT, hold TEXT, settlement TEXT, settlement_reply INTEGER,
    UNIQUE(workspace,member,profile,request), UNIQUE(workspace,id), FOREIGN KEY(workspace,channel) REFERENCES board_channels ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS board_events ON board_posts(workspace,channel,revision);
  CREATE INDEX IF NOT EXISTS board_feed ON board_posts(workspace,channel,parent,id);
  CREATE INDEX IF NOT EXISTS board_thread ON board_posts(workspace,parent,id);
  CREATE TABLE IF NOT EXISTS board_reads(
    workspace TEXT NOT NULL, member TEXT NOT NULL, scope TEXT NOT NULL, cursor INTEGER NOT NULL,
    PRIMARY KEY(workspace,member,scope), FOREIGN KEY(workspace,member) REFERENCES members ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS board_reactions(
    workspace TEXT NOT NULL, post INTEGER NOT NULL, member TEXT NOT NULL, emoji TEXT NOT NULL,
    PRIMARY KEY(workspace,post,member,emoji), FOREIGN KEY(workspace,post) REFERENCES board_posts(workspace,id) ON DELETE CASCADE
  );`;

// Keep numeric thread links disjoint from local log indexes.
const offset = 1_000_000_000_000;
const external = id => String(offset + id);

function postId(value) {
  requireThat(typeof value === "string" && /^1\d{12}$/.test(value) && Number(value) > offset && Number(value) <= offset + 2147483647, "Choose a post.");
  return Number(value) - offset;
}

function labels(input = {}) {
  requireThat(input && typeof input === "object" && !Array.isArray(input) && Object.keys(input).length <= 16, "Check labels.");
  for (const [key, value] of Object.entries(input)) {
    requireThat(/^[a-zA-Z0-9][\w.-]{0,63}$/.test(key) && !/^(board|carbon)\./i.test(key) &&
      typeof value === "string" && value.length <= 256, "Check labels.");
  }
  return JSON.stringify(input);
}

export function person({ id, name }) {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24);
  return { handle: (slug || "member") + "-" + id.slice(0, 6).toLowerCase(), name, avatar: null };
}

/** Whether `text` names `handle` outside code. */
const names = (text, handle) => !!text.replace(/```[\s\S]*?```|`[^`\n]*`/g, "").toLowerCase()
  .match(/(?<![\w./])@[\w/-]+/g)?.includes("@" + handle);

const readCursors = async (store, workspace, uid) => new Map((await store.all("SELECT scope,cursor FROM board_reads WHERE workspace=? AND member=?",
  workspace, uid)).map(row => [row.scope, row.cursor]));
const seenUpTo = (reads, row) => Math.max(reads.get("channel:" + row.channel) ?? 0, reads.get("thread:" + (row.parent ?? row.id)) ?? 0);

/** The newest posts teammates mention `user` in, for the Inbox. The caller has checked access. */
export async function teammateMentions(store, workspace, user, limit) {
  const { handle } = person(user);
  const rows = await store.all(`SELECT p.id,p.parent,p.channel,p.member,p.name,p.profile,p.created,p.body FROM board_posts p
    JOIN board_channels c ON c.workspace=p.workspace AND c.path=p.channel
    WHERE p.workspace=? AND p.member<>? AND c.archived IS NULL AND lower(p.body) LIKE ? ORDER BY p.id DESC LIMIT ?`,
    workspace, user.id, `%@${handle}%`, limit);
  const reads = await readCursors(store, workspace, user.id);
  return rows.filter(row => names(row.body, handle)).map(row => ({ id: external(row.id), thread: external(row.parent ?? row.id), channel: row.channel,
    member: row.member, name: row.profile ?? row.name, text: row.body, created: row.created, unread: row.id > seenUpTo(reads, row) }));
}

/** Marks each post's thread read up to it. Call it inside a transaction that holds the workspace. */
export async function readPosts(store, workspace, uid, ids) {
  let changed = 0;
  for (const id of ids.map(postId)) {
    const { changes } = await store.run(`INSERT INTO board_reads SELECT workspace,?,'thread:' || COALESCE(parent,id),id FROM board_posts
      WHERE workspace=? AND id=? ON CONFLICT(workspace,member,scope)
      DO UPDATE SET cursor=excluded.cursor WHERE board_reads.cursor < excluded.cursor`, uid, workspace, id);
    changed += Number(changes);
  }
  if (changed) await store.run("UPDATE boards SET revision=revision+1 WHERE workspace=?", workspace);
}

const queries = new Set(["board_overview", "board_feed", "board_thread", "board_mentions", "board_threads",
  "board_inbox", "board_tasks", "board_task", "board_revision", "board_events", "board_channel", "board_channel_impact",
  "board_roots", "board_lookup", "board_list", "board_history"]);

export function organizationBoard(store, user, data, verify = store.paid) {
  const { one, all, run } = store;
  const workspace = field(data.workspace, "workspace");
  const { command } = data;
  const uid = user.id;
  requireThat(data.expectedMember === undefined || data.expectedMember === uid, "Account changed.", 403);
  const writing = !queries.has(command);
  return store.atomic(async () => {
    const w = await store.access(workspace, uid, false, writing);
    await verify(w);
    let board = await one("SELECT revision FROM boards WHERE workspace=?", workspace);
    if (!board) {
      const created = await run("INSERT INTO boards(workspace) VALUES(?) ON CONFLICT DO NOTHING", workspace);
      if (created.changes) await run("INSERT INTO board_channels(workspace,path,position) VALUES(?,'general',0)", workspace);
      board = await one("SELECT revision FROM boards WHERE workspace=?", workspace);
    }
    const profile = data.profile ?? null;
    requireThat(profile === null || typeof profile === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(profile), "Check profile.");
    const actor = principal(uid, profile);
    const key = data.key == null ? null : field(data.key, "request", 200);
    if (await one("SELECT 1 FROM board_channels WHERE workspace=? AND purge<=?", workspace, new Date().toISOString())) {
      await run("DELETE FROM board_channels WHERE workspace=? AND purge<=?", workspace, new Date().toISOString());
      await run("UPDATE boards SET revision=revision+1 WHERE workspace=?", workspace);
      board.revision++;
    }
    if (command === "board_revision") return { ...board, owner: person(user), member: uid, name: w.name };
    if (command === "board_events") {
      const after = Number(data.after);
      requireThat(Number.isSafeInteger(after) && after >= 0, "Check cursor.");
      const rows = await all(`SELECT p.*,r.labels AS inherited FROM board_posts p
        JOIN board_channels c ON c.workspace=p.workspace AND c.path=p.channel
        LEFT JOIN board_posts r ON r.workspace=p.workspace AND p.parent=r.id
        WHERE p.workspace=? AND p.channel=? AND p.revision>? AND c.archived IS NULL ORDER BY p.revision LIMIT 100`,
        workspace, field(data.channel, "channel", 120), after);
      const events = rows.map(row => ({ cursor: String(row.revision), type: "message.posted", message: message(row),
        inherited: JSON.parse(row.inherited ?? "{}") }));
      return { events, cursor: String(rows.at(-1)?.revision ?? board.revision) };
    }
    if (command === "board_roots") {
      const limit = data.limit ?? 20;
      requireThat(Number.isInteger(limit) && limit >= 1 && limit <= 100, "Check limit.");
      const rows = await all(`SELECT p.*, (SELECT COUNT(*) FROM board_posts r WHERE r.workspace=p.workspace AND r.parent=p.id) AS replies
        FROM board_posts p WHERE workspace=? AND channel=? AND parent IS NULL ORDER BY id DESC LIMIT ?`,
        workspace, field(data.channel, "channel", 120), limit);
      return { threads: rows.map(row => ({ message: message(row), replies: Number(row.replies) })) };
    }
    if (command === "board_history") {
      const target = await one("SELECT id,parent FROM board_posts WHERE workspace=? AND id=?", workspace, postId(data.id));
      requireThat(target, "Thread unavailable.", 404);
      const id = target.parent ?? target.id;
      const rows = await all("SELECT * FROM board_posts WHERE workspace=? AND (id=? OR parent=?) ORDER BY id", workspace, id, id);
      return { message: message(rows[0]), replies: rows.slice(1).map(message) };
    }
    if (command === "board_lookup" || key && ["board_post","board_reply"].includes(command)) {
      requireThat(profile && key, "Check profile and request.");
      const saved = await one("SELECT * FROM board_posts WHERE workspace=? AND member=? AND profile=? AND request=?", workspace, uid, profile, key);
      if (saved || command === "board_lookup") return { message: saved ? message(saved) : null };
    }
    if (command === "board_channel") {
      const channel = field(data.channel, "channel", 120);
      const row = await one("SELECT path FROM board_channels WHERE workspace=? AND path=? AND archived IS NULL", workspace, channel);
      return { channel, exists: !!row, private: false, allowed: true, organization: w.name, others: ["everyone in " + w.name] };
    }
    if (command === "board_list") {
      const rows = await all("SELECT * FROM board_channels WHERE workspace=? ORDER BY position", workspace);
      return { channels: await Promise.all(rows.filter(row => !!row.archived === !!data.archived).map(async row =>
        ({ path: row.path, archived: archive(row), ...(await contents(store, workspace, row.path)) }))) };
    }
    if (command === "board_channel_impact") {
      const path = field(data.path, "channel", 120);
      const row = await one("SELECT * FROM board_channels WHERE workspace=? AND path=?", workspace, path);
      requireThat(row, "Channel unavailable.", 404);
      return { channel: path, archived: archive(row), contents: await contents(store, workspace, path),
        atom: null, followers: [], automations: [], routines: [], unfollowed: [], pausedAutomations: [], pausedRoutines: [] };
    }
    const owner = person(user);
    if (!writing) return view(store, w, uid, owner, data, board.revision);

    // Every write holds the workspace lock. Its revision doubles as the post cursor.
    const advance = async () => {
      await run("UPDATE boards SET revision=revision+1 WHERE workspace=?", workspace);
      return ++board.revision;
    };
    const channel = async (path, archived = false) => {
      const row = await one("SELECT * FROM board_channels WHERE workspace=? AND path=?", workspace, field(path, "channel", 120));
      requireThat(row, "Channel unavailable.", 404);
      requireThat(archived || !row.archived, "Channel archived.", 409);
      return row.path;
    };
    const post = async id => {
      const row = await one("SELECT * FROM board_posts WHERE workspace=? AND id=?", workspace, postId(id));
      requireThat(row, "Post unavailable.", 404);
      return row;
    };
    const add = async (path, parent, text, tags, task, request) => {
      const revision = await advance();
      return one(`INSERT INTO board_posts(workspace,channel,parent,member,name,handle,created,body,labels,profile,task,request,revision)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *`, workspace, path, parent, uid, owner.name, owner.handle,
        new Date().toISOString(), text, labels(tags), profile, task ? 1 : 0, request, revision);
    };
    if (command === "board_create_channel") {
      const path = field(data.path, "channel", 120);
      requireThat(!path.toLowerCase().startsWith("atoms/"), "Atom channels are private.");
      requireThat(/^[\w-]+(?:\/[\w-]+)*$/.test(path), "Use letters, numbers, dashes, underscores and slashes.");
      const result = await run("INSERT INTO board_channels(workspace,path,position) VALUES(?,?,?) ON CONFLICT DO NOTHING", workspace, path, await advance());
      requireThat(result.changes, "Channel already exists.", 409);
      return sharedChannel(path, w.name);
    }
    if (["board_channel_move","board_archive_channel","board_restore_channel","board_delete_channel"].includes(command)) {
      requireThat(w.owner === uid || await store.admin(workspace, uid), "Only admins can manage channels.", 403);
      const path = await channel(data.path, true);
      await advance();
      if (command !== "board_channel_move") {
        const counts = await contents(store, workspace, path);
        const row = await one("SELECT archived,purge FROM board_channels WHERE workspace=? AND path=?", workspace, path);
        requireThat(!!row.archived === (command !== "board_archive_channel"), "Channel state changed.", 409);
        if (command === "board_delete_channel") {
          await run("DELETE FROM board_channels WHERE workspace=? AND path=?", workspace, path);
          return { channel: path, removed: counts };
        }
        const at = row.archived ? null : new Date().toISOString();
        const purgeAt = at && new Date(Date.now() + 30 * 86400000).toISOString();
        await run("UPDATE board_channels SET archived=?,purge=? WHERE workspace=? AND path=?", at, purgeAt, workspace, path);
        return { channel: { path, archived: at && { at, purgeAt } }, contents: counts };
      }
      const paths = (await all("SELECT path FROM board_channels WHERE workspace=? ORDER BY position", workspace))
        .map(row => row.path).filter(value => value !== path);
      const before = paths.indexOf(data.before);
      paths.splice(before < 0 ? paths.length : before, 0, path);
      for (const [position, value] of paths.entries()) {
        await run("UPDATE board_channels SET position=? WHERE workspace=? AND path=?", position, workspace, value);
      }
      return view(store, w, uid, owner, { command: "board_overview" }, board.revision);
    }
    if (command === "board_mark_read") {
      const row = await post(data.upTo);
      const thread = data.threadId !== undefined;
      requireThat(thread ? (row.parent ?? row.id) === postId(data.threadId) : row.channel === data.channel, "Check read position.");
      const scope = thread ? "thread:" + postId(data.threadId) : "channel:" + row.channel;
      const result = await run(`INSERT INTO board_reads VALUES(?,?,?,?) ON CONFLICT(workspace,member,scope)
        DO UPDATE SET cursor=excluded.cursor WHERE board_reads.cursor < excluded.cursor`, workspace, uid, scope, row.id);
      if (result.changes) await advance();
      return {};
    }
    if (command === "board_post" || command === "board_reply") {
      requireThat(!data.attachments?.length, "Files are local to this computer.");
      const text = field(data.text, "message", 16000);
      const target = command === "board_reply" ? await post(data.id) : null;
      const root = target?.parent ? await post(external(target.parent)) : target;
      requireThat(!root?.settled, "Open an active thread.", 409);
      const path = await channel(root?.channel ?? data.channel);
      const row = await add(path, root?.id ?? null, text, data.labels, !root && data.task === true, key);
      if (root && data.alsoPost === true) await add(path, null, text, data.labels, false, null);
      return { id: external(row.id), message: message(row) };
    }
    if (command === "board_claim_ready") {
      const path = await channel(data.channel);
      const tags = Object.entries(JSON.parse(labels(data.labels)));
      const candidates = await all("SELECT * FROM board_posts WHERE workspace=? AND channel=? AND task=1 AND done=0 AND hold IS NULL ORDER BY id", workspace, path);
      const task = candidates.find(row => {
        if (liveLease(row)) return false;
        const values = JSON.parse(row.labels);
        return tags.every(([k, v]) => v.split("|").includes(values[k]));
      });
      if (!task) return {};
      data = { ...data, id: external(task.id) };
    }
    const row = await post(command === "board_make_task" ? data.fromPostId : data.id);
    await channel(row.channel);
    await advance();
    if (command === "board_react") {
      requireThat(["+1","thumbsup","heart","tada","eyes","white_check_mark","rocket"].includes(data.emoji) &&
        typeof data.on === "boolean", "Check reaction.");
      await run(data.on ? "INSERT INTO board_reactions VALUES(?,?,?,?) ON CONFLICT DO NOTHING" :
        "DELETE FROM board_reactions WHERE workspace=? AND post=? AND member=? AND emoji=?",
        workspace, row.id, uid, data.emoji);
      return {};
    }
    requireThat(!row.parent, "Choose a thread.");
    if (command === "board_make_task") {
      requireThat(!row.task && !row.settled, "Choose an open message.");
      await run("UPDATE board_posts SET task=1 WHERE workspace=? AND id=?", workspace, row.id);
    } else if (command === "board_set_thread_settled") {
      requireThat(typeof data.settled === "boolean", "Check thread status.");
      await run("UPDATE board_posts SET settled=? WHERE workspace=? AND id=?", Number(data.settled), workspace, row.id);
    } else {
      requireThat(row.task, "Choose a task.");
      const lease = liveLease(row);
      const until = () => new Date(Date.now() + 300000).toISOString();
      const save = (sql, ...args) => run("UPDATE board_posts SET " + sql + " WHERE workspace=? AND id=?", ...args, workspace, row.id);
      if (command === "board_claim" || command === "board_claim_ready") {
        requireThat(!lease && !row.hold && !row.done, "Task unavailable.", 409);
        const claim = { actor, epoch: row.epoch + 1, token: randomUUID(), name: profile ?? user.name, leaseEndsAt: until() };
        row.lease = JSON.stringify(claim);
        await save("lease=?,epoch=?", row.lease, claim.epoch);
        return { task: message(row), claim };
      }
      if (command === "board_finish_task" || command === "board_reopen_task") {
        const finish = command === "board_finish_task";
        requireThat(!profile && !row.hold && !!row.done !== finish && (!lease || lease.actor === actor), "Task unavailable.", 409);
        await save("lease=NULL,done=?,result=NULL", Number(finish));
        return {};
      }
      if (command === "board_retry_task") {
        if (!row.hold || data.reason != null && data.reason !== row.hold) return { lifted: false };
        await save("hold=NULL");
        return { lifted: true };
      }
      if (command === "board_release_task") {
        requireThat(lease && (lease.actor === actor || w.owner === uid || await store.admin(workspace, uid)), "Only the claimant or an admin can release a task.", 403);
        await save("lease=NULL");
        return {};
      }
      const settlement = key && JSON.stringify([actor,key,data.lease?.epoch]);
      if (command === "board_settle" && settlement && row.settlement === settlement) {
        return { reply: row.settlement_reply ? message(await post(external(row.settlement_reply))) : null };
      }
      requireThat(lease && lease.actor === actor && lease.epoch === data.lease?.epoch && lease.token === data.lease.token, "Claim lost.", 409);
      if (command === "board_renew") {
        await save("lease=?", JSON.stringify({ ...lease, leaseEndsAt: until() }));
        return {};
      }
      requireThat(command === "board_settle" && ["complete","hold","release"].includes(data.outcome), "Check outcome.");
      const reply = data.reply ? await add(row.channel, row.id, field(data.reply, "reply", 16000), {}, false, null) : null;
      const result = data.outcome === "complete" && data.note ? field(data.note, "result", 1000) : null;
      const hold = data.outcome === "hold" ? field(data.note, "reason", 1000) : null;
      await save("lease=NULL,done=?,result=?,hold=?,settlement=?,settlement_reply=?",
        Number(data.outcome === "complete"), result, hold, settlement, reply?.id ?? null);
      return { reply: reply && message(reply) };
    }
    return {};
  });
}

function sharedChannel(path, name, unread = 0) {
  return { path, shared: true, readers: ["everyone in " + name], followers: [], unread };
}

async function view(store, w, uid, owner, data, revision) {
  const { command } = data;
  const { all } = store;
  const workspace = w.id;
  const thread = command === "board_thread" || command === "board_task";
  const feed = command === "board_feed";
  const reads = await readCursors(store, workspace, uid);
  const args = [workspace];
  let filter = thread || feed ? "" : " AND channel IN (SELECT path FROM board_channels WHERE workspace=? AND archived IS NULL)";
  if (filter) args.push(workspace);
  if (thread) {
    const target = await store.one("SELECT COALESCE(parent,id) AS root FROM board_posts WHERE workspace=? AND id=?", workspace, postId(data.id));
    requireThat(target, "Thread unavailable.", 404);
    filter = " AND (id=? OR parent=?)";
    args.push(target.root, target.root);
  } else if (feed) {
    filter = ` AND channel=? AND COALESCE(parent,id) IN
      (SELECT id FROM board_posts WHERE workspace=? AND channel=? AND parent IS NULL AND id<? ORDER BY id DESC LIMIT 51)`;
    const channel = field(data.channel, "channel", 120);
    args.push(channel, workspace, channel, data.before ? postId(data.before) : 2147483647);
  } else if (command === "board_tasks") {
    filter += " AND task=1";
  }
  const rows = await all(`SELECT * FROM board_posts WHERE workspace=?${filter} ORDER BY id`, ...args);
  const roots = new Map();
  const mentions = [];
  const unread = new Map();
  for (const row of rows) {
    const id = external(row.id);
    const mine = row.member === uid;
    const author = row.profile ? { id: principal(row.member, row.profile), kind: row.profile === "carbon" ? "carbon" : "atom",
      name: row.profile, via: row.name, handle: "@" + row.handle + "/" + row.profile } :
      { id: row.handle, kind: mine ? "owner" : "person", name: row.name, handle: "@" + row.handle };
    const seen = seenUpTo(reads, row);
    const post = { id, channel: row.channel, text: row.body, labels: JSON.parse(row.labels), createdAt: row.created,
      author, settled: !!row.settled, unread: !mine && row.id > seen, replyCount: 0, replyAuthors: [], reactions: [], links: [] };
    const mentioned = names(row.body, owner.handle);
    if (mentioned) mentions.push(post);
    if (post.unread) unread.set(row.channel, (unread.get(row.channel) ?? 0) + 1);
    if (!row.parent) {
      if (row.task) post.task = { id, channel: row.channel, title: post.text.split("\n")[0], text: post.text, labels: post.labels,
        ...taskInfo(row, uid), blocks: [], blockedBy: [], createdBy: author, createdAt: row.created };
      roots.set(id, { root: post, replies: [], involved: mine || mentioned, latest: row.id });
      continue;
    }
    post.re = external(row.parent);
    const group = roots.get(post.re);
    if (!group) continue;
    group.involved ||= mine || mentioned;
    group.latest = row.id;
    group.replies.push(post);
    const { root } = group;
    root.unread ||= post.unread;
    root.replyCount++;
    root.lastReplyAt = post.createdAt;
    root.replyAuthors = [author, ...root.replyAuthors.filter(entry => entry.id !== author.id)].slice(0, 3);
  }
  const groups = [...roots.values()].reverse();
  if (thread) {
    const group = groups[0];
    requireThat(group && (command !== "board_task" || group.root.task), "Thread unavailable.", 404);
    await reactions([group.root, ...group.replies]);
    return command === "board_task" ? { task: group.root.task, history: group.replies } : { root: group.root, replies: group.replies };
  }
  if (feed) {
    const posts = groups.slice(0, 50).reverse().map(group => group.root);
    await reactions(posts);
    return { posts, before: groups.length > 50 ? posts[0].id : undefined };
  }
  const tasks = groups.flatMap(({ root }) => root.task && (!data.channel || root.channel === data.channel) ? [root.task] : []);
  if (command === "board_tasks") return tasks;
  if (command === "board_mentions") {
    await reactions(mentions);
    return mentions.reverse();
  }
  groups.sort((a, b) => b.latest - a.latest);
  const threads = groups.filter(group => group.involved && group.root.settled === !!data.settled);
  if (command === "board_threads") {
    await reactions(threads.flatMap(({ root, replies }) => [root, ...replies.slice(-3)]));
    return threads.map(({ root, replies }) => ({ root, latest: replies.slice(-3), hidden: Math.max(0, replies.length - 3) }));
  }
  const inbox = groups.filter(group => !group.root.settled);
  if (command === "board_inbox") {
    const page = data.cursor ? inbox.filter(group => group.latest < postId(data.cursor)) : inbox;
    await reactions(page.slice(0, 50).flatMap(({ root, replies }) => [root, ...replies.slice(-1)]));
    return { rows: page.slice(0, 50).map(({ root, replies }) => ({ root, latest: replies.at(-1) })),
      cursor: page.length > 50 ? external(page[49].latest) : undefined };
  }
  const channels = await all("SELECT * FROM board_channels WHERE workspace=? ORDER BY position", workspace);
  const members = await all('SELECT u.id,u.name FROM "user" u JOIN members m ON m."user"=u.id WHERE m.workspace=? ORDER BY u.id', workspace);
  return { state: "on", organization: { scope: workspace + ":" + uid, name: w.name, admin: w.owner === uid || await store.admin(workspace, uid) }, owner, revision, people: members.map(person),
    channels: channels.map(row => ({ ...sharedChannel(row.path, w.name, unread.get(row.path)), archived: archive(row) ?? undefined })),
    counts: { inbox: inbox.filter(group => group.root.unread).length, threads: threads.filter(group => group.root.unread).length,
      mentions: mentions.filter(post => post.unread).length, tasks: tasks.filter(task => task.state !== "done").length } };

  async function reactions(posts) {
    if (!posts.length) return;
    if (posts.length > 500) {
      for (let i = 0; i < posts.length; i += 500) await reactions(posts.slice(i, i + 500));
      return;
    }
    const index = new Map(posts.map(post => [String(post.id), post]));
    const rows = await all(`SELECT post,emoji,COUNT(*) AS total,MAX(CASE WHEN member=? THEN 1 ELSE 0 END) AS mine
      FROM board_reactions WHERE workspace=? AND post IN (${posts.map(() => "?").join(",")}) GROUP BY post,emoji ORDER BY emoji`,
      uid, workspace, ...posts.map(post => postId(post.id)));
    for (const row of rows) index.get(external(row.post)).reactions.push({ emoji: row.emoji, count: Number(row.total), mine: !!row.mine });
  }
}

const archive = row => row.archived ? { at: row.archived, purgeAt: row.purge } : null;
const principal = (uid, profile) => "cloud:user:" + uid + (profile ? "+" + profile : "");

async function contents(store, workspace, path) {
  const row = await store.one(`SELECT COUNT(*) AS threads,SUM(CASE WHEN task=1 AND done=0 THEN 1 ELSE 0 END) AS tasks
    FROM board_posts WHERE workspace=? AND channel=? AND parent IS NULL`, workspace, path);
  return { threads: Number(row.threads), openTasks: Number(row.tasks), files: 0 };
}

function liveLease(row) {
  const lease = JSON.parse(row.lease ?? "null");
  return lease && Date.parse(lease.leaseEndsAt) > Date.now() ? lease : null;
}

function taskInfo(row, uid) {
  const lease = liveLease(row);
  return { state: row.done ? "done" : row.hold ? "blocked" : lease ? "claimed" : "ready",
    ...lease && { claim: { actor: lease.actor, mine: lease.actor === principal(uid), name: lease.name, leaseEndsAt: lease.leaseEndsAt } },
    ...row.hold && { heldReason: row.hold, blocked: { reason: row.hold } }, result: row.result ?? undefined };
}

function message(row) {
  const handle = row.handle + (row.profile ? "/" + row.profile : "");
  return { id: external(row.id), channel: row.channel, text: row.body, re: row.parent ? external(row.parent) : undefined,
    by: { actor: principal(row.member, row.profile), principal: principal(row.member), profile: row.profile },
    author: { handle, name: row.profile ?? row.name }, labels: JSON.parse(row.labels), createdAt: row.created,
    task: row.task ? taskInfo(row) : undefined };
}
