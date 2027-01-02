import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import edge from "./cloudflare/edge.mjs";
import { hostedFixture } from "./fixture-hosted.mjs";
import { issueBody } from "./issues.mjs";
import { deployment } from "./splitDeployment.mjs";
import { secret } from "./store.mjs";

const options = { skip: !process.env.CARBON_TEST_PG_SOCKET };
const ip = "192.0.2.7";

/** The hosted API on its restricted database logins, reached through the edge's own rules. */
async function setup(t) {
  const mail = new Map();
  const names = ["olive", "mia", "otto"];
  const f = await hostedFixture({ delivery: {}, deferWorker: true, betaEmails: names.map(n => n + "@example.test").join(","),
    mail(message) { mail.set(message.email, message); } });
  t.after(f.close);
  await f.startApi("full");
  const limiter = () => ({ limit: async () => ({ success: true }) });
  const refuse = () => ({ fetch: async () => new Response(null, { status: 500 }) });
  const env = { DEPLOYMENT: "hosted-test", ACTIVATE: "hosted-test", API_ORIGIN: f.url, PREVIEW_DOMAIN: "apps.preview.test", BETA_IPS: ip,
    INVITE_ONLY: true, BETA_MODE: "full", API_LIMIT: limiter(), AUTH_LIMIT: limiter(), PREVIEW_LIMIT: limiter(),
    BILLING: refuse(), SETUP: refuse(), PREVIEW: refuse(),
    API: { fetch: async request => fetch(f.api + new URL(request.url).pathname, {
      method: request.method, headers: request.headers, body: Buffer.from(await request.arrayBuffer()) }) } };
  async function account(name) {
    const email = name + "@example.test", password = secret();
    let token;
    async function send(path, data) {
      const response = await edge.fetch(new Request(f.url + "/" + path, { method: "POST", body: JSON.stringify(data),
        headers: { "cf-connecting-ip": ip, origin: "tauri://localhost", "content-type": "application/json", ...token && { authorization: "Bearer " + token } } }), env);
      if (path === "api/auth/sign-in/email") token = response.headers.get("set-auth-token");
      return { status: response.status, body: await response.json() };
    }
    async function post(path, data = {}, status = 200) {
      const r = await send(path, data);
      assert.equal(r.status, status, path + " " + JSON.stringify(r.body));
      return r.body;
    }
    await post("onboarding/start", { email });
    await post("onboarding/finish", { email, name, password, code: mail.get(email).code });
    await post("api/auth/sign-in/email", { email, password });
    const { user } = await post("overview");
    return { ...user, post, ask: (action, data, status) => post(action, { workspace, ...data }, status) };
  }
  let workspace;
  const [owner, mia, otto] = [await account("olive"), await account("mia"), await account("otto")];
  workspace = (await owner.post("onboarding/workspace", { name: "Studio" })).id;
  await owner.ask("sharedList", {}, 402);
  const { url } = await owner.post("checkout", { workspace, plan: "plus" });
  await fetch(f.billing + new URL(url).pathname, { redirect: "manual" });
  assert.equal((await fetch(f.billing + "/polar", { method: "POST", ...f.polar.pay(workspace) })).status, 204);
  async function join(person) {
    await owner.ask("members/invite", { emails: person.email });
    await person.post("members/join", { code: mail.get(person.email).invitation.split("#")[1] });
  }
  await join(mia);
  const settings = (who, data, status) => who.post("workflows/submit",
    { workspace, requestId: crypto.randomUUID(), action: "workflow", data }, status);
  return { f, store: f.owner.store, workspace, owner, mia, otto, settings };
}

