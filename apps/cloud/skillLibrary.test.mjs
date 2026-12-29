import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { serverSkills, syncPair } from "../desktop/src/lib/skillSync.ts";
import { rpc } from "./carbon.mjs";
import { database } from "./database.mjs";
import { skillLibrary } from "./skillLibrary.mjs";
import { threadSchema } from "./threadTransfer.mjs";

async function server(t) {
  const home = await mkdtemp(join(tmpdir(), "carbon-skills-"));
  const state = join(home, ".carbon");
  const bin = fileURLToPath(new URL("../desktop/src-tauri/target/debug/carbon-serve", import.meta.url));
  const child = spawn(bin, ["--port","0"], { cwd: home, env: {
    HOME: home, CARBON_HOME: state, CARBON_NO_ANALYTICS: "1", PATH: "/usr/bin:/bin",
  } });
  t.after(async () => {
    if (child.exitCode === null && child.kill()) await once(child, "exit");
    await rm(home, { recursive: true, force: true });
  });
  for (let i = 0; i < 150; i++) {
    const marker = await readFile(join(state,"serve-port"),"utf8").catch(() => "");
    if (marker) {
      const conn = { port: Number(marker.split("\n")[0]), token: (await readFile(join(state,"serve-token"), "utf8")).trim() };
      const call = request => rpc(conn, "skill_sync", { request });
      return { home, call, peer: serverSkills(call) };
    }
    await wait(50);
  }
  assert.fail("carbon-serve did not start");
}

async function skill(home, text, name = "example", root = ".agents/skills") {
  const folder = join(home, root, name);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "SKILL.md"), text);
  return folder;
}

const key = "personal/.agents/skills/example";
test("two servers mirror edits, links, scripts, conflicts and deletions without touching project or managed skills", async t => {
  const a = await server(t), b = await server(t);
  const from = await skill(a.home, "primary");
  const to = await skill(b.home, "old");
  await skill(a.home, "project", "local", "project/.agents/skills");
  await skill(a.home, "managed", "carbon");
  await skill(a.home, "system", "bundled", ".codex/skills/.system");
  await mkdir(join(a.home, ".claude/skills"), { recursive: true });
  await symlink(from, join(a.home, ".claude/skills/example"));
  await writeFile(join(from,"run"), "#!/bin/sh\nexit 0");
  await chmod(join(from,"run"), 0o755);
  await writeFile(join(from,".env"), "private");
  await symlink("/etc/hosts", join(from, "external"));
  let base = {};
  const sync = () => syncPair(a.peer, b.peer, base, versions => base = versions, () => true);
  assert.deepEqual((await sync()).errors, []);
  assert.equal(Object.keys(base).length, 2);
  assert.equal(await readFile(join(to,"SKILL.md"),"utf8"), "primary");
  assert((await stat(join(to, "run"))).mode & 0o100);
  await assert.rejects(stat(join(to, ".env")));
  await assert.rejects(stat(join(to, "external")));
  await writeFile(join(b.home, ".claude/skills/example/SKILL.md"), "remote");
  await sync();
  assert.equal(await readFile(join(from,"SKILL.md"),"utf8"), "remote");
  assert.equal(await readFile(join(from,".env"),"utf8"), "private");
  assert((await stat(join(from,"external"))).isFile());
  await skill(a.home, "wins");
  await skill(b.home, "loses");
  await sync();
  assert.equal(await readFile(join(to,"SKILL.md"),"utf8"), "wins");
  const stale = await a.call({ op: "read", key, version: base[key] });
  await skill(b.home, "concurrent");
  await assert.rejects(b.call({ op: "apply", key, previous: base[key], value: stale }));
  assert.equal(await readFile(join(to,"SKILL.md"),"utf8"), "concurrent");
  await assert.rejects(b.call({ op: "apply", key: "personal/../../x", value: stale }));
  await rm(join(b.home, ".claude/skills/example"));
  await rm(to, { recursive: true });
  await sync();
  await assert.rejects(stat(from));
  assert.deepEqual(base, {});
});

test("the Mac wins when adding an agent link conflicts with deleting its target", async t => {
  const mac = await server(t), peer = await server(t);
  const local = await skill(mac.home, "shared");
  const remote = join(peer.home, ".agents/skills/example");
  let base = {};
  const sync = () => syncPair(mac.peer, peer.peer, base, versions => base = versions, () => true);
  await sync();
  const link = async (server, target) => {
    const dir = join(server.home, ".claude/skills");
    await mkdir(dir, { recursive: true });
    await symlink(target, join(dir, "example"));
  };
  await link(peer, remote);
  await rm(local, { recursive: true });
  assert.deepEqual((await sync()).errors, []);
  assert.deepEqual((await peer.peer.list()).versions, {});
  assert.deepEqual(base, {});
  await skill(mac.home, "restored");
  await sync();
  await link(mac, local);
  await rm(remote, { recursive: true });
  assert.deepEqual((await sync()).errors, []);
  assert.equal(await readFile(join(peer.home, ".claude/skills/example/SKILL.md"), "utf8"), "restored");
});

