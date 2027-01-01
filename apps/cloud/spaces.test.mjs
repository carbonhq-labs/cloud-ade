import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { service } from "./service.mjs";
import { bucketFiles, diskFiles, memoryFiles } from "./spaceFiles.mjs";
import { workspaceFiles } from "./cloudflare/files.mjs";
import { chunkSize, storage } from "./spaces.mjs";
import { now, secret } from "./store.mjs";

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const slides = text => JSON.stringify({ name: "Deck", slides: [{ id: "a", title: text }] });

async function setup(t, files = memoryFiles()) {
  const dir = await mkdtemp(join(tmpdir(), "cloud-spaces-"));
  let app, databaseUrl, drop;
  t.after(async () => {
    try { await app?.close(); }
    finally { await drop?.(); await rm(dir, { recursive: true, force: true }); }
  });
  const host = process.env.CARBON_TEST_PG_SOCKET;
  if (host) {
    const admin = new pg.Client({ host, database: "postgres" });
    await admin.connect();
    const db = "spaces_" + randomUUID().replaceAll("-", "");
    await admin.query("CREATE DATABASE " + db);
    databaseUrl = "postgres:///" + db + "?host=" + encodeURIComponent(host);
    drop = async () => { try { await admin.query("DROP DATABASE " + db); } finally { await admin.end(); } };
  }
  app = await service({ driver: { async stop() {} }, databaseUrl, file: join(dir, "spaces.db"), authSecret: secret(), polar: {}, files,
    url: "http://127.0.0.1:4719", origins: ["tauri://localhost"] });
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const { store } = app;
  async function person(name) {
    const response = await fetch(base + "/api/auth/sign-up/email", { method: "POST", headers: { origin: "tauri://localhost", "content-type": "application/json" },
      body: JSON.stringify({ name, email: `${name.toLowerCase()}@example.test`, password: "long-test-password" }) });
    const token = response.headers.get("set-auth-token");
    const { user } = await response.json();
    const headers = { authorization: "Bearer " + token };
    const me = {
      id: user.id, workspace: null,
      async raw(command, data = {}, workspace = f.workspace) {
        const r = await fetch(base + "/spaces", { method: "POST", headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ workspace, command, ...data }) });
        return { status: r.status, body: await r.json() };
      },
      async ask(command, data, status = 200) {
        const r = await me.raw(command, data);
        assert.equal(r.status, status, JSON.stringify(r.body));
        return r.body;
      },
      async piece(id, index, bytes) {
        const r = await fetch(`${base}/spaces/files/${f.workspace}/${id}/${index}`, bytes
          ? { method: "POST", headers: { ...headers, "content-type": "application/octet-stream" }, body: bytes } : { headers });
        return { status: r.status, bytes: Buffer.from(await r.arrayBuffer()) };
      },
    };
    return me;
  }
  const f = { store, files, app, base, person };
  f.owner = await person("Olive");
  f.workspace = (await store.create("Acme", f.owner.id)).id;
  await store.run("UPDATE workspaces SET plan='plus',expires=? WHERE id=?", now() + 9999, f.workspace);
  f.join = async (name, role = "member") => {
    const member = await person(name);
    await store.run("INSERT INTO members VALUES(?,?)", f.workspace, member.id);
    await store.run("INSERT INTO member_details VALUES(?,?,?,?)", f.workspace, member.id, role, now());
    return member;
  };
  f.upload = async (who, item, bytes, name = "file.png") => {
    const id = randomUUID();
    await who.ask("attach", { item, id, name, size: bytes.length, sha256: sha(bytes) });
    for (let i = 0; i * chunkSize < bytes.length; i++) {
      assert.equal((await who.piece(id, i, bytes.subarray(i * chunkSize, (i + 1) * chunkSize))).status, 200);
    }
    return id;
  };
  return f;
}

