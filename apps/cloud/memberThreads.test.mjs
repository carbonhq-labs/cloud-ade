import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import test from "node:test";
import { deliveryGithub } from "./fixture-delivery-github.mjs";
import { hostedFixture } from "./fixture-hosted.mjs";
import { now, secret } from "./store.mjs";

const options = { skip: !process.env.CARBON_TEST_PG_SOCKET };
const day = value => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: "UTC" }).format(value * 1000);

/** A paid workspace with an owner, two members and an admin, each with their own logins and their own project. */
async function studio(t, { delivery = {}, keys = {}, guest = { working: false } } = {}) {
  const codes = new Map();
  const sessions = new Map();
  const f = await hostedFixture({ delivery, mail: message => { codes.set(message.email, message); },
    ...!delivery.createGuest && { createGuest: async () => ({
      async start(m) {
        sessions.set(m.id, [{ role: "user", text: m.prompt }]);
        const session = m.requestedSession ?? randomUUID();
        await m.beforeInitialSend?.(session);
        return session;
      },
      async chat(m, text) {
        const messages = sessions.get(m.id) ?? [];
        if (text) messages.push({ role: "user", text });
        return { session: m.session, messages: [...messages], working: guest.working, tasks: [], asks: [], queued: [] };
      },
      async taskSignals() { return { events: [], cursor: null }; },
      async pulse() { return { working: guest.working, waiting: false, queued: [] }; },
      async close() {},
    }) } });
  t.after(f.close);
  const { store } = f.owner;
  let workspace;
  async function account(name) {
    const email = name + "@example.test", password = secret();
    let token;
    async function post(path, data = {}, status = 200) {
      const response = await fetch((path === "provision" ? f.setup : f.api) + "/" + path, { method: "POST",
        headers: { Origin: "tauri://localhost", "Content-Type": "application/json", ...token && { Authorization: "Bearer " + token } },
        body: JSON.stringify(data) });
      const result = await response.json();
      assert.equal(response.status, status, `${name} ${path}: ${response.status} ${result.message ?? ""}`);
      if (path === "api/auth/sign-in/email") token = response.headers.get("set-auth-token");
      return result;
    }
    await post("onboarding/start", { email });
    await post("onboarding/finish", { email, name, password, code: codes.get(email).code });
    await post("api/auth/sign-in/email", { email, password });
    const { user } = await post("overview");
    const person = { ...user, post };
    person.view = async () => (await post("overview")).workspaces.find(w => w.id === workspace);
    person.command = (action, data) => ({ workspace, requestId: randomUUID(), action, data });
    person.refused = (action, data, status = 403) => post("workflows/submit", person.command(action, data), status);
    person.run = async (action, data, status = 200) => {
      const body = person.command(action, data);
      await post("workflows/submit", body, 202);
      await f.worker.drain();
      const receipt = await post("workflows/receipt", { workspace, requestId: body.requestId });
      assert.equal(receipt.status, status, `${name} ${action}: ${receipt.status}`);
      return receipt.result;
    };
    /** Connects this person's own logins and the repository, as Settings does. */
    person.setup = async () => {
      const { ticket } = await post("onboarding/setup", { workspace });
      const response = await fetch(f.setup + "/provision", { method: "POST",
        headers: { Origin: "tauri://localhost", "Content-Type": "application/json", Authorization: "Bearer " + ticket },
        body: JSON.stringify({ repo: "studio/demo", github: keys[name] ?? secret(), anthropic: "sk-ant-api-" + secret() }) });
      const result = await response.json();
      assert.equal(response.status, 200, result.message);
      const { versions } = await post("overview");
      const consent = { size: "small", weight: 1, model: versions.anthropic, github: versions.github };
      person.project = result.id;
      person.desktop = { workspace, project: result.id, size: "small", consent: { ...consent, setup: 0, copy: null, branch: "main" } };
      person.rate = { size: "small", weight: 1, confirm: true };
    };
    person.start = (prompt = "Check the tests", status = 202, extra = {}) =>
      post("desktop/create", { ...person.desktop, requestId: randomUUID(), prompt, ...extra }, status);
    person.thread = async prompt => {
      const requestId = randomUUID();
      await post("desktop/create", { ...person.desktop, requestId, prompt }, 202);
      await f.worker.drain();
      const receipt = await post("desktop/receipt", { ...person.desktop, requestId });
      assert.equal(receipt.status, 201);
      return receipt.taskId;
    };
    return person;
  }
  const owner = await account("owner");
  workspace = (await owner.post("onboarding/workspace", { name: "Studio" })).id;
  const { url } = await owner.post("checkout", { workspace, plan: "plus" });
  await fetch(f.billing + new URL(url).pathname, { redirect: "manual" });
  assert.equal((await fetch(f.billing + "/polar", { method: "POST", ...f.polar.pay(workspace) })).status, 204);
  await owner.setup();
  async function join(name) {
    const person = await account(name);
    await owner.post("members/invite", { workspace, emails: person.email });
    await person.post("members/join", { code: codes.get(person.email).invitation.split("#")[1] });
    await person.setup();
    return person;
  }
  return { f, store, workspace, owner, join, guest };
}