test("a linked root cannot erase its peer and independent skills keep syncing", async t => {
  const a = await server(t), b = await server(t);
  const remote = await skill(b.home, "only on b");
  let base = {};
  const sync = () => syncPair(a.peer, b.peer, base, versions => base = versions, () => true);
  await sync();
  assert.equal(await readFile(join(a.home, ".agents/skills/example/SKILL.md"), "utf8"), "only on b");
  await rm(join(a.home, ".agents/skills"), { recursive: true });
  await symlink(a.home, join(a.home, ".agents/skills"));
  await skill(a.home, "separate", "other", ".codex/skills");
  assert.deepEqual((await sync()).errors, ["personal/.agents/skills/"]);
  assert.equal(await readFile(join(remote,"SKILL.md"),"utf8"), "only on b");
  assert.equal(await readFile(join(b.home, ".codex/skills/other/SKILL.md"),"utf8"), "separate");
});

async function memoryLibrary(t) {
  const db = database(":memory:");
  t.after(() => db.close());
  await db.exec('CREATE TABLE members(workspace TEXT,"user" TEXT, PRIMARY KEY(workspace,"user")); INSERT INTO members VALUES(1,1);' + threadSchema);
  const library = skillLibrary(db, "test-secret", "1", "1");
  return { library, cloud: {
    list: () => library.desktop({ op:"list" }),
    read: keys => library.desktop({ op:"read", keys }),
    apply: changes => db.atomic(() => library.desktop({ op:"apply", changes })),
  } };
}

test("a skill too large to send leaves its link behind and every other skill arrives", async t => {
  const a = await server(t), guest = await server(t);
  const { library, cloud } = await memoryLibrary(t);
  const big = await skill(a.home, "big", "big");
  await writeFile(join(big, "film.bin"), randomBytes(16 << 20));
  await skill(a.home, "fine");
  await mkdir(join(a.home, ".claude/skills"), { recursive: true });
  for (const name of ["big", "example"]) await symlink(join("../../.agents/skills", name), join(a.home, ".claude/skills", name));
  let base = {};
  const { errors } = await syncPair(a.peer, cloud, base, v => base = v, () => true);
  assert.deepEqual(errors, ["personal/.agents/skills/big"]);
  assert.deepEqual(Object.keys((await cloud.list()).versions).sort(), [key, "personal/.claude/skills/example"].sort());
  await library.machine("guest", guest.call);
  assert.equal(await readFile(join(guest.home, ".claude/skills/example/SKILL.md"), "utf8"), "fine");
});

test("a library already holding a link to nothing still reaches the machine", async t => {
  const a = await server(t), guest = await server(t);
  const { library, cloud } = await memoryLibrary(t);
  await skill(a.home, "fine");
  await syncPair(a.peer, cloud, {}, () => {}, () => true);
  await cloud.apply([{ key: "personal/.claude/skills/big", previous: null, value: { version: "link", data: "KLUv/SQAAQAAmenYUQ==" } }]);
  await library.machine("guest", guest.call);
  assert.equal(await readFile(join(guest.home, ".agents/skills/example/SKILL.md"), "utf8"), "fine");
});

test("a machine that refuses one skill takes the rest and gets the refused one next time", async t => {
  const a = await server(t), guest = await server(t);
  const { library, cloud } = await memoryLibrary(t);
  for (const name of ["example", "later", "stuck"]) await skill(a.home, name, name);
  await syncPair(a.peer, cloud, {}, () => {}, () => true);
  const stuck = join(guest.home, ".agents/skills/stuck");
  await mkdir(stuck, { recursive: true });
  let base = {};
  const direct = () => syncPair(a.peer, guest.peer, base, v => base = v, () => true);
  await library.machine("guest", guest.call);
  for (const name of ["example", "later"]) assert.equal(await readFile(join(guest.home, ".agents/skills", name, "SKILL.md"), "utf8"), name);
  assert.deepEqual((await direct()).errors, ["personal/.agents/skills/stuck"]);
  assert.equal(base["personal/.agents/skills/stuck"], undefined);
  await rm(stuck, { recursive: true });
  await library.machine("guest", guest.call);
  assert.equal(await readFile(join(stuck, "SKILL.md"), "utf8"), "stuck");
  assert.deepEqual((await direct()).errors, []);
  assert.equal(await readFile(join(a.home, ".agents/skills/stuck/SKILL.md"), "utf8"), "stuck");
});

test("shortcuts to a synced skill are not reported, unless their agent cannot read it there", async t => {
  const a = await server(t), b = await server(t);
  await skill(a.home, "shared");
  await skill(a.home, "claude alone", "claude", ".claude/skills");
  const link = async (root, name, target) => {
    await mkdir(join(a.home, root), { recursive: true });
    await symlink(target, join(a.home, root, name));
  };
  await link(".grok/skills", "example", "../../.agents/skills/example");
  await link(".vibe/skills", "example", "../../.agents/skills/example");
  await link(".vibe/skills", "claude", "../../.claude/skills/claude");
  const { errors } = await syncPair(a.peer, b.peer, {}, () => {}, () => true);
  assert.deepEqual(errors, ["personal/.vibe/skills/claude"]);
});