test("members share pages, and an edit over a newer one is refused", async t => {
  const f = await setup(t);
  const mia = await f.join("Mia");
  const { item } = await f.owner.ask("create", { kind: "page", title: "Plan", body: "First line" });
  assert.equal(item.removable, true);
  const { items } = await mia.ask("list");
  assert.deepEqual(items.map(i => [i.title, i.excerpt, i.creatorName, i.removable]), [["Plan", "First line", "Olive", false]]);
  const saved = await mia.ask("update", { id: item.id, revision: 1, body: "Mia’s line" });
  assert.deepEqual([saved.item.revision, saved.item.editorName], [2, "Mia"]);
  assert.match((await f.owner.ask("update", { id: item.id, revision: 1, body: "Late" }, 409)).message, /conflict/i);
  const read = (await f.owner.ask("read", { id: item.id })).item;
  assert.equal(read.body, "Mia’s line");
  assert.deepEqual(await f.owner.ask("read", { id: item.id, known: 2 }), { unchanged: true, revision: 2 });
  assert.equal((await f.owner.ask("read", { id: item.id, version: 1 })).item.body, "First line");
  await mia.ask("restore", { id: item.id, revision: 2, version: 1 });
  assert.deepEqual((await mia.ask("history", { id: item.id })).versions.map(v => [v.revision, v.editorName]), [[3, "Mia"], [2, "Mia"], [1, "Olive"]]);
});

test("only the creator, the owner and admins remove an item", async t => {
  const f = await setup(t);
  const mia = await f.join("Mia"), ana = await f.join("Ana", "admin"), sam = await f.join("Sam");
  for (const [who, allowed] of [[mia, true], [f.owner, true], [ana, true], [sam, false]]) {
    const { item } = await mia.ask("create", { kind: "slides", title: "Deck", body: slides("One") });
    assert.equal(item.excerpt, "1 slide");
    await who.ask("trash", { id: item.id, trashed: true }, allowed ? 200 : 403);
    await who.ask("remove", { id: item.id, revision: item.revision }, allowed ? 200 : 403);
    await mia.ask("read", { id: item.id }, allowed ? 404 : 200);
  }
  const { item } = await mia.ask("create", { kind: "page", title: "Edited since", body: "" });
  await sam.ask("update", { id: item.id, revision: item.revision, title: "Changed" });
  await mia.ask("remove", { id: item.id, revision: item.revision }, 409);
  await mia.ask("trash", { id: item.id, trashed: true });
  await sam.ask("update", { id: item.id, revision: item.revision + 1, title: "In trash" }, 409);
});

test("a page moved out and back never passes for the one it replaced", async t => {
  const f = await setup(t);
  const mia = await f.join("Mia");
  const made = (await f.owner.ask("create", { kind: "page", title: "Plan", body: "Old" })).item;
  const old = (await mia.ask("update", { id: made.id, revision: made.revision, body: "Older" })).item;
  await f.owner.ask("remove", { id: made.id, revision: old.revision });
  const back = { id: made.id, kind: "page", title: "Plan", body: "New" };
  const { item } = await f.owner.ask("create", back);
  assert.ok(item.revision > old.revision);
  assert.equal((await mia.ask("read", { id: made.id, known: old.revision })).item.body, "New");
  for (const known of [made, old]) await mia.ask("update", { id: made.id, revision: known.revision, body: "Lost" }, 409);
  // The create sent again after a lost reply answers with the same item.
  assert.equal((await f.owner.ask("create", back)).item.revision, item.revision);
  await f.owner.ask("create", { ...back, body: "Other" }, 409);
  // In the trash it is not where the person moving it would look.
  await f.owner.ask("trash", { id: made.id, trashed: true });
  await f.owner.ask("create", back, 409);
});