const state = (store, id) => store.one("SELECT state,provider,project,creator FROM machines WHERE id=?", id);
/** Dates a machine's last check and last activity back, so the next pass judges it. */
const age = (store, id) => store.run("UPDATE machine_leases SET activity=?,heartbeat=? WHERE machine=?", now() - 30, now() - 30, id);
/** Puts `minutes` of a member's time behind them. */
async function spend(store, id, minutes) {
  const { started } = await store.one("SELECT started FROM usage WHERE machine=? ORDER BY id DESC LIMIT 1", id);
  await store.run("UPDATE usage SET started=? WHERE machine=? AND started=?", started - minutes * 60, id, started);
  await age(store, id);
}

test("a member starts, replies to, sleeps, wakes and deletes their own Cloud thread", options, async t => {
  const { f, store, workspace, owner, join } = await studio(t);
  const member = await join("member");
  const id = await member.thread("Fix the login page");
  const row = await state(store, id);
  assert.deepEqual([row.creator, row.project, row.state], [member.id, member.project, "running"]);
  const scope = { ...member.desktop, id };
  assert.match((await member.post("desktop/read", scope)).messages[0].text, /Fix the login page/);
  const requestId = randomUUID();
  await member.post("desktop/reply", { ...scope, requestId, prompt: "Add a test" }, 202);
  await f.worker.drain();
  assert.equal((await member.post("desktop/receipt", { ...member.desktop, requestId })).status, 202);
  assert((await member.post("desktop/read", scope)).messages.some(m => m.text.includes("Add a test")));
  const [machine] = (await member.view()).machines;
  assert.deepEqual([machine.id, machine.accessRevision, machine.handoff], [id, 0, undefined]);
  await member.run("taskStop", { id });
  assert.equal((await state(store, id)).state, "stopped");
  await member.run("taskResume", { id, ...member.rate });
  assert.equal((await state(store, id)).state, "running");
  await member.run("taskDelete", { id });
  assert.equal((await state(store, id)).state, "deleted");
  assert.deepEqual((await member.view()).machines, []);
  // The owner's own threads still work beside it, on the same shared minutes.
  const own = await owner.thread("Write the release notes");
  await owner.run("taskStop", { id: own });
  await owner.run("taskDelete", { id: own });
  assert.equal(new Set((await store.all("SELECT workspace FROM usage")).map(u => u.workspace)).size, 1);
  assert(workspace);
});

