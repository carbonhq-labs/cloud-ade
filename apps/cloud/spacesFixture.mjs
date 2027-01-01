import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { service } from "./service.mjs";
import { memoryFiles } from "./spaceFiles.mjs";
import { chunkSize } from "./spaces.mjs";
import { now, secret } from "./store.mjs";

export const sha = bytes => createHash("sha256").update(bytes).digest("hex");

/** A service with one paid workspace, and people to put in it. */
export async function setup(t, files = memoryFiles(), liveTiming = undefined) {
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
  app = await service({ driver: { async stop() {} }, databaseUrl, file: join(dir, "spaces.db"), authSecret: secret(), polar: {}, files, liveTiming,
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
      id: user.id, headers, workspace: null,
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