test("members of a hosted workspace share its issues through the edge", options, async t => {
  const { store, workspace, owner, mia, otto, settings } = await setup(t);
  assert.equal((await owner.post("overview")).issues, true);
  await settings(mia, { prefix: "st", states: ["Todo", "Done"], labels: [] }, 403);
  await settings(owner, { prefix: "st", states: ["Todo", "Done"], labels: ["Bug"] });
  assert.deepEqual((await mia.post("overview")).workspaces[0].workflow, { prefix: "ST", states: ["Todo", "Done"], labels: ["Bug"] });

  const { id } = await mia.ask("sharedWrite", { kind: "issue", title: "Fix the count", body: "One line", labels: ["Bug"], assignee: owner.id });
  const [row] = await owner.ask("sharedList");
  assert.deepEqual([row.id, row.number, row.title, row.state, row.assignee, row.creator, row.labels],
    [id, 1, "Fix the count", "Todo", owner.id, mia.id, ["Bug"]]);
  assert.equal(row.body, undefined);
  const { rows: [told] } = await owner.ask("inbox", { command: "list" });
  assert.deepEqual([told.kind, told.target, told.title, told.actor.name, told.unread], ["issue", id, "Fix the count", "mia", true]);
  const issue = await owner.ask("sharedRead", { id });
  assert.equal(issue.body, "One line");
  assert.deepEqual(await mia.ask("sharedRead", { id, known: 1 }), { unchanged: true, revision: 1 });

  await owner.ask("sharedWrite", { ...issue, title: "Fix the plural", state: "Done", assignee: mia.id, labels: [] });
  const changed = await mia.ask("sharedRead", { id });
  assert.deepEqual([changed.title, changed.state, changed.assignee, changed.labels, changed.revision, changed.creator],
    ["Fix the plural", "Done", mia.id, [], 2, mia.id]);
  await mia.ask("sharedWrite", { ...issue, title: "Late" }, 409);
  for (const wrong of [{ state: "Open" }, { labels: ["Feature"] }, { title: " " }, { body: "a\0b" }, { kind: "page" }, { kind: "canvas" }]) {
    await mia.ask("sharedWrite", { kind: "issue", title: "Wrong", ...wrong }, 400);
  }
  await mia.ask("sharedWrite", { kind: "issue", title: "Wrong", assignee: otto.id }, 403);
  // States and labels in use stay, and the number follows on while two people create at once.
  await settings(owner, { prefix: "st", states: ["Todo", "Doing"], labels: ["Bug"] }, 409);
  const made = await Promise.all([owner, mia, owner].map(who => who.ask("sharedWrite", { kind: "issue", title: "More", labels: ["Bug"] })));
  assert.deepEqual((await mia.ask("sharedList")).map(i => i.number).sort(), [1, 2, 3, 4]);
  await settings(owner, { prefix: "st", states: ["Todo", "Done"], labels: [] }, 409);

  // Only the creator and the owner delete.
  const [byOwner, byMia] = made;
  await mia.ask("sharedDelete", { ...byOwner, revision: 1 }, 403);
  await mia.ask("sharedDelete", { ...byMia, revision: 2 }, 409);
  await mia.ask("sharedDelete", { ...byMia, revision: 1 });
  await owner.ask("sharedDelete", { id, revision: 2 });
  await owner.ask("sharedRead", { id }, 404);
  const last = (await mia.ask("sharedList")).map(i => i.number);
  const { id: next } = await mia.ask("sharedWrite", { kind: "issue", title: "After", assignee: mia.id });
  assert.equal((await mia.ask("sharedRead", { id: next })).number, 5, String(last));

  // A whole description goes through the edge, escapes and all, and one past the limit is refused.
  const quotes = "\"\n".repeat(issueBody / 2);
  const { id: long } = await mia.ask("sharedWrite", { kind: "issue", title: "Long", body: quotes });
  assert.equal((await owner.ask("sharedRead", { id: long })).body, quotes);
  await mia.ask("sharedWrite", { kind: "issue", title: "Longer", body: quotes + "x" }, 400);
  await mia.ask("sharedWrite", { kind: "issue", title: "Huge", body: "x".repeat(2 * 1024 * 1024) }, 413);

  // Outside the workspace, or removed from it, nothing answers.
  const attempts = [["sharedList"], ["sharedRead", { id: next }], ["sharedWrite", { kind: "issue", title: "Mine" }],
    ["sharedWrite", { id: next, revision: 1, title: "Mine" }], ["sharedDelete", { id: next, revision: 1 }]];
  for (const [action, data] of attempts) await otto.ask(action, data, 403);
  const other = (await otto.post("onboarding/workspace", { name: "Other" })).id;
  await otto.post("sharedRead", { workspace: other, id: next }, 402);
  await owner.ask("members/remove", { member: mia.id });
  for (const [action, data] of attempts) await mia.ask(action, data, 403);
  // What they held is nobody's now, so the next person can save it.
  const left = await owner.ask("sharedRead", { id: next });
  assert.deepEqual([left.assignee, left.revision], [null, 2]);
  await owner.ask("sharedWrite", { ...left, title: "Taken over" });

  await store.run("UPDATE split_entitlements SET verified=0 WHERE workspace=?", workspace);
  for (const [action, data] of attempts) await owner.ask(action, data, 402);
});