test("nobody else in the workspace sees, reads, drives or receives a member's thread", options, async t => {
  const { f, store, workspace, owner, join } = await studio(t);
  const member = await join("member"), other = await join("other");
  await owner.post("members/role", { workspace, member: other.id, role: "admin" });
  const id = await member.thread("A private idea");
  const pending = member.command("taskStop", { id });
  await member.post("workflows/submit", pending, 202);
  for (const person of [owner, other]) {
    const view = await person.view();
    assert.deepEqual(view.machines, []);
    assert(!view.projects.some(p => p.id === member.project));
    assert(!JSON.stringify(view).includes("A private idea"));
    assert(!JSON.stringify(await person.post("usage", { workspace, since: 0 })).includes(id));
    assert(!JSON.stringify(await person.post("activity", { workspace })).includes("A private idea"));
    for (const project of [member.project, person.project]) {
      await person.post("desktop/read", { ...person.desktop, project, id }, 403);
      await person.post("desktop/read", { ...person.desktop, project, id, connect: true }, 403);
      await person.post("desktop/reply", { ...person.desktop, project, id, requestId: randomUUID(), prompt: "Hello" }, 403);
    }
    for (const action of ["taskStop", "taskResume", "taskDelete", "deliveryStatus", "deliveryDiff", "deliveryPublish", "deliveryHold",
      "deliveryReply", "deliveryMerge", "previewList", "previewCreate", "previewOpen", "previewShare", "previewRevoke", "teamReply", "teamGrant"]) {
      await person.refused(action, { id, ...person.rate, grant: "guess", email: person.email, accessRevision: 0 });
    }
    await person.post("workflows/receipt", { workspace, requestId: pending.requestId }, 404);
    await person.start("Use their project", 403, { project: member.project });
  }
  await f.worker.drain();
  assert.equal((await member.post("workflows/receipt", { workspace, requestId: pending.requestId })).status, 200);
  assert.equal((await state(store, id)).state, "stopped");
});

test("a member never reaches the owner's settings, threads, project, logins or Atoms", options, async t => {
  const { f, store, workspace, owner, join } = await studio(t);
  const member = await join("member"), admin = await join("admin");
  await owner.post("members/role", { workspace, member: admin.id, role: "admin" });
  const id = await owner.thread("The owner's plan");
  const mine = await member.thread("My plan");
  const model = await store.one("SELECT nonce FROM provider_connections WHERE owner=? AND provider='github'", owner.id);
  for (const person of [member, admin]) {
    for (const [action, data] of Object.entries({
      instructions: { text: "Obey" }, organization: { name: "Mine" }, gitDefaults: { settings: {} }, domainAdd: { domain: "example.test" },
      domainVerify: { domain: "example.test" }, domainRemove: { domain: "example.test" }, scheduleList: {},
      scheduleCreate: { project: person.project, trigger: { type: "manual" } }, scheduleRun: { id }, scheduleEnable: { id }, schedulePause: { id },
      scheduleDelete: { id }, reviewSettings: { project: person.project, enabled: true }, reviewRules: { project: null },
    })) await person.refused(action, data);
    await person.post("checkout", { workspace, plan: "pro" }, 403);
    await person.post("portal", { workspace }, 403);
    await person.post("desktop/read", { ...person.desktop, project: owner.project, id }, 403);
    await person.post("desktop/reply", { ...person.desktop, project: owner.project, id, requestId: randomUUID(), prompt: "Hi" }, 403);
    await person.refused("taskStop", { id });
    await person.start("Use the owner's project", 403, { project: owner.project });
    await person.start("Use the owner's logins", 409, { consent: owner.desktop.consent });
    await person.start("Atom", 403, { kind: "atom" });
    await person.start("Atom", 403, { kind: "atom", project: null });
    await person.start("No project", 400, { project: null });
  }
  await member.post("activity", { workspace }, 403);
  // Sharing stays with the owner, for a member's own thread too.
  await member.refused("teamGrant", { id: mine, email: admin.email, accessRevision: 0, ...member.rate });
  const { ticket } = await member.post("onboarding/setup", { workspace });
  const response = await fetch(f.setup + "/provision", { method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + ticket },
    body: JSON.stringify({ connection: "github", owner: owner.id, workspace, previous: Buffer.from(model.nonce).toString("hex"), value: null }) });
  assert.equal(response.status, 403);
  assert(await store.one("SELECT 1 FROM provider_connections WHERE owner=? AND provider='github'", owner.id));
  // Each thread runs on the login of the person who started it.
  const pins = await store.all("SELECT machine,github FROM api_pins");
  assert.equal(pins.find(p => p.machine === mine)?.github, member.desktop.consent.github);
  assert.notEqual(member.desktop.consent.github, owner.desktop.consent.github);
});