test("outsiders, removed members and lapsed plans see nothing", async t => {
  const f = await setup(t);
  const mia = await f.join("Mia"), out = await f.person("Otto");
  const { item } = await f.owner.ask("create", { kind: "image", title: "Logo" });
  const file = await f.upload(f.owner, item.id, Buffer.from("png"));
  assert.equal((await mia.piece(file, 0)).bytes.toString(), "png");
  for (const command of ["head", "list", "read", "files", "create", "remove"]) await out.ask(command, { id: item.id, kind: "page", title: "x" }, 403);
  assert.equal((await out.piece(file, 0)).status, 403);
  await f.store.removeMember(f.workspace, mia.id);
  await mia.ask("list", {}, 403);
  assert.equal((await mia.piece(file, 0)).status, 403);
  const other = (await f.store.create("Other", out.id)).id;
  await f.store.run("UPDATE workspaces SET plan='plus',expires=? WHERE id=?", now() + 9999, other);
  assert.equal((await out.raw("read", { id: item.id }, other)).status, 404);
  await f.store.run("UPDATE workspaces SET expires=1 WHERE id=?", f.workspace);
  await f.owner.ask("list", {}, 402);
  assert.equal((await f.owner.piece(file, 0)).status, 402);
});

test("files upload in pieces, resume, and count against the plan", async t => {
  const f = await setup(t);
  const mia = await f.join("Mia");
  const { item } = await f.owner.ask("create", { kind: "video", title: "Demo", pending: true, meta: { durationMs: 1200 } });
  assert.equal((await mia.ask("list")).items.length, 0);
  await mia.ask("read", { id: item.id }, 404);
  await f.owner.ask("publish", { id: item.id }, 409);
  const bytes = Buffer.alloc(chunkSize + 5, 7);
  const id = randomUUID();
  const request = { item: item.id, id, name: "demo.mp4", size: bytes.length, sha256: sha(bytes) };
  await f.owner.ask("attach", request);
  assert.equal((await f.owner.piece(id, 1, bytes.subarray(chunkSize))).status, 409);
  assert.equal((await f.owner.piece(id, 0, bytes.subarray(0, 9))).status, 400);
  assert.equal((await f.owner.piece(id, 0, bytes.subarray(0, chunkSize))).status, 200);
  assert.equal((await f.owner.ask("attach", request)).file.received, 1);
  await f.owner.ask("publish", { id: item.id }, 409);
  assert.equal((await f.owner.piece(id, 0)).status, 404);
  assert.equal((await f.owner.piece(id, 0, bytes.subarray(0, chunkSize))).status, 200);
  assert.equal((await f.owner.piece(id, 1, bytes.subarray(chunkSize))).status, 200);
  await f.owner.ask("publish", { id: item.id });
  const list = await mia.ask("list");
  assert.deepEqual([list.used, list.limit, list.items[0].meta.durationMs, list.items[0].files[0].name], [bytes.length, storage.plus, 1200, "demo.mp4"]);
  const back = Buffer.concat([(await mia.piece(id, 0)).bytes, (await mia.piece(id, 1)).bytes]);
  assert.equal(sha(back), request.sha256);
  await f.store.run("UPDATE space_files SET size=? WHERE id=?", storage.plus - 10, id);
  const page = (await mia.ask("create", { kind: "page", title: "Full", body: "" })).item;
  const next = { item: page.id, id: randomUUID(), name: "a.png", sha256: sha("a") };
  assert.match((await mia.ask("attach", { ...next, size: 11 }, 409)).message, /storage is full/);
  await mia.ask("attach", { ...next, size: 10 });
  await mia.ask("attach", { ...next, id: randomUUID(), size: 1024 ** 3 + 1 }, 413);
});

test("cleanup deletes removed files, unfinished uploads and deleted workspaces", async t => {
  const f = await setup(t);
  const { item } = await f.owner.ask("create", { kind: "image", title: "Logo" });
  await f.upload(f.owner, item.id, Buffer.from("png"));
  const half = (await f.owner.ask("create", { kind: "image", title: "Half", pending: true })).item;
  await f.owner.ask("attach", { item: half.id, id: randomUUID(), name: "b.png", size: 3, sha256: sha("abc") });
  await f.files.put(`${randomUUID()}/${randomUUID()}/0`, Buffer.from("orphan"));
  await f.owner.ask("remove", { id: item.id, revision: 1 });
  await f.store.run("UPDATE space_files SET created=1");
  await f.store.run("UPDATE space_items SET modified='2020-01-01T00:00:00.000Z' WHERE pending=1");
  const { spaces } = await import("./spaces.mjs");
  const library = spaces(f.store, f.files);
  await library.clean();
  assert.equal(f.files.held.size, 1);
  await f.store.run("UPDATE space_garbage SET due=1");
  await library.clean();
  assert.equal(f.files.held.size, 0);
  assert.equal((await f.store.all("SELECT 1 FROM space_items")).length, 0);
  assert.equal((await f.store.all("SELECT 1 FROM space_garbage")).length, 0);
});

