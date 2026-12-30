import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { publicEncrypt, randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { installCodex } from "./boat.mjs";
import { hostedFixture } from "./fixture-hosted.mjs";
import { codexFile, createGuestKey, enabledLogins, installFiles, installGuestLogin, optionalLogins, personalAgent, readLogin } from "./hostedLogins.mjs";
import { connections } from "./connections.mjs";
import { deployment } from "./splitDeployment.mjs";
import { proxy } from "./proxy.mjs";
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

const google = { "antigravity-oauth-token": JSON.stringify({ token: { access_token: secret(), refresh_token: secret() }, auth_method: "consumer" }) };
const devin = `windsurf_api_key = "${secret()}"\napi_server_url = "https://server.example.test"\n`;
const grokLogin = () => ({ refresh_token: secret(), client_id: randomUUID() });
const piKeys = { anthropic: "sk-ant-api03-" + secret(), xai: "xai-" + secret() };

test("agent sign-ins keep only what each agent needs", () => {
  const good = { grok_subscription: grokLogin(), antigravity: google, pi_keys: piKeys };
  for (const [name, value] of Object.entries(good)) assert.deepEqual(JSON.parse(readLogin(name, JSON.stringify(value))), value);
  assert.equal(readLogin("devin", devin), devin);
  for (const [name, value] of [
    ["grok_subscription", { ...grokLogin(), access_token: secret() }],
    ["grok_subscription", { refresh_token: "spaces are refused", client_id: randomUUID() }],
    ["antigravity", { "antigravity-oauth-token": '{"token":null}' }],
    ["antigravity", { ...google, "../.ssh/authorized_keys": "{}" }],
    ["antigravity", { "antigravity-unified": "{}" }],
    ["pi_keys", {}],
    // pi's Claude sign-in is Claude's to use and never leaves the Mac.
    ["pi_keys", { anthropic: "sk-ant-oat01-" + secret() }],
    ["pi_keys", { openai: "sk-ant-api03-" + secret() }],
    ["pi_keys", { ...piKeys, github: secret() }],
  ]) assert.equal(readLogin(name, JSON.stringify(value)), null, name + JSON.stringify(Object.keys(value)));
  for (const value of ["", "[]", "null", "windsurf_api_key = \"short\"", devin + "\0", devin + "x".repeat(20000)]) {
    for (const name of optionalLogins) assert.equal(readLogin(name, value), null);
  }
  assert.deepEqual(enabledLogins(), []);
  assert.deepEqual(enabledLogins("devin,pi_keys"), ["devin", "pi_keys"]);
  assert.throws(() => enabledLogins("devin,claude_subscription"));
  assert(personalAgent("pi", "grok_subscription") && !personalAgent("pi", "claude_subscription") && !personalAgent("grok", "pi_keys"));
});

test("sign-in files land privately and never through a link", t => {
  const home = mkdtempSync(join(tmpdir(), "files-test-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const install = files => {
    writeFileSync(join(home, ".source"), JSON.stringify(files));
    return execFileSync("python3", ["-I", "-c", installFiles, ".source"], { env: { HOME: home, PATH: process.env.PATH }, stdio: "pipe" });
  };
  const name = ".local/share/devin/credentials.toml";
  mkdirSync(join(home, ".local"));
  chmodSync(join(home, ".local"), 0o755);
  install({ [name]: "old" });
  install({ [name]: devin });
  assert.equal(readFileSync(join(home, name), "utf8"), devin);
  assert.equal(statSync(join(home, name)).mode & 0o777, 0o600);
  assert.equal(statSync(join(home, ".local")).mode & 0o777, 0o755);
  mkdirSync(join(home, "elsewhere"));
  symlinkSync(join(home, "elsewhere"), join(home, ".gemini"));
  assert.throws(() => install({ ".gemini/token": "x" }));
  assert(!existsSync(join(home, "elsewhere/token")) && !existsSync(join(home, ".source")));
});

test("agent launches hold no key, and pi and Grok reach Carbon for theirs", async t => {
  for (const [harness, modelProvider] of [["grok","grok_subscription"],["pi","pi_keys"],["pi","grok_subscription"],
    ["acp:antigravity-acp","antigravity"],["acp:devin","devin"]]) {
    const { install, launch } = runtime({ harness, modelProvider });
    assert.doesNotMatch(launch, /XAI_API_KEY|ANTHROPIC_API_KEY|OPENAI_API_KEY/);
    for (const script of [install, launch]) execFileSync("sh", ["-n"], { input: script });
  }
  assert.match(runtime({ harness: "pi", modelProvider: "pi_keys", keys: ["xai"] }).launch, /{"providers":{"xai":{"baseUrl":"http:\/\/127.0.0.1:7412\/xai\/v1"/);
  const sent = [];
  const gateway = await proxy(async () => JSON.stringify(piKeys), now() + 60, async (url, { headers }) => {
    sent.push([url, headers["x-api-key"] ?? headers.authorization]);
    return new Response("{}");
  }, ["anthropic", "openai", "xai"], null, undefined, false, undefined);
  t.after(gateway.close);
  const call = async (path, model, headers) => (await fetch(`http://127.0.0.1:${gateway.port}${path}`, { method: "POST",
    headers: headers ?? { authorization: "Bearer " + gateway.token }, body: JSON.stringify({ model }) })).status;
  assert.equal(await call("/anthropic/v1/messages", "claude-opus-5-6", { "x-api-key": gateway.token }), 200);
  assert.equal(await call("/xai/v1/responses", "grok-4.7"), 200);
  assert.equal(await call("/openai/v1/responses", "gpt-6.1-sol"), 403);
  assert.equal(await call("/xai/v1/responses", "grok-4.7", { "x-api-key": gateway.token }), 403);
  for (const path of ["/v1/responses", "/github/user", "/xai/v1/files", "/constructor/v1/responses"]) assert.equal(await call(path, "x"), 403);
  assert.deepEqual(sent, [["https://api.anthropic.com/v1/messages", piKeys.anthropic], ["https://api.x.ai/v1/responses", "Bearer " + piKeys.xai]]);
  assert.equal((await fetch(`http://127.0.0.1:${gateway.port}/agent-login`, { headers: { authorization: "Bearer " + gateway.token } })).status, 403);
});

test("pi says why a provider refused, and never repeats the key", async t => {
  const refuse = async () => Response.json({ error: "No credits left for " + piKeys.xai }, { status: 403 });
  const ask = async (provider, path, saved) => {
    const gateway = await proxy(async () => saved, now() + 60, refuse, provider, null, undefined, false, undefined);
    t.after(gateway.close);
    const answer = await fetch(`http://127.0.0.1:${gateway.port}${path}`, { method: "POST",
      headers: { authorization: "Bearer " + gateway.token }, body: JSON.stringify({ model: "grok-4.7" }) });
    return [answer.status, await answer.text()];
  };
  assert.deepEqual(await ask(["xai"], "/xai/v1/responses", JSON.stringify(piKeys)), [403, '{"error":"No credits left for [key]"}']);
  assert.deepEqual(await ask("xai", "/v1/responses", piKeys.xai), [403, "Provider request failed."]);
});

test("agent sign-ins are saved, renewed, used by private threads and removed", { skip: !process.env.CARBON_TEST_PG_SOCKET }, async t => {
  const home = mkdtempSync(join(tmpdir(), "agent-login-test-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  let code, session;
  const starts = [], renewals = [];
  const f = await hostedFixture({ agentLogins: ["grok_subscription", "antigravity", "devin", "pi_keys"], mail: data => { code = data.code; }, deferWorker: true,
    createGuest: async () => ({
      async start(m) {
        starts.push([m.harness, m.modelProvider, m.model, m.effort]);
        return randomUUID();
      },
      async chat(m) { return { session: m.session, messages: [], working: false, tasks: [], asks: [], queued: [] }; },
      async taskSignals() { return { events: [], cursor: null }; },
      async pulse() { return { working: false, waiting: false, queued: [] }; },
      async close() {},
    }) });
  t.after(f.close);
  const { store } = f.owner;
  f.transport.renewLogin = async (url, { body }) => {
    assert.equal(url, "https://auth.x.ai/oauth2/token");
    renewals.push(body.get("refresh_token"));
    return Response.json({ access_token: "access-" + secret(), refresh_token: "next-" + secret(), expires_in: 3600 });
  };
  const original = f.transport.boat;
  f.transport.boat = async (op, ...args) => {
    const root = join(home, args[op === "files" ? 1 : 0]);
    if (op === "files" && args[3].includes(".carbon-login-")) {
      mkdirSync(root, { recursive: true });
      copyFileSync(args[2], join(root, basename(args[3])));
    }
    if (op === "exec" && args.includes(installFiles)) {
      return JSON.stringify({ stdout: execFileSync("python3", args.slice(args.indexOf("python3") + 1),
        { encoding: "utf8", env: { HOME: root, PATH: process.env.PATH } }) });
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
  const { user: { id: owner }, agentLogins } = await post("overview", {});
  assert.deepEqual(agentLogins, ["grok_subscription", "antigravity", "devin", "pi_keys"]);
  const ticket = async () => (await post("onboarding/setup", { workspace })).ticket;
  const connect = async (connection, value, previous = null, status = 200) =>
    post("provision", { connection, value, previous, workspace, owner }, status, await ticket());
  await connect("github", secret());
  const grok = grokLogin();
  await connect("grok_subscription", JSON.stringify({ ...grok, access_token: secret() }), null, 400);
  await connect("grok_subscription", JSON.stringify(grok));
  await connect("antigravity", JSON.stringify(google));
  await connect("devin", devin);
  await connect("pi_keys", JSON.stringify({ xai: "xai-" + secret() + "-rejected" }), null, 400);
  await connect("pi_keys", JSON.stringify(piKeys));
  const { id: project } = await post("provision", { repo: "studio/demo", useAccounts: true }, 200, await ticket());
  const { versions } = await post("overview", {});
  const task = (agent, model, options = {}) => ({ workspace, project, requestId: randomUUID(), agent, prompt: "Count files", size: "small", ...options,
    consent: { model, github: versions.github, setup: 0, copy: null, weight: 1, branch: "main" } });
  const launch = async (...args) => {
    const data = task(...args);
    // This plan runs two machines at once and starts three a minute, and there are more agents than that.
    await store.run("UPDATE machines SET state='stopped'");
    await store.run("UPDATE usage SET started=started-60");
    await post("desktop/create", data, 202);
    await f.worker.drain();
    const receipt = await post("desktop/receipt", { workspace, project, requestId: data.requestId });
    assert.equal(receipt.status, 201, JSON.stringify([data.agent, receipt]));
    return receipt.taskId;
  };
  await post("desktop/create", task("devin", versions.antigravity), 409);
  await post("desktop/create", task("devin", versions.devin, { effort: "high" }), 400);
  await post("desktop/create", task("grok", versions.grok_subscription, { model: "grok 4" }), 400);
  await post("desktop/create", task("constructor", versions.devin), 400);
  await launch("grok", versions.grok_subscription, { model: "grok-4.7", effort: "xhigh" });
  await launch("pi_grok", versions.grok_subscription, { model: "xai/grok-4.7" });
  await launch("pi", versions.pi_keys, { model: "anthropic/claude-opus-5-6", effort: "high" });
  await launch("antigravity", versions.antigravity);
  await launch("devin", versions.devin);
  assert.deepEqual(starts, [
    ["grok", "grok_subscription", "grok-4.7", "xhigh"],
    ["pi", "grok_subscription", "xai/grok-4.7", undefined],
    ["pi", "pi_keys", "anthropic/claude-opus-5-6", "high"],
    ["acp:antigravity-acp", "antigravity", undefined, undefined],
    ["acp:devin", "devin", undefined, undefined],
  ]);
  // No key saved for this model's provider, so no machine is made for it.
  const unserved = task("pi", versions.pi_keys, { model: "openai/gpt-6.1-sol" });
  await store.run("UPDATE machines SET state='stopped'");
  await store.run("UPDATE usage SET started=started-60");
  await post("desktop/create", unserved, 202);
  await f.worker.drain();
  assert.equal((await post("desktop/receipt", { workspace, project, requestId: unserved.requestId })).status, 424);
  assert.equal(starts.length, 5);
  // One renewal serves both threads, and its replacement token is what the next renewal sends.
  assert.deepEqual(renewals, [grok.refresh_token]);
  const antigravity = join(home, "bx_onboarding3/.gemini/antigravity-cli/antigravity-oauth-token");
  assert.equal(readFileSync(antigravity, "utf8"), google["antigravity-oauth-token"]);
  assert.equal(readFileSync(join(home, "bx_onboarding4/.local/share/devin/credentials.toml"), "utf8"), devin);
  for (const i of [0, 1, 2]) assert(!existsSync(join(home, "bx_onboarding" + i)));
  const [saved] = await store.all("SELECT * FROM agent_tokens");
  assert.equal(saved.version, versions.grok_subscription);
  assert(!JSON.stringify([saved, await post("overview", {})]).includes(grok.refresh_token));
  await connect("grok_subscription", null, versions.antigravity, 409);
  await connect("grok_subscription", null, versions.grok_subscription);
  assert.deepEqual(await store.all("SELECT * FROM agent_tokens"), []);
  await post("desktop/create", task("grok", versions.grok_subscription), 409);
  // Switched off for the whole service, a saved sign-in can be taken off and not put back.
  f.setupConfig.agentLogins.splice(0);
  await store.run("DELETE FROM split_setup_tickets");
  await connect("devin", devin, versions.devin, 403);
  await connect("devin", null, versions.devin);
  assert.equal((await post("overview", {})).versions.devin, undefined);
});

test("a Grok sign-in renews once, keeps its newest token and survives a failed renewal",
  { skip: !process.env.CARBON_TEST_PG_SOCKET }, async t => {
    const f = await hostedFixture({ mail() {}, deferWorker: true });
    t.after(f.close);
    const { store } = f.owner;
    await store.run(`INSERT INTO "user"(id,name,email,"emailVerified","createdAt","updatedAt") VALUES('sam','Sam','sam@example.test',true,now(),now())`);
    const key = secret(), sent = [];
    let answer = () => ({ access_token: "a".repeat(20), refresh_token: "second-refresh-token", expires_in: 700 });
    const models = await connections(store, key, async (_, { body }) => {
      sent.push(body.get("refresh_token"));
      const data = answer();
      return data ? Response.json(data) : new Response("no", { status: 500 });
    });
    const login = grokLogin();
    const version = await models.save("sam", "grok_subscription", JSON.stringify(login), undefined, true);
    const read = async () => JSON.parse(await models.read("sam", "grok_subscription", version));
    const [first, same] = await Promise.all([read(), read()]);
    assert.deepEqual(first, same);
    assert.deepEqual([first.access_token, first.issuer], ["a".repeat(20), "https://auth.x.ai"]);
    assert(first.expires_in > 690);
    assert.deepEqual(sent, [login.refresh_token]);
    assert.equal(await models.read("sam", "grok_subscription", "0".repeat(24)), null);
    // Close to its end, a token is renewed with the replacement xAI gave, and a missing replacement keeps the old one.
    answer = () => ({ access_token: "b".repeat(20), expires_in: 300 });
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 200_000 });
    assert.equal((await read()).access_token, "b".repeat(20));
    answer = () => null;
    assert.equal((await read()).access_token, "b".repeat(20));
    t.mock.timers.setTime(Date.now() + 290_000);
    assert.equal(await models.read("sam", "grok_subscription", version), null);
    assert.deepEqual(sent, [login.refresh_token, "second-refresh-token", "second-refresh-token", "second-refresh-token"]);
    // A renewal still in flight when the sign-in is replaced leaves the new one's token alone.
    let release;
    const slow = new Promise(resolve => { release = resolve; });
    const late = (await connections(store, key, async () => {
      await slow;
      return Response.json({ access_token: "c".repeat(20), refresh_token: "late-refresh-token", expires_in: 3600 });
    })).read("sam", "grok_subscription", version);
    await wait(100);
    await models.remove("sam", "grok_subscription");
    const replaced = await models.save("sam", "grok_subscription", JSON.stringify(grokLogin()), undefined, true);
    answer = () => ({ access_token: "d".repeat(20), refresh_token: "third-refresh-token", expires_in: 3600 });
    await models.read("sam", "grok_subscription", replaced);
    release();
    assert.equal(await late, null);
    assert.equal((await store.one("SELECT version FROM agent_tokens")).version, replaced);
    // A deployment that no longer offers it reads it as not connected.
    const off = await connections(store, key, undefined, []);
    assert.equal(await off.read("sam", "grok_subscription", replaced), null);
    assert.deepEqual(await off.versions("sam"), {});
  });

test("an offline v7 migration adds the login tables and grants once",
  { skip: !process.env.CARBON_TEST_PG_SOCKET }, async t => {
    const f = await hostedFixture({ mail() {}, delivery: true, deferWorker: true });
    t.after(f.close);
    await f.owner.store.exec(`DROP TABLE hosted_login_requests, hosted_machine_logins, agent_tokens;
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