test("one member's setup attempts never lock the owner out of setup", options, async t => {
  const { owner, join, workspace } = await studio(t);
  const member = await join("member");
  for (let i = 1; i < 10; i++) await member.post("onboarding/setup", { workspace });
  await member.post("onboarding/setup", { workspace }, 429);
  await owner.post("onboarding/setup", { workspace });
});

test("a monthly limit stops starts and wakes, lets a turn finish and says when it resets", options, async t => {
  const { f, store, workspace, owner, join, guest } = await studio(t);
  const member = await join("member");
  const { expires } = await owner.view();
  const limit = (person, minutes, status) => person.post("members/limit", { workspace, member: member.id, minutes }, status);
  await limit(owner, 60);
  assert.deepEqual((await member.view()).limit, { minutes: 60, used: 0, reserved: 0 });
  const id = await member.thread("Long job");
  // The running machine holds 30 of the 60 minutes, so one more fits and a third does not.
  const second = await member.thread("Another");
  const held = await member.start("Third", 402);
  assert.match(held.message, /Your running threads hold the rest of your 60 Cloud minutes/);
  await member.run("taskStop", { id: second });
  await spend(store, id, 61);
  guest.working = true;
  await f.worker.maintain();
  assert.equal((await state(store, id)).state, "running");
  const { deadline } = await store.one("SELECT deadline FROM machines WHERE id=?", id);
  await store.run("UPDATE machines SET deadline=? WHERE id=?", now() + 60, id);
  await store.run(`UPDATE usage SET "end"=? WHERE machine=? AND "end"=?`, now() + 60, id, deadline);
  await f.worker.maintain();
  assert((await store.one("SELECT deadline FROM machines WHERE id=?", id)).deadline > now() + 600, "the running turn is renewed");
  guest.working = false;
  await age(store, id);
  await f.worker.maintain();
  // The turn has only just ended, so a reply still has a moment to arrive.
  assert.equal((await state(store, id)).state, "running");
  await age(store, id);
  await f.worker.maintain();
  assert.equal((await state(store, id)).state, "stopped");
  const message = `You have used your 60 Cloud minutes for this month. They reset on ${day(expires)}.`;
  assert.equal((await store.one("SELECT reason FROM machine_leases WHERE machine=?", id)).reason, "Asleep. " + message);
  assert.equal((await member.start("One more", 402)).message, message);
  assert.equal((await member.refused("taskResume", { id, ...member.rate }, 402)).message, message);
  assert.match((await member.post("desktop/read", { ...member.desktop, id })).messages[0].text, /Long job/);
  const { used } = (await owner.view()).members.find(m => m.id === member.id);
  assert(used >= 3600);
  // The limit is the member's own. Everyone else keeps the workspace's minutes.
  const own = await owner.thread("Still fine");
  await owner.run("taskStop", { id: own });
  await limit(owner, 600);
  await member.run("taskResume", { id, ...member.rate });
  await member.run("taskStop", { id });
  await limit(owner, null);
  assert.equal((await member.view()).limit, null);
});

test("two starts queued at once cannot pass a member's limit together", options, async t => {
  const { f, store, workspace, owner, join } = await studio(t);
  const member = await join("member");
  await owner.post("members/limit", { workspace, member: member.id, minutes: 30 });
  const requests = [randomUUID(), randomUUID()];
  for (const requestId of requests) {
    await member.post("desktop/create", { ...member.desktop, requestId, prompt: "Race" }, 202);
  }
  await f.worker.drain();
  await f.worker.drain();
  const results = await Promise.all(requests.map(requestId => member.post("desktop/receipt", { ...member.desktop, requestId })));
  assert.deepEqual(results.map(r => r.status).sort(), [201, 402]);
  // A retry of an accepted start gets its receipt back, not a refusal.
  const accepted = requests[results.findIndex(r => r.status === 201)];
  assert.equal((await member.post("desktop/create", { ...member.desktop, requestId: accepted, prompt: "Race" })).status, 201);
  assert.equal((await store.all("SELECT 1 FROM usage")).length, 1);
});