test("private Cloud installs before use and returns changes only to the same member", async t => {
  const a = await server(t), guest = await server(t);
  const db = database(":memory:");
  t.after(() => db.close());
  await db.exec('CREATE TABLE members(workspace TEXT,"user" TEXT, PRIMARY KEY(workspace,"user")); INSERT INTO members VALUES(1,1),(1,2);' + threadSchema);
  const library = skillLibrary(db, "test-secret", "1", "1");
  const cloud = {
    list: () => library.desktop({ op:"list" }),
    read: keys => library.desktop({ op:"read", keys }),
    apply: changes => db.atomic(() => library.desktop({ op:"apply", changes })),
  };
  let base = {};
  const sync = () => syncPair(a.peer, cloud, base, v => base = v, () => true);
  const from = await skill(a.home, "personal");
  await sync();
  await library.machine("guest", guest.call);
  assert.equal(await readFile(join(guest.home,".agents/skills/example/SKILL.md"),"utf8"), "personal");
  assert.deepEqual((await skillLibrary(db, "test-secret", "1", "2").desktop({ op:"list" })).versions, {});
  assert(!JSON.stringify(await db.all("SELECT * FROM workspace_threads")).includes(key));
  await skill(guest.home, "cloud");
  await library.machine("guest", guest.call);
  await sync();
  assert.equal(await readFile(join(from,"SKILL.md"),"utf8"), "cloud");
  await library.desktop({ op: "pause" });
  await library.machine("guest", () => assert.fail("paused"));
});

test("hosted setup binds skills to the ticket holder and the worker installs before the first prompt",
  { skip: !process.env.CARBON_TEST_PG_SOCKET }, async t => {
  const { hostedFixture } = await import("./fixture-hosted.mjs");
  const { randomUUID } = await import("node:crypto");
  const { secret } = await import("./store.mjs");
  const a = await server(t), guest = await server(t);
  let code, token;
  const f = await hostedFixture({ mail: data => { code = data.code; } });
  t.after(f.close);
  const post = async (path, body, status = 200, bearer = token) => {
    const url = ["skills", "provision"].includes(path) ? f.setup : f.api;
    const response = await fetch(url + "/" + path, { method: "POST", headers: {
      "Content-Type": "application/json", Origin: "tauri://localhost", ...bearer && { Authorization: "Bearer " + bearer },
    }, body: JSON.stringify(body) });
    const data = await response.json();
    assert.equal(response.status, status, path + " " + (data.message ?? ""));
    if (path === "api/auth/sign-in/email") token = response.headers.get("set-auth-token");
    return data;
  };
  const login = { email: "private@example.test", password: secret() };
  await post("onboarding/start", { email: login.email });
  await post("onboarding/finish", { ...login, name: "Sam", code });
  await post("api/auth/sign-in/email", login);
  const { id: workspace } = await post("onboarding/workspace", { name: "Studio" });
  const { url } = await post("checkout", { workspace, plan: "plus" });
  assert.equal((await fetch(f.billing + new URL(url).pathname, { redirect: "manual" })).status, 303);
  assert.equal((await fetch(f.billing + "/polar", { method:"POST", ...f.polar.pay(workspace) })).status, 204);
  const ticket = async models => (await post("onboarding/setup", { workspace, models })).ticket;
  const { id: project } = await post("provision", { repo:"studio/demo", github:secret(), anthropic:"sk-ant-api-" + secret() }, 200, await ticket(false));
  const overview = await post("overview", {});
  assert(overview.skillSync);
  const owner = overview.user.id;
  const sync = async (request, account = owner, status = 200) =>
    post("skills", { models: { op:"skills", request, workspace, owner:account } }, status, await ticket(true));
  await sync({ op:"list" }, "someone-else", 403);
  await skill(a.home, "ready");
  await syncPair(a.peer, {
    list: () => sync({ op:"list" }),
    apply: changes => sync({ op:"apply", changes }),
  }, {}, () => {}, () => true);
  assert((await sync({ op:"read", keys:[key] }))[key].data);
  f.transport.api.rpc = async (_, cmd, args) => cmd === "skill_sync" ? guest.call(args.request) : undefined;
  const initialize = f.transport.api.initialize;
  let installed;
  f.transport.api.initialize = async (...args) => {
    installed = await readFile(join(guest.home, ".agents/skills/example/SKILL.md"), "utf8");
    return initialize(...args);
  };
  const consent = { model: overview.versions.anthropic, github: overview.versions.github, weight: 1, copy:null, branch:"main", setup:0 };
  await post("desktop/create", { workspace, project, consent, prompt:"Check files", requestId:randomUUID(), size:"small" }, 202);
  await f.worker.drain();
  assert.equal(installed, "ready");
});