test("a file moved out and back in the same hour survives cleanup", async t => {
  const f = await setup(t);
  const bytes = Buffer.from("png"), id = randomUUID();
  const { item } = await f.owner.ask("create", { kind: "image", title: "Logo" });
  const send = async () => {
    await f.owner.ask("attach", { item: item.id, id, name: "logo.png", size: 3, sha256: sha(bytes) });
    assert.equal((await f.owner.piece(id, 0, bytes)).status, 200);
  };
  await send();
  await f.owner.ask("remove", { id: item.id, revision: 1 });
  await f.owner.ask("create", { id: item.id, kind: "image", title: "Logo" });
  await send();
  await f.store.run("UPDATE space_garbage SET due=1");
  const { spaces } = await import("./spaces.mjs");
  await spaces(f.store, f.files).clean();
  assert.equal((await f.owner.piece(id, 0)).bytes.toString(), "png");
});

test("a file moved back in while its old pieces are being deleted survives", async t => {
  const f = await setup(t);
  const bytes = Buffer.from("png"), id = randomUUID();
  const { item } = await f.owner.ask("create", { kind: "image", title: "Logo" });
  const attach = { item: item.id, id, name: "logo.png", size: 3, sha256: sha(bytes) };
  await f.owner.ask("attach", attach);
  await f.owner.piece(id, 0, bytes);
  await f.owner.ask("remove", { id: item.id, revision: 1 });
  await f.store.run("UPDATE space_garbage SET due=1");
  let started, finish;
  const deleting = new Promise(resolve => { started = resolve; }), held = new Promise(resolve => { finish = resolve; });
  const { spaces } = await import("./spaces.mjs");
  const cleaned = spaces(f.store, { ...f.files, async clear(folder) { started(); await held; await f.files.clear(folder); } }).clean();
  await deleting;
  const back = (async () => {
    await f.owner.ask("create", { id: item.id, kind: "image", title: "Logo" });
    await f.owner.ask("attach", attach);
    assert.equal((await f.owner.piece(id, 0, bytes)).status, 200);
  })();
  await new Promise(resolve => setTimeout(resolve, 200));
  finish();
  await Promise.all([cleaned, back]);
  assert.equal((await f.owner.piece(id, 0)).bytes.toString(), "png");
});

test("an old upload published during cleanup is kept, and cleanup takes every due file", async t => {
  const f = await setup(t);
  const { item } = await f.owner.ask("create", { kind: "image", title: "Slow", pending: true });
  const id = await f.upload(f.owner, item.id, Buffer.from("png"));
  await f.store.run("UPDATE space_items SET modified='2020-01-01T00:00:00.000Z'");
  for (let i = 0; i < 250; i++) await f.store.run("INSERT INTO space_garbage VALUES(?,?,1)", f.workspace, randomUUID());
  const { spaces } = await import("./spaces.mjs");
  const store = { ...f.store, async all(sql, ...args) {
    const rows = await f.store.all(sql, ...args);
    if (sql.includes("pending=1 AND modified")) await f.owner.ask("publish", { id: item.id });
    return rows;
  } };
  await spaces(store, f.files).clean();
  assert.equal((await f.owner.piece(id, 0)).bytes.toString(), "png");
  assert.equal((await f.store.all("SELECT 1 FROM space_garbage")).length, 0);
});

