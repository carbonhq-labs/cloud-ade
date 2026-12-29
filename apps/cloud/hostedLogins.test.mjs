import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { publicEncrypt, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { installCodex } from "./boat.mjs";
import { hostedFixture } from "./fixture-hosted.mjs";
import { codexFile, createGuestKey, installGuestLogin } from "./hostedLogins.mjs";
import { deployment } from "./splitDeployment.mjs";
import { runtime } from "./runtime.mjs";
import { now, secret } from "./store.mjs";

function codex(exp = now() + 3600) {
  const account_id = randomUUID();
  const token = () => "header." + Buffer.from(JSON.stringify({ exp,
    "https://api.openai.com/auth": { chatgpt_account_id: account_id } })).toString("base64url") + "." + secret();
  return { auth_mode: "chatgpt", last_refresh: new Date().toISOString(),
    tokens: { account_id, access_token: token(), id_token: token(), refresh_token: "" } };
}

test("only current access-only Codex files launch directly", () => {
  const valid = codex();
  assert.deepEqual(JSON.parse(codexFile(valid)), valid);
  for (const invalid of [codex(now()), { ...valid, OPENAI_API_KEY: secret() },
    { ...valid, tokens: { ...valid.tokens, refresh_token: secret() } },
    { ...valid, tokens: { ...valid.tokens, id_token: codex().tokens.id_token } }]) {
    assert.throws(() => codexFile(invalid));
  }
  for (const [harness, modelProvider] of [["codex","chatgpt"],["claude_code","claude_subscription"]]) {
    const { launch } = runtime({ harness, modelProvider });
    assert.doesNotMatch(launch, /API_KEY|BASE_URL|carbon-gateway/);
    execFileSync("sh", ["-n"], { input: launch });
  }
});

for (const claudeSubscriptions of [false, true]) {
  test(claudeSubscriptions
    ? "Mac connections flow through hosted setup, private dispatch, guest login and revocation"
    : "hosted setup accepts GitHub and Codex but refuses Claude subscriptions by default",
  { skip: !process.env.CARBON_TEST_PG_SOCKET }, async t => {
    const home = mkdtempSync(join(tmpdir(), "login-test-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const starts = [];
    const transfers = [];
    let code, session;
    const f = await hostedFixture({ ...claudeSubscriptions && { claudeSubscriptions }, mail: data => { code = data.code; }, deferWorker: true,
      createGuest: async () => ({
        async start(m) {
          starts.push([m.harness, m.modelProvider, m.model, m.effort]);
          if (m.transfer) transfers.push([m.transfer, m.idleTransfer]);
          return randomUUID();
        },
        async chat(m) { return { session: m.session, messages: [{ role: "assistant", text: "Ready" }], working: false, tasks: [], asks: [], queued: [] }; },
        async taskSignals() { return { events: [], cursor: null }; },
        async pulse() { return { working: false, waiting: false, queued: [] }; },
        async close() {},
      }) });
    t.after(f.close);
    const { store } = f.owner;
    const token = "sk-ant-oat01-" + secret();
    const gh = secret(), auth = codex();
    const original = f.transport.boat;
    const seen = [];
    f.transport.boat = async (op, ...args) => {
      const vm = args[op === "files" ? 1 : 0];
      const root = join(home, vm);
      const opts = { encoding: "utf8", env: { HOME: root, PATH: process.env.PATH } };
      seen.push(JSON.stringify(args));
      if (op === "files" && args[3].includes(".carbon-login-")) {
        execFileSync("mkdir", ["-p", root]);
        assert.equal(statSync(args[2]).mode & 0o777, 0o600);
        copyFileSync(args[2], join(root, basename(args[3])));
      }
      if (op === "exec" && (args.includes(".codex/AGENTS.md") ||
        [installCodex,createGuestKey,installGuestLogin].some(script => args.includes(script)))) {
        execFileSync("mkdir", ["-p", root]);
        const stdout = execFileSync("python3", args.slice(args.indexOf("python3") + 1), opts);
        return JSON.stringify({ stdout });
      }
      return original(op, ...args);
    };
    await f.restart();
    async function post(path, body, expected = 200, bearer = session) {
      const response = await fetch((path === "provision" ? f.setup : f.api) + "/" + path, {
        method: "POST", headers: { ...path.startsWith("api/auth") && { Origin: "tauri://localhost" }, "Content-Type": "application/json", ...bearer && { Authorization: "Bearer " + bearer } },
        body: JSON.stringify(body) });
      const result = await response.json();
      assert.equal(response.status, expected, path + " " + (result.message ?? response.status));
      if (path === "api/auth/sign-in/email") session = response.headers.get("set-auth-token");
      return result;
    }
    const login = { email: "private@example.test", password: secret() };
    await post("onboarding/start", { email: login.email });
    await post("onboarding/finish", { ...login, name: "Sam", code });
    await post("api/auth/sign-in/email", login);
    const { id: workspace } = await post("onboarding/workspace", { name: "Studio" });
    const { url } = await post("checkout", { workspace, plan: "plus" });
    assert.equal((await fetch(f.billing + new URL(url).pathname, { redirect: "manual" })).status, 303);
    assert.equal((await fetch(f.billing + "/polar", { method: "POST", ...f.polar.pay(workspace) })).status, 204);
    const overview = () => post("overview", {});
    const { user: { id: owner }, macLogins } = await overview();
    assert(macLogins);
    const ticket = async () => (await post("onboarding/setup", { workspace })).ticket;
    const connect = async (connection, value, previous = null, status = 200, id = owner) =>
      post("provision", { connection, value, previous, workspace, owner: id }, status, await ticket());
    await connect("github", gh, null, 403, "another-owner");
    await connect("github", gh);
    await connect("chatgpt", auth);
    if (!claudeSubscriptions) {
      const configure = async (models, status = 200) =>
        post("provision", { models }, status, (await post("onboarding/setup", { workspace, models: true })).ticket);
      await post("provision", { models: { op:"read" } }, 403, await ticket());
      const initial = await configure({ op:"read" });
      const draft = { provider:"openai", apiKey:secret(), baseUrl:"https://example.test/v1",
        name:"Work", models:["example-model"], headers:[] };
      const saved = await configure({ op:"save", revision:initial.revision, scope:"organization", draft });
      assert(!JSON.stringify(saved).includes(draft.apiKey));
      assert.equal(saved.organization[0].name, "Work");
      await configure({ op:"toggle", revision:initial.revision, id:saved.organization[0].id }, 409);
      const catalog = (await overview()).workspaces[0].modelSettings;
      assert.equal(catalog.routes[0].model, "example-model");
      assert(!JSON.stringify(catalog).includes(draft.apiKey));
      const id = randomUUID();
      const checkpoint = { head:"a".repeat(40), history:[], changes:[], harness:"codex", title:"Only for this member" };
      const { version } = await configure({ op:"threads", method:"save", repo:"studio/demo", id, checkpoint });
      const list = await configure({ op:"threads", method:"list" });
      assert.equal(list[0].version,version);
      assert.deepEqual((await configure({ op:"threads", method:"get", id, version })).checkpoint, checkpoint);
      const { id: project } = await post("provision", { repo: "studio/demo", useAccounts: true }, 200, await ticket());
      const events = await post("activity", { workspace });
      assert(events.some(e => e.kind === "model" && e.subject === "openai"));
      assert(events.some(e => e.kind === "project" && e.subject === "studio/demo"));
      assert(!JSON.stringify(events).includes(draft.apiKey));
      const { versions } = await overview();
      const route = catalog.routes[0];
      const job = { workspace, project, requestId: randomUUID() };
      for (const move of [{ returnToDevice: true, idle: true }, { source: { id, version }, returnToDevice: true, idle: false }]) {
        await post("desktop/create", { workspace, project, requestId: randomUUID(), prompt: "Start", size: "small", move,
          consent: { model: route.pin, github: versions.github, weight: 1, setup: 0, copy: null, branch: "main" } }, 400);
      }
      await post("desktop/create", { ...job, agent: route.pin, model: route.model, prompt: "Start", size: "small",
        move: { source: { id, version }, returnToDevice: true, idle: true },
        consent: { model: route.pin, github: versions.github, weight: 1, setup: 0, copy: null, branch: "main" } }, 202);
      await f.worker.drain();
      const receipt = await post("desktop/receipt", job);
      assert.equal(receipt.status, 201, JSON.stringify(receipt));
      assert.deepEqual(transfers, [[checkpoint, true]]);
      assert.deepEqual(starts[0].slice(0, 3), ["codex", route.pin, route.model]);
      await configure({ op: "policy", revision: saved.revision, patch: { disabled: ["gpt-6.1-sol"] } });
      await post("desktop/create", { workspace, project, requestId: randomUUID(), agent: "codex", prompt: "Start", size: "small",
        consent: { model: versions.chatgpt, github: versions.github, weight: 1, setup: 0, copy: null, branch: "main" } }, 403);
      await configure({ op:"threads", method:"delete", id, version });
      assert.deepEqual(await configure({ op:"threads", method:"list" }), []);
      assert.equal((await overview()).claudeSubscriptions, false);
      await connect("claude_subscription", randomUUID(), null, 403);
      await connect("claude_subscription", token, null, 403);
      assert(!(await overview()).versions.claude_subscription);
      return;
    }
    await connect("claude_subscription", token, null, 400);
    const binding = randomUUID();
    await connect("claude_subscription", binding);
    const { id: project } = await post("provision", { repo: "studio/demo", useAccounts: true }, 200, await ticket());
    await post("provision", { repo: "studio/library", useAccounts: true }, 200, await ticket());
    const { versions, privateModels } = await overview();
    assert.equal(privateModels, true);
    assert(!versions.anthropic);
    const launch = async (agent, model, options = {}) => {
      const scope = { workspace, project, requestId: randomUUID() };
      const task = { ...scope, agent, prompt: "Count files", size: "small", ...options,
        consent: { model, github: versions.github, setup: 0, copy: null, weight: 1, branch: "main" } };
      await post("desktop/create", { ...task, model: agent === "codex" ? "opus" : "gpt-6.1-sol" }, 400);
      await post("desktop/create", { ...task, effort: "ultra", model: agent === "codex" ? "gpt-6-luna" : "opus" }, 400);
      const queued = await post("desktop/create", task, 202);
      assert.deepEqual(await post("desktop/create", task, 202), queued);
      await post("desktop/create", { ...task, effort: "medium" }, 409);
      const drain = f.worker.drain();
      if (agent === "claude_subscription") {
        for (let i = 0; i < 80; i++) {
          const receipt = await post("desktop/receipt", scope);
          if (receipt.state === "failed") break;
          if (receipt.login) {
            assert.equal(receipt.login.binding, binding);
            const envelope = publicEncrypt({ key: receipt.login.key, oaepHash: "sha256" }, Buffer.from(token)).toString("base64");
            await post("desktop/receipt", { ...scope, challenge: "wrong", envelope }, 400);
            await post("desktop/receipt", { ...scope, challenge: receipt.login.challenge, envelope });
            break;
          }
          await wait(100);
        }
      }
      await drain;
      const receipt = await post("desktop/receipt", scope);
      assert.equal(receipt.status, 201);
      assert(!receipt.login);
      assert.deepEqual(await post("desktop/create", task), receipt);
      await post("desktop/reply", { ...task, requestId: randomUUID(), id: receipt.taskId, effort: "high" }, 400);
      assert.deepEqual((await post("desktop/read", { workspace, project, id: receipt.taskId })).messages,
        [{ role: "assistant", text: "Ready" }]);
      return receipt.taskId;
    };
    const first = await launch("codex", versions.chatgpt);
    await launch("codex", versions.chatgpt, { model: "gpt-6-astra", effort: "ultra",
      checkouts: [{ repo: "studio/demo", branch: "main" }, { repo: "studio/library", branch: "main" }] });
    assert.match(readFileSync(join(home, "bx_onboarding1", ".codex/AGENTS.md"), "utf8"), /repos\/studio\/library/);
    await f.restart();
    await launch("claude_subscription", versions.claude_subscription, { model: "sonnet", effort: "xhigh" });
    assert.deepEqual(starts, [
      ["codex", "chatgpt", undefined, undefined],
      ["codex", "chatgpt", "gpt-6-astra", "ultra"],
      ["claude_code", "claude_subscription", "sonnet", "xhigh"],
    ]);
    for (const i of [0,1]) {
      const file = join(home, "bx_onboarding" + i, ".codex/auth.json");
      assert.equal(statSync(file).mode & 0o777, 0o600);
      assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), auth);
    }
    const root = join(home, "bx_onboarding2", ".carbon-claude");
    assert.equal(readFileSync(join(root, "login"), "utf8"), token);
    assert(!existsSync(join(root, "machine.pem")));
    assert.equal(statSync(join(root, "login")).mode & 0o777, 0o600);
    assert.deepEqual(await store.all("SELECT * FROM hosted_login_requests"), []);
    const visible = JSON.stringify([await overview(), seen]);
    for (const key of [gh, token, auth.tokens.access_token]) {
      assert(!visible.includes(key));
      for (const row of await store.all("SELECT ciphertext FROM provider_connections")) assert(!Buffer.from(row.ciphertext).includes(key));
    }
    const replacement = await connect("chatgpt", codex(), versions.chatgpt);
    await post("desktop/reply", { workspace, project, id: first, requestId: randomUUID(), agent: "codex",
      prompt: "Follow up", size: "small", consent: { model: replacement.version, github: versions.github,
        setup: 0, copy: null, weight: 1, branch: "main" } }, 409);
    await connect("chatgpt", null, versions.chatgpt, 409);
    await connect("chatgpt", null, (await overview()).versions.chatgpt);
    assert(!(await overview()).versions.chatgpt);
  });
}

test("an offline v7 migration adds the login tables and grants once",
  { skip: !process.env.CARBON_TEST_PG_SOCKET }, async t => {
    const f = await hostedFixture({ mail() {}, delivery: true, deferWorker: true });
    t.after(f.close);
    await f.owner.store.exec(`DROP TABLE hosted_login_requests, hosted_machine_logins;
      DROP POLICY setup_remove ON provider_connections;
      ALTER TABLE provider_connections DISABLE ROW LEVEL SECURITY`);
    await f.stop();
    const { workerSecret, dispatchSecret } = f.workerConfig;
    const { identitySecret } = f.apiConfig;
    const migration = { ...f.setupConfig, role: "migrate", databaseUrl: f.db(), workerSecret, dispatchSecret, identitySecret };
    for (const config of [migration, migration, f.setupConfig, f.apiConfig, f.workerConfig]) {
      const app = await deployment(config);
      await app.close();
    }
  });