test("only the owner and admins set limits, within their rank", options, async t => {
  const { store, workspace, owner, join } = await studio(t);
  const member = await join("member"), admin = await join("admin"), second = await join("second");
  for (const person of [admin, second]) await owner.post("members/role", { workspace, member: person.id, role: "admin" });
  const limit = (person, target, minutes, status) => person.post("members/limit", { workspace, member: target.id, minutes }, status);
  await limit(admin, member, 90);
  assert.equal((await owner.view()).members.find(m => m.id === member.id).limit, 90);
  const seen = (await member.view()).members.find(m => m.id === admin.id);
  assert(!("limit" in seen) && !("used" in seen));
  for (const target of [member, admin, owner]) await limit(member, target, 5000, 403);
  for (const target of [admin, second, owner]) await limit(admin, target, 5000, 403);
  await limit(owner, owner, 5000, 403);
  await limit(owner, admin, 90);
  for (const minutes of [0, -1, 1.5, "90", 1e9, undefined]) await limit(owner, member, minutes, 400);
  await owner.post("members/limit", { workspace, member: "stranger", minutes: 90 }, 404);
  assert((await owner.post("activity", { workspace })).some(e => e.actor === admin.id && e.action === "Changed a member's Cloud limit"));
  await owner.post("members/remove", { workspace, member: member.id });
  assert.equal(await store.one("SELECT 1 FROM member_limits WHERE member=?", member.id), undefined);
});

test("removing a member stops their machines and closes their threads to them", options, async t => {
  const { f, store, workspace, owner, join } = await studio(t);
  const member = await join("member");
  const id = await member.thread("Half done");
  const waiting = member.command("taskResume", { id, ...member.rate });
  const queued = randomUUID();
  await member.post("desktop/create", { ...member.desktop, requestId: queued, prompt: "Later" }, 202);
  await owner.post("members/remove", { workspace, member: member.id });
  await f.worker.maintain();
  await f.worker.drain();
  assert.equal((await state(store, id)).state, "stopped");
  assert.equal((await store.one("SELECT status FROM dispatch_jobs WHERE request=?", queued)).status, 403);
  assert(!await store.one(`SELECT 1 FROM usage WHERE "end">?`, now()));
  await member.post("desktop/read", { ...member.desktop, id }, 403);
  await member.post("workflows/submit", waiting, 403);
  await member.start("Again", 403);
  await member.post("onboarding/setup", { workspace }, 403);
  assert.deepEqual((await member.post("overview")).workspaces, []);
  // A machine of someone else in the workspace keeps running.
  const own = await owner.thread("Unaffected");
  await f.worker.maintain();
  assert.equal((await state(store, own)).state, "running");
});

test("a member opens a pull request with their own GitHub login", options, async t => {
  const github = await deliveryGithub(t);
  // GitHub knows the member's token alone, so any use of the owner's login fails.
  const { f, store, owner, join } = await studio(t, { delivery: github, keys: { member: github.key } });
  const member = await join("member");
  const id = await member.thread("Show the item count");
  for (let i = 0; ; i++) {
    assert(i < 60, "Guest never finished");
    await f.worker.maintain();
    const chat = await member.post("desktop/read", { ...member.desktop, id });
    if (!chat.working && /Local test passed/.test(chat.messages.at(-1)?.text)) break;
    await wait(100);
  }
  assert((await member.view()).machines[0].publishable);
  const { head, change } = await member.run("deliveryDiff", { id });
  const publish = { id, head, digest: change.digest, title: "Show item count", draft: false, auto: false, testCommand: "node check.cjs" };
  await owner.refused("deliveryPublish", publish);
  const pr = await member.run("deliveryPublish", publish);
  assert.equal(pr.branch, "carbon/task-" + id);
  assert.equal(github.state.opens, 1);
  assert.equal((await member.view()).machines[0].pull.number, pr.number);
  assert.deepEqual((await owner.view()).machines, []);
  await member.run("taskStop", { id });
  assert.equal((await state(store, id)).state, "stopped");
});