test("the hosted issues route never reaches the older shared kinds", options, async t => {
  const { f, store, workspace, owner } = await setup(t);
  const kinds = ["space", "page", "folder", "canvas"];
  for (const kind of kinds) {
    await store.run("INSERT INTO shared_items VALUES(?,?,?,?,NULL,'Old','secret',NULL,NULL,1,1)", kind, workspace, owner.id, kind);
  }
  assert.deepEqual(await owner.ask("sharedList"), []);
  for (const id of kinds) {
    await owner.ask("sharedRead", { id }, 404);
    await owner.ask("sharedRead", { id, known: 1 }, 404);
    await owner.ask("sharedWrite", { id, revision: 1, title: "Changed" }, 404);
    await owner.ask("sharedDelete", { id, revision: 1 }, 404);
    await owner.ask("sharedWrite", { kind: id, title: "New" }, 400);
  }
  for (const action of ["canvasSave", "canvasAgent"]) await owner.ask(action, { id: "canvas" }, 404);
  assert.equal((await store.all("SELECT 1 FROM shared_items WHERE title='Old' AND revision=1")).length, kinds.length);
  for (const [role, sql] of [
    ["api", "UPDATE shared_items SET kind='issue'"], ["api", "UPDATE shared_items SET creator='x'"], ["api", "DELETE FROM issue_details"],
    ["worker", "SELECT title FROM shared_items"], ["setup", "SELECT title FROM shared_items"], ["billing", "SELECT title FROM shared_items"],
  ]) {
    const client = new pg.Client({ connectionString: f.db(role) });
    await client.connect();
    try { await assert.rejects(client.query(sql), { code: "42501" }, role + " " + sql); } finally { await client.end(); }
  }
});

test("an offline v7 migration adds workspace issues, and finishes one that stopped before its grants", options, async t => {
  const f = await hostedFixture({ mail() {}, delivery: true, deferWorker: true });
  t.after(f.close);
  const { store } = f.owner;
  const api = `carbon_${f.workerConfig.deployment}_api`;
  await store.exec(`DROP TABLE shared_items; REVOKE ALL ON issue_details FROM ${api}`);
  await f.stop();
  const { workerSecret, dispatchSecret } = f.workerConfig;
  const migration = { ...f.setupConfig, role: "migrate", databaseUrl: f.db(), workerSecret, dispatchSecret, identitySecret: f.apiConfig.identitySecret };
  await assert.rejects(deployment(f.apiConfig), /privileges/);
  for (const config of [migration, migration, f.setupConfig, f.apiConfig, f.workerConfig]) await (await deployment(config)).close();
  const owner = new pg.Client({ connectionString: f.db() });
  await owner.connect();
  try { await owner.query(`REVOKE ALL ON shared_items FROM ${api}`); } finally { await owner.end(); }
  await assert.rejects(deployment(f.apiConfig), /privileges/);
  for (const config of [migration, f.apiConfig]) await (await deployment(config)).close();
});
