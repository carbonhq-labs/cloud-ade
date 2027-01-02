import { randomUUID } from "node:crypto";
import { readable } from "./canvasShape.mjs";
import { pick } from "./documentMerge.mjs";
import { forget } from "./inbox.mjs";
import { textOf } from "./itemText.mjs";
import { field, now, Refusal, requireThat } from "./plans.mjs";

/** What a workspace shares in Spaces: pages, slides, images, videos and canvases, with the files they hold. */
export const spacesSchema = `
  CREATE TABLE IF NOT EXISTS space_state(
    workspace TEXT PRIMARY KEY REFERENCES workspaces ON DELETE CASCADE, revision INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS space_items(
    workspace TEXT NOT NULL REFERENCES space_state ON DELETE CASCADE, id TEXT NOT NULL,
    creator TEXT NOT NULL, editor TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
    excerpt TEXT NOT NULL, meta TEXT NOT NULL, revision INTEGER NOT NULL, created TEXT NOT NULL, modified TEXT NOT NULL,
    trashed INTEGER NOT NULL DEFAULT 0, pending INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(workspace,id)
  );
  CREATE TABLE IF NOT EXISTS space_versions(
    workspace TEXT NOT NULL, item TEXT NOT NULL, revision INTEGER NOT NULL, editor TEXT NOT NULL,
    title TEXT NOT NULL, body TEXT NOT NULL, excerpt TEXT NOT NULL, created TEXT NOT NULL,
    PRIMARY KEY(workspace,item,revision), FOREIGN KEY(workspace,item) REFERENCES space_items ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS space_favorites(
    workspace TEXT NOT NULL, item TEXT NOT NULL, member TEXT NOT NULL, PRIMARY KEY(workspace,item,member),
    FOREIGN KEY(workspace,item) REFERENCES space_items ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS space_files(
    workspace TEXT NOT NULL, id TEXT NOT NULL, item TEXT NOT NULL, name TEXT NOT NULL, size BIGINT NOT NULL,
    sha256 TEXT NOT NULL, received INTEGER NOT NULL DEFAULT 0, ready INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL,
    PRIMARY KEY(workspace,id), FOREIGN KEY(workspace,item) REFERENCES space_items ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS space_garbage(
    workspace TEXT NOT NULL, file TEXT NOT NULL, due INTEGER NOT NULL, PRIMARY KEY(workspace,file)
  );`;

export const spaceTables = ["space_state", "space_items", "space_versions", "space_favorites", "space_files", "space_garbage"];

const GB = 1024 ** 3;
export const chunkSize = 8 * 1024 * 1024;
export const maxFile = GB;
// Counted the way the app and the plans write it.
export const storage = { plus: 10e9, pro: 50e9, max: 200e9 };
/** A request carries a whole canvas, and JSON may escape its text. */
export const spacesLimit = 20 * 1024 * 1024;

const limits = { page: 256 * 1024, slides: 256 * 1024, image: 0, video: 0, canvas: 8 * 1024 * 1024 };
/** What a room may save past that: it notes when each thing was written, and two sides' pictures can meet. */
const liveCanvas = limits.canvas + 1024 * 1024;
const versioned = new Set(["page", "slides"]);
const queries = new Set(["head", "list", "read", "history", "files"]);
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const day = 24 * 60 * 60;
const gone = "This item is no longer in the workspace.";

export const chunks = size => Math.ceil(Number(size) / chunkSize);
export const chunkKey = (workspace, file, index) => `${workspace}/${file}/${index}`;

function identifier(value, name = "item") {
  requireThat(typeof value === "string" && uuid.test(value), `Check ${name}.`);
  return value;
}

function content(kind, value, most = limits[kind]) {
  requireThat(typeof value === "string" && !value.includes("\0"), "Check the document.");
  requireThat(Buffer.byteLength(value) <= most, "This document is too large to share.", 413);
  if (kind !== "slides" && kind !== "canvas") return value;
  let document;
  try { document = JSON.parse(value); } catch { throw new Refusal(400, "Invalid document."); }
  requireThat(document && typeof document === "object" && !Array.isArray(document) &&
    (kind === "slides" ? Array.isArray(document.slides) && readable(document, 96) : document.version === 2 && document.document), "Invalid document.");
  return value;
}

export const titled = value => String(value ?? "").replaceAll("\0", "").trim().slice(0, 240).trim() || "Untitled";