test("canvases count towards the storage", async t => {
  const f = await setup(t);
  const body = text => JSON.stringify({ version: 2, document: { pages: [], text } });
  const { item } = await f.owner.ask("create", { kind: "canvas", title: "Board", body: body("é") });
  assert.equal((await f.owner.ask("list")).used, Buffer.byteLength(body("é")));
  const logo = (await f.owner.ask("create", { kind: "image", title: "Logo" })).item;
  const file = await f.upload(f.owner, logo.id, Buffer.from("png"));
  await f.store.run("UPDATE space_files SET size=? WHERE id=?", storage.plus - Buffer.byteLength(body("é")), file);
  assert.match((await f.owner.ask("update", { id: item.id, revision: 1, body: body("more") }, 409)).message, /storage is full/);
  await f.owner.ask("create", { kind: "canvas", title: "Two", body: body("") }, 409);
  await f.owner.ask("update", { id: item.id, revision: 1, body: body("") });
});

test("search, favorites, repeated creates and invalid content", async t => {
  const f = await setup(t);
  const mia = await f.join("Mia");
  const id = randomUUID();
  const page = { id, kind: "page", title: "100% plan", body: "Ship_it soon" };
  await f.owner.ask("create", page);
  await f.owner.ask("create", page);
  await mia.ask("create", page, 409);
  const found = async query => (await mia.ask("list", { query })).items.length;
  assert.deepEqual([await found("PLAN soon"), await found("100%"), await found("1%0"), await found("ship_it"), await found("shipXit")], [1, 1, 0, 1, 0]);
  await mia.ask("favorite", { id, favorite: true });
  assert.equal((await mia.ask("list")).items[0].favorite, true);
  assert.equal((await f.owner.ask("list")).items[0].favorite, false);
  await mia.ask("create", { kind: "page", title: "Big", body: "x".repeat(256 * 1024 + 1) }, 413);
  await mia.ask("create", { kind: "slides", title: "Bad", body: "{}" }, 400);
  await mia.ask("create", { kind: "canvas", title: "Bad", body: '{"version":1}' }, 400);
  await mia.ask("create", { kind: "canvas", title: "Good", body: '{"version":2,"document":{"pages":[]}}' });
  await mia.ask("create", { kind: "folder", title: "No" }, 400);
  await mia.ask("explode", { id }, 400);
});

test("the disk and the bucket keep pieces alike", async t => {
  const dir = await mkdtemp(join(tmpdir(), "cloud-files-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bucket = new Map();
  const FILES = {
    async put(key, value) { bucket.set(key, Buffer.from(value)); },
    async get(key) { return bucket.has(key) ? { body: bucket.get(key) } : null; },
    async delete(keys) { for (const key of [keys].flat()) bucket.delete(key); },
    async list({ prefix = "", delimiter }) {
      const keys = [...bucket.keys()].filter(key => key.startsWith(prefix));
      return { objects: keys.map(key => ({ key })), delimitedPrefixes: delimiter ? [...new Set(keys.map(k => k.split("/")[0] + "/"))] : [], truncated: false };
    },
  };
  const env = { ROLE: "boat-api", FILES };
  const send = (url, init) => workspaceFiles(new Request(url, init), env);
  for (const files of [diskFiles(dir), bucketFiles(undefined, send)]) {
    const a = randomUUID(), b = randomUUID();
    for (const workspace of [a, b]) await files.put(`${workspace}/${randomUUID()}/0`, Buffer.from("x"));
    const key = `${a}/${randomUUID()}/12`;
    await files.put(key, Buffer.from([0, 255]));
    assert.deepEqual([...await files.get(key)], [0, 255]);
    await files.clear(key.slice(0, -3));
    assert.equal(await files.get(key), null);
    assert.deepEqual((await files.workspaces()).sort(), [a, b].sort());
    await files.clear(a);
    assert.deepEqual(await files.workspaces(), [b]);
  }
  for (const [url, role] of [["http://carbon-files.invalid/../secrets", "boat-api"], ["http://carbon-files.invalid/", "boat-worker"], ["http://elsewhere.test/", "boat-api"]]) {
    assert.equal((await workspaceFiles(new Request(url), { ...env, ROLE: role })).status, 403);
  }
});