function summarize(kind, body) {
  if (kind === "page") return [...body.slice(0, 2000).split(/\s+/).filter(Boolean).join(" ")].slice(0, 180).join("");
  if (kind !== "slides") return "";
  const count = JSON.parse(body).slides.length;
  return `${count} slide${count === 1 ? "" : "s"}`;
}

/** Numbers and short labels about a file, such as a video's length. */
function details(value = {}) {
  requireThat(value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length <= 12 &&
    Object.values(value).every(v => Number.isFinite(v) || (typeof v === "string" && v.length <= 300)), "Check the file details.");
  return JSON.stringify(value);
}

function filename(value) {
  requireThat(typeof value === "string" && value.isWellFormed() && value.length > 0 && Buffer.byteLength(value) <= 200 &&
    value !== "." && value !== ".." && !/[/\\\p{Cc}]/u.test(value), "Choose a file name without slashes, up to 200 bytes.");
  return value;
}

export function spaces(store, blobs, verify = store.paid) {
  const { one, all, run, atomic, lock } = store;
  let swept = 0;
  /** The rooms of items being edited together, once `liveRooms` has them. */
  let live = null;

  const names = `(SELECT name FROM "user" u WHERE u.id=i.creator) AS "creatorName",
    (SELECT name FROM "user" u WHERE u.id=i.editor) AS "editorName"`;
  const listed = `i.id,i.creator,i.editor,i.kind,i.title,i.excerpt,i.meta,i.revision,i.created,i.modified,i.trashed,i.pending,
    (SELECT COUNT(*) FROM space_favorites f WHERE f.workspace=i.workspace AND f.item=i.id AND f.member=?) AS favorite, ${names}`;
  const shape = (row, context) => ({ ...row, meta: JSON.parse(row.meta), trashed: !!row.trashed, pending: !!row.pending,
    favorite: Number(row.favorite) > 0, removable: context.manager || row.creator === context.uid });
  const file = row => ({ id: row.id, item: row.item, name: row.name, size: Number(row.size), sha256: row.sha256, ready: !!row.ready, received: row.received });

  async function enter(workspace, uid, writing) {
    const w = await store.access(workspace, uid, false, writing);
    await verify(w);
    return { w, workspace, uid, manager: w.owner === uid || await store.admin(workspace, uid) };
  }
  /** An item still being moved in belongs to the person moving it until it is complete. */
  async function item(c, id) {
    const row = await one(`SELECT ${listed},i.body FROM space_items i WHERE i.workspace=? AND i.id=? AND (i.pending=0 OR i.creator=?)`,
      c.uid, c.workspace, identifier(id), c.uid);
    requireThat(row, gone, 404);
    return row;
  }
  async function usage(workspace) {
    const { used } = await one(`SELECT (SELECT COALESCE(SUM(size),0) FROM space_files WHERE workspace=?) +
      (SELECT COALESCE(SUM(octet_length(body)),0) FROM space_items WHERE workspace=? AND kind='canvas') AS used`, workspace, workspace);
    return Number(used);
  }
  const capacity = w => storage[w.plan] ?? storage.plus;
  /** Files count, and so do canvases, which carry their images inside. */
  const room = async (c, added) => requireThat(added <= 0 || await usage(c.workspace) + added <= capacity(c.w),
    "The workspace’s storage is full. Remove files or choose a larger plan.", 409);
  const removable = (c, row) => requireThat(c.manager || row.creator === c.uid, "Only the creator, the owner or an admin can remove this.", 403);
  const current = (row, revision) => requireThat(row.revision === revision, "Revision conflict. This item changed in the workspace.", 409);

  async function discard(workspace, where, ...args) {
    const rows = await all(`SELECT id FROM space_files WHERE workspace=? AND ${where}`, workspace, ...args);
    // Waiting an hour catches a piece that was still on its way in when its file was removed.
    for (const row of rows) await run("INSERT INTO space_garbage VALUES(?,?,?) ON CONFLICT(workspace,file) DO UPDATE SET due=excluded.due",
      workspace, row.id, now() + 3600);
    await run(`DELETE FROM space_files WHERE workspace=? AND ${where}`, workspace, ...args);
  }

  /** Keeps the newest hundred. A revision counts saves, of which one version holds many. */
  async function snapshot(c, id) {
    await run(`INSERT INTO space_versions SELECT workspace,id,revision,editor,title,body,excerpt,modified FROM space_items
      WHERE workspace=? AND id=?`, c.workspace, id);
    await run(`DELETE FROM space_versions WHERE workspace=? AND item=? AND revision<(SELECT MIN(revision) FROM
      (SELECT revision FROM space_versions WHERE workspace=? AND item=? ORDER BY revision DESC LIMIT 100) newest)`, c.workspace, id, c.workspace, id);
  }

  /** `sitting` is the version a room wrote earlier in the same sitting, which this one takes the place of. */
  async function change(c, row, next, sitting) {
    const title = next.title === undefined ? row.title : field(next.title, "title", 240);
    const body = next.body === undefined ? row.body : content(row.kind, next.body, c.most);
    if (title === row.title && body === row.body) return;
    if (row.kind === "canvas") await room(c, Buffer.byteLength(body) - Buffer.byteLength(row.body));
    await run("UPDATE space_items SET title=?,body=?,excerpt=?,editor=?,modified=?,revision=revision+1 WHERE workspace=? AND id=?",
      title, body, summarize(row.kind, body), c.uid, new Date().toISOString(), c.workspace, row.id);
    if (!versioned.has(row.kind)) return;
    if (sitting !== undefined) await run("DELETE FROM space_versions WHERE workspace=? AND item=? AND revision=?", c.workspace, row.id, sitting);
    await snapshot(c, row.id);
  }

  /** An agent's edit of a page or deck that moved on meanwhile, joined with it. Null where both changed the same thing. */
  async function joined(c, row, data) {
    if (!versioned.has(row.kind) || typeof data.body !== "string" || !Number.isSafeInteger(data.revision)) return null;
    const base = live?.past(c.workspace, row.id, data.revision) ??
      await one("SELECT title,body FROM space_versions WHERE workspace=? AND item=? AND revision=?", c.workspace, row.id, data.revision);
    const title = base && pick(base.title, data.title ?? base.title, row.title);
    const body = title && textOf(row.kind).merge(base.body, content(row.kind, data.body), row.body);
    return body === null || !title ? null : { title: title.value, body };
  }

  /** What was written offline, where what was written last stays. The other is in the history first. */
  async function catchUp(c, row, data) {
    requireThat(versioned.has(row.kind), "Only pages and slides can catch up.");
    const joins = textOf(row.kind);
    const { base, written, titleAt } = data;
    requireThat(base && typeof base.title === "string" && typeof base.body === "string" &&
      Number.isSafeInteger(data.revision) && Number.isFinite(data.now) && Array.isArray(written) && written.length <= 20000 &&
      written.every(entry => Array.isArray(entry) && typeof entry[0] === "string" && Number.isFinite(entry[1])), "Check the saved draft.");
    // Cut like a room cuts it, or a long title would hold the whole page back.
    const title = titled(data.title);
    const body = content(row.kind, data.body);
    content(row.kind, base.body);
    const ahead = Date.now() - data.now;
    const at = time => Math.min(Date.now(), time + ahead);
    const theirBody = row.body;
    const whole = joins.merge(base.body, body, theirBody);
    const mine = new Map(written.map(([text, time]) => [text, at(time)]));
    const theirs = new Map();
    let before = base.body;
    for (const version of await all(`SELECT body,created FROM space_versions WHERE workspace=? AND item=? AND revision>? ORDER BY revision`,
      c.workspace, row.id, data.revision)) {
      joins.noteWritten(theirs, before, version.body, Date.parse(version.created));
      before = version.body;
    }
    for (const [text, time] of live?.written(c.workspace, row.id) ?? []) if (theirs.has(text)) theirs.set(text, time);
    const name = pick(base.title, title, row.title)?.value ?? (at(titleAt ?? 0) >= Date.parse(row.modified) ? title : row.title);
    if (whole === null) {
      await change(c, row, { title, body });
      // Two versions in one write, and the workspace's count stays ahead of each item's.
      await run("UPDATE space_state SET revision=revision+1 WHERE workspace=?", c.workspace);
      row = await item(c, row.id);
    }
    await change(c, row, { title: name, body: whole ?? joins.mergeLatest(base.body, body, theirBody, { mine, theirs }) });
  }

  /**
   * Saves what a room holds, joined with anything written past it, and answers with what the item is now.
   * An agent's edit or a restored version is newer than the text it was written over, so it stays. `join` is the
   * room's way to join two changes of one text.
   */
  const settle = (workspace, id, { known, title, body, editor, join, sitting }) => atomic(async () => {
    const w = await one("SELECT * FROM workspaces WHERE id=?" + lock, workspace);
    requireThat(w, gone, 404);
    const row = await one("SELECT * FROM space_items WHERE workspace=? AND id=? AND trashed=0", workspace, id);
    requireThat(row, gone, 404);
    const moved = row.revision !== known.revision;
    const next = moved ? {
      title: pick(known.title, title, row.title)?.value ?? row.title,
      body: row.body === known.body ? body : join(known.body, body, row.body),
    } : { title, body };
    if (next.title !== row.title || next.body !== row.body) {
      await change({ w, workspace, uid: editor ?? row.editor, most: row.kind === "canvas" ? liveCanvas : undefined }, row, next, moved ? undefined : sitting);
      await run("UPDATE space_state SET revision=revision+1 WHERE workspace=?", workspace);
    }
    const head = await one("SELECT revision FROM space_state WHERE workspace=?", workspace);
    const saved = await one("SELECT revision,title,body FROM space_items WHERE workspace=? AND id=?", workspace, id);
    return { ...saved, head: head.revision, wrote: saved.revision !== row.revision, moved };
  });

  /** The item somebody opens live. Refuses whoever may not be there. */
  async function open(workspace, user, id) {
    const row = await item(await enter(workspace, user.id, false), id);
    requireThat(versioned.has(row.kind) || row.kind === "canvas", "This can’t be edited live.");
    requireThat(!row.trashed, "Restore this item before editing it.", 409);
    if (row.kind === "canvas") content(row.kind, row.body, liveCanvas);
    return { kind: row.kind, revision: row.revision, title: row.title, body: row.body };
  }

  async function query(c, command, data) {
    if (command === "head") {
      const row = await one("SELECT revision FROM space_state WHERE workspace=?", c.workspace);
      return { revision: row?.revision ?? 0 };
    }
    if (command === "list") {
      const text = data.query ?? "";
      requireThat(typeof text === "string" && text.length <= 2048, "Search is too long.");
      const words = text.toLowerCase().split(/\s+/).filter(Boolean);
      requireThat(words.length <= 32, "Search is too long.");
      const match = words.map(() => ` AND (lower(i.title) LIKE ? ESCAPE '\\' OR (i.kind IN ('page','slides') AND lower(i.body) LIKE ? ESCAPE '\\'))`).join("");
      const rows = await all(`SELECT ${listed} FROM space_items i WHERE i.workspace=? AND i.pending=0${match} ORDER BY i.modified DESC,i.id`,
        c.uid, c.workspace, ...words.flatMap(word => { const like = `%${word.replace(/[\\%_]/g, "\\$&")}%`; return [like, like]; }));
      const files = await all(`SELECT f.* FROM space_files f JOIN space_items i ON i.workspace=f.workspace AND i.id=f.item
        WHERE f.workspace=? AND f.ready=1 AND i.pending=0 ORDER BY f.created,f.id`, c.workspace);
      const owned = Map.groupBy(files, f => f.item);
      const head = await one("SELECT revision FROM space_state WHERE workspace=?", c.workspace);
      return { revision: head?.revision ?? 0, used: await usage(c.workspace), limit: capacity(c.w),
        items: rows.map(row => ({ ...shape(row, c), files: (owned.get(row.id) ?? []).map(file) })) };
    }
    const row = await item(c, data.id);
    if (command === "files") {
      return { files: (await all("SELECT * FROM space_files WHERE workspace=? AND item=? AND ready=1 ORDER BY name,id", c.workspace, row.id)).map(file) };
    }
    if (command === "history") {
      const versions = await all(`SELECT i.revision,i.title,i.excerpt,i.created AS modified,i.editor,
        (SELECT name FROM "user" u WHERE u.id=i.editor) AS "editorName"
        FROM space_versions i WHERE i.workspace=? AND i.item=? ORDER BY i.revision DESC`, c.workspace, row.id);
      return { versions };
    }
    if (data.known !== undefined && data.known === row.revision) return { unchanged: true, revision: row.revision };
    if (data.version === undefined) return { item: shape(row, c) };
    requireThat(Number.isSafeInteger(data.version), "Choose a saved version.");
    const version = await one("SELECT title,body,excerpt,revision,created AS modified FROM space_versions WHERE workspace=? AND item=? AND revision=?",
      c.workspace, row.id, data.version);
    requireThat(version, "This version is no longer kept.", 404);
    return { item: shape({ ...row, ...version }, c) };
  }

  async function write(c, command, data) {
    if (command === "create") {
      const id = data.id === undefined ? randomUUID() : identifier(data.id);
      const kind = data.kind;
      requireThat(Object.hasOwn(limits, kind), "Choose something Spaces can hold.");
      const title = field(data.title, "title", 240);
      const body = content(kind, data.body ?? "");
      const meta = details(data.meta);
      const pending = Number(data.pending === true);
      const prior = await one("SELECT * FROM space_items WHERE workspace=? AND id=?", c.workspace, id);
      if (prior) {
        // The same create sent again after a lost reply.
        requireThat(prior.creator === c.uid && !prior.trashed && prior.kind === kind && prior.title === title && prior.body === body,
          "This item is already in the workspace.", 409);
        return id;
      }
      const { count } = await one("SELECT COUNT(*) AS count FROM space_items WHERE workspace=?", c.workspace);
      requireThat(Number(count) < 5000, "This workspace has 5,000 items. Remove some before adding more.", 409);
      if (kind === "canvas") await room(c, Buffer.byteLength(body));
      const at = new Date().toISOString();
      const created = typeof data.created === "string" && Date.parse(data.created) <= Date.now() ? new Date(data.created).toISOString() : at;
      // Past every revision this id has had, so a copy read before it was moved out never passes for this one.
      const { revision } = await one("SELECT revision FROM space_state WHERE workspace=?", c.workspace);
      await run(`INSERT INTO space_items(workspace,id,creator,editor,kind,title,body,excerpt,meta,revision,created,modified,pending)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, c.workspace, id, c.uid, c.uid, kind, title, body, summarize(kind, body), meta, revision + 1, created, at, pending);
      if (versioned.has(kind)) await snapshot(c, id);
      return id;
    }
    const row = await item(c, data.id);
    if (command === "publish") {
      requireThat(!await one("SELECT 1 FROM space_files WHERE workspace=? AND item=? AND ready=0", c.workspace, row.id), "Finish uploading first.", 409);
      requireThat(!["image", "video"].includes(row.kind) || await one("SELECT 1 FROM space_files WHERE workspace=? AND item=?", c.workspace, row.id),
        "Add the file first.", 409);
      await run("UPDATE space_items SET pending=0 WHERE workspace=? AND id=?", c.workspace, row.id);
    } else if (command === "favorite") {
      requireThat(typeof data.favorite === "boolean", "Choose favorite.");
      await run("DELETE FROM space_favorites WHERE workspace=? AND item=? AND member=?", c.workspace, row.id, c.uid);
      if (data.favorite) await run("INSERT INTO space_favorites VALUES(?,?,?)", c.workspace, row.id, c.uid);
    } else if (command === "update") {
      requireThat(!row.trashed, "Restore this item before editing it.", 409);
      const next = row.revision === data.revision ? data : await joined(c, row, data);
      if (!next) current(row, data.revision);
      await change(c, row, next);
    } else if (command === "catchUp") {
      requireThat(!row.trashed, "Restore this item before editing it.", 409);
      await catchUp(c, row, data);
    } else if (command === "restore") {
      requireThat(!row.trashed, "Restore this item before editing it.", 409);
      current(row, data.revision);
      const version = await one("SELECT title,body FROM space_versions WHERE workspace=? AND item=? AND revision=?", c.workspace, row.id, data.version);
      requireThat(version, "This version is no longer kept.", 404);
      await change(c, row, version);
    } else if (command === "trash") {
      removable(c, row);
      requireThat(typeof data.trashed === "boolean", "Choose trash.");
      await run("UPDATE space_items SET trashed=? WHERE workspace=? AND id=?", Number(data.trashed), c.workspace, row.id);
    } else {
      requireThat(command === "remove", "Unknown Spaces action.");
      removable(c, row);
      current(row, data.revision);
      await discard(c.workspace, "item=?", row.id);
      await run("DELETE FROM space_items WHERE workspace=? AND id=?", c.workspace, row.id);
      await forget(store, { workspace: c.workspace, target: row.id });
      return null;
    }
    return row.id;
  }

  async function attach(c, data) {
    const row = await item(c, data.item);
    requireThat(!row.trashed, "Restore this item before adding a file.", 409);
    requireThat(row.kind !== "canvas", "Canvases keep their images inside.");
    const id = identifier(data.id, "file");
    const name = filename(data.name);
    const { size, sha256 } = data;
    requireThat(Number.isSafeInteger(size) && size > 0 && size <= maxFile, "Choose a file up to 1 GB.", 413);
    requireThat(typeof sha256 === "string" && /^[a-f0-9]{64}$/.test(sha256), "Check the file.");
    const prior = await one("SELECT * FROM space_files WHERE workspace=? AND id=?", c.workspace, id);
    if (prior) {
      requireThat(prior.item === row.id && prior.name === name && Number(prior.size) === size && prior.sha256 === sha256, "This upload changed. Start it again.", 409);
      return { file: file(prior), chunk: chunkSize };
    }
    requireThat(!["image", "video"].includes(row.kind) || !await one("SELECT 1 FROM space_files WHERE workspace=? AND item=?", c.workspace, row.id),
      "This item already has its file.", 409);
    await room(c, size);
    // An item moved out and back within the hour keeps its file ids, so its old pieces are no longer due.
    await run("DELETE FROM space_garbage WHERE workspace=? AND file=?", c.workspace, id);
    await run("INSERT INTO space_files(workspace,id,item,name,size,sha256,created) VALUES(?,?,?,?,?,?,?)",
      c.workspace, id, row.id, name, size, sha256, now());
    return { file: file({ id, item: row.id, name, size, sha256, ready: 0, received: 0 }), chunk: chunkSize };
  }

  async function dispatch(user, data) {
    const workspace = field(data.workspace, "workspace");
    const command = field(data.command, "action");
    requireThat(data.expectedMember === undefined || data.expectedMember === user.id, "Account changed.", 403);
    sweep();
    const by = data.agent === undefined ? null : { user: user.id, name: user.name, agent: field(data.agent, "agent", 40) };
    // What is typed this moment is part of what an agent reads, and of what it writes over.
    if (live && typeof data.id === "string" && command !== "create") await live.flush(workspace, data.id);
    const editor = command === "catchUp" && typeof data.seat === "string" && uuid.test(data.seat) && Number.isSafeInteger(data.count) && Number.isSafeInteger(data.held) ? data.seat : null;
    if (editor) {
      // Words the room took but never confirmed would be added again beside themselves. The draft starts past them.
      const held = live?.reached(workspace, data.id, editor) ?? 0;
      if (held > data.held) return { held };
    }
    if (queries.has(command)) return query(await enter(workspace, user.id, false), command, data);
    const answer = await atomic(async () => {
      const c = await enter(workspace, user.id, true);
      await run("INSERT INTO space_state VALUES(?,0) ON CONFLICT(workspace) DO NOTHING", workspace);
      if (command === "attach") return attach(c, data);
      const id = await write(c, command, data);
      await run("UPDATE space_state SET revision=revision+1 WHERE workspace=?", workspace);
      const { revision } = await one("SELECT revision FROM space_state WHERE workspace=?", workspace);
      return { revision, item: id && shape(await item(c, id), c) };
    });
    if (editor) live?.reach(workspace, data.id, editor, data.count);
    if (answer.revision !== undefined) live?.changed(workspace, answer.revision, data.id, by);
    return answer;
  }

  async function held(c, id) {
    const row = await one(`SELECT f.* FROM space_files f JOIN space_items i ON i.workspace=f.workspace AND i.id=f.item
      WHERE f.workspace=? AND f.id=? AND (i.pending=0 OR i.creator=?)`, c.workspace, identifier(id, "file"), c.uid);
    requireThat(row, "This file is no longer in the workspace.", 404);
    return row;
  }
  const length = (row, index) => Math.min(chunkSize, Number(row.size) - index * chunkSize);

  /** Takes one piece of a file. Pieces arrive in order, and sending one again is harmless. */
  async function upload(user, workspace, id, index, bytes) {
    const c = await enter(workspace, user.id, false);
    const row = await held(c, id);
    requireThat(index >= 0 && index < chunks(row.size) && bytes.length === length(row, index), "Check the file piece.");
    requireThat(row.ready || index <= row.received, "Send the earlier pieces first.", 409);
    if (row.ready || index < row.received) return { received: row.received, ready: !!row.ready };
    await blobs.put(chunkKey(workspace, row.id, index), bytes);
    return atomic(async () => {
      await enter(workspace, user.id, true);
      const ready = index + 1 === chunks(row.size);
      const saved = await run("UPDATE space_files SET received=?,ready=? WHERE workspace=? AND id=? AND received=?", index + 1, Number(ready), workspace, row.id, index);
      requireThat(saved.changes === 1, "This upload changed. Start it again.", 409);
      if (ready) await run("UPDATE space_state SET revision=revision+1 WHERE workspace=?", workspace);
      return { received: index + 1, ready };
    });
  }

  async function download(user, workspace, id, index) {
    const c = await enter(workspace, user.id, false);
    const row = await held(c, id);
    requireThat(row.ready && index >= 0 && index < chunks(row.size), "This file is not ready.", 404);
    const bytes = await blobs.get(chunkKey(workspace, row.id, index));
    requireThat(bytes?.length === length(row, index), "Couldn’t read this file.", 503);
    return bytes;
  }

  /** Clears uploads nobody finished, files whose item is gone, and everything of a deleted workspace. */
  async function clean() {
    const at = now();
    // Under the lock every write takes, so nothing finishing at this moment is taken for abandoned.
    const settled = (workspace, action) => atomic(async () => {
      if (await one("SELECT 1 FROM workspaces WHERE id=?" + lock, workspace)) await action();
    });
    const stale = await all("SELECT DISTINCT workspace FROM space_files WHERE ready=0 AND created<?", at - day);
    for (const { workspace } of stale) await settled(workspace, () => discard(workspace, "ready=0 AND created<?", at - day));
    const old = new Date((at - day) * 1000).toISOString();
    for (const { workspace, id } of await all("SELECT workspace,id FROM space_items WHERE pending=1 AND modified<?", old)) {
      await settled(workspace, async () => {
        if (!await one("SELECT 1 FROM space_items WHERE workspace=? AND id=? AND pending=1 AND modified<?", workspace, id, old)) return;
        await discard(workspace, "item=?", id);
        await run("DELETE FROM space_items WHERE workspace=? AND id=?", workspace, id);
      });
    }
    while (true) {
      const due = await all("SELECT workspace,file FROM space_garbage WHERE due<=? LIMIT 100", at);
      if (!due.length) break;
      for (const { workspace, file } of due) await atomic(async () => {
        // Deleted first: holding the row makes the same file, moved back in now, wait until its old pieces are gone.
        const { changes } = await run("DELETE FROM space_garbage WHERE workspace=? AND file=? AND due<=?", workspace, file, at);
        if (changes) await blobs.clear(`${workspace}/${file}`);
      });
    }
    for (const workspace of await blobs.workspaces()) {
      if (!await one("SELECT 1 FROM workspaces WHERE id=?", workspace)) await blobs.clear(workspace);
    }
  }
  function sweep() {
    if (now() - swept < 3600) return;
    swept = now();
    clean().catch(() => console.warn("Workspace file cleanup failed."));
  }

  return { dispatch, upload, download, clean, open, settle, admit: (workspace, user) => enter(workspace, user.id, false),
    attachRooms(rooms) { live = rooms; } };
}

const filePath = /^\/spaces\/files\/([a-f0-9-]{36})\/([a-f0-9-]{36})\/(0|[1-9]\d{0,2})$/;
export const spaceFile = path => {
  const match = filePath.exec(path);
  return match && uuid.test(match[1]) && uuid.test(match[2]) ? { workspace: match[1], file: match[2], index: Number(match[3]) } : null;
};

/** Answers a file's piece, sent or asked for. The caller has already found who is asking. */
export async function handleSpaceFile(library, user, req, res, target, read) {
  if (req.method === "GET") {
    const bytes = await library.download(user, target.workspace, target.file, target.index);
    res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": bytes.length });
    return res.end(bytes);
  }
  requireThat(req.method === "POST" && req.headers["content-type"] === "application/octet-stream", "Send the file piece.", 415);
  const result = await library.upload(user, target.workspace, target.file, target.index, await read(req, chunkSize + 1));
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify(result));
}
