import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { hostedFixture } from "./fixture-hosted.mjs";
import { secret } from "./store.mjs";

test("private task checkouts are scoped, rechecked at dispatch, and isolated from secondary setup",
  { skip: !process.env.CARBON_TEST_PG_SOCKET }, async t => {
    let code, session, port, gateway;
    const direct = [], clones = [], requests = [], starts = [];
    const github = secret();
    const f = await hostedFixture({ workflows: true, delivery: true, mail: data => { code = data.code; }, deferWorker: true,
      createGuest: async () => ({
        async start(m) { starts.push(m); return randomUUID(); },
        async chat(m) { return { session: m.session, messages: [], working: false, tasks: [], asks: [], queued: [] }; },
        async taskSignals() { return { events: [], cursor: null }; },
        async pulse() { return { working: false, waiting: false, queued: [] }; },
        async close() {},
      }) });
    t.after(f.close);
    const { store } = f.owner;
    const { boat, openTunnel } = f.transport;
    f.transport.openTunnel = (vm, remote, local, reverse) => {
      if (reverse) port = local;
      return openTunnel(vm, remote, local, reverse);
    };
    f.transport.forward = async (url, init) => {
      if (url.startsWith("https://api.github.com/")) return Response.json({ private: true });
      requests.push(url);
      assert.equal(init.redirect, "error");
      assert(init.headers.authorization === "Basic " + Buffer.from("x-access-token:" + github).toString("base64"));
      return new Response("refs");
    };
    f.transport.boat = async (op, ...args) => {
      if (op === "files" && args[3].endsWith("/data")) gateway = await readFile(args[2], "utf8");
      if (op === "exec" && args.some(arg => arg.includes("git remote set-url"))) {
        const [repo, branch, , path] = args.slice(args.indexOf("carbon") + 1);
        if (args.at(-1) === "direct") {
          direct.push({ repo, branch, path });
          throw Error("GitHub turned this address away");
        }
        clones.push({ repo, branch, path });
        assert(!gateway.includes(github));
        const response = await fetch(`http://127.0.0.1:${port}/repo.git/info/refs?service=git-upload-pack`,
          { headers: { authorization: "Bearer " + gateway } });
        assert.equal(await response.text(), "refs");
        return JSON.stringify({ stdout: `refs/heads/${branch}\n${"a".repeat(40)}` });
      }
      return boat(op, ...args);
    };
    await f.restart();
    async function post(path, body, expected = 200, bearer = session) {
      const response = await fetch((path === "provision" ? f.setup : f.api) + "/" + path, {
        method: "POST", headers: { Origin: "tauri://localhost", "Content-Type": "application/json",
          ...bearer && { Authorization: "Bearer " + bearer } }, body: JSON.stringify(body) });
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
    const connect = async data => post("provision", data, 200, (await post("onboarding/setup", { workspace })).ticket);
    const { id: project } = await connect({ repo: "studio/demo", github, anthropic: "sk-ant-api-" + secret() });
    const { id: extra } = await connect({ repo: "studio/library", useAccounts: true, initialize: "false", variables: { SECONDARY: secret() } });
    const { versions, privateCheckouts } = await post("overview", {});
    assert.equal(privateCheckouts, true);
    const scope = { project, workspace };
    const task = { ...scope, size: "small", prompt: "Check both repositories", requestId: randomUUID(),
      consent: { model: versions.anthropic, github: versions.github, setup: 0, copy: null, weight: 1, branch: "main" } };
    const primary = { repo: "studio/demo", branch: "feature/one" };
    const secondary = { repo: "studio/library", branch: "stable" };
    const checkouts = [primary, secondary];
    for (const invalid of [null, [], [null], [secondary], [primary, primary], [primary, { ...primary, repo: "Studio/Demo" }],
      Array(6).fill(primary), [{ ...primary, scripts: {} }], ...["", "HEAD", "-foo", "a..b", "x.lock", "x/../y", "x;pwd", 42]
        .map(branch => [{ ...primary, branch }])]) {
      await post("desktop/create", { ...task, checkouts: invalid }, 400);
    }
    await post("desktop/create", { ...task, checkouts, kind: "atom" }, 400);
    await post("desktop/create", { ...task, checkouts: [primary, { repo: "other/hidden", branch: "main" }] }, 403);
    await post("desktop/create", { ...task, checkouts }, 202);
    await store.run("UPDATE project_details SET archived=1 WHERE project=?", extra);
    await post("desktop/create", { ...task, checkouts }, 403);
    await f.worker.drain();
    const receipt = () => post("desktop/receipt", { ...scope, requestId: task.requestId });
    assert.equal((await receipt()).state, "failed");
    assert.deepEqual(clones, []);
    await store.run("UPDATE project_details SET archived=0 WHERE project=?", extra);
    task.requestId = randomUUID();
    const queued = await post("desktop/create", { ...task, checkouts }, 202);
    assert.deepEqual(await post("desktop/create", { ...task, checkouts }, 202), queued);
    await post("desktop/create", { ...task, checkouts: [primary] }, 409);
    await post("desktop/create", { ...task, checkouts: [primary, { ...secondary, branch: "next" }] }, 409);
    await f.worker.drain();
    const result = await receipt();
    assert.equal(result.status, 201);
    assert.deepEqual(clones, [{ ...primary, path: "project" }, { ...secondary, path: "repos/studio/library" }]);
    assert.deepEqual(direct, clones);
    assert.deepEqual(requests, checkouts.map(c => `https://github.com/${c.repo}.git/info/refs?service=git-upload-pack`));
    assert.equal(starts.length, 1);
    assert.equal(starts[0].branch, primary.branch);
    assert.equal(starts[0].prompt, task.prompt);
    assert.deepEqual(starts[0].config.variables, {});
    assert.deepEqual(starts[0].config.repositories[1].scripts, {});
    assert.equal((await post("overview", {})).workspaces[0].projects.find(p => p.id === project).branch, "main");
    await post("desktop/reply", { ...task, requestId: randomUUID(), id: result.taskId, checkouts }, 400);
    const requestId = randomUUID();
    await post("workflows/submit", { workspace, requestId, action: "teamGrant", data: { id: result.taskId,
      email: "guest@example.test", size: "small", weight: 1, confirm: true, accessRevision: 0 } }, 202);
    await f.worker.drain();
    assert.equal((await post("workflows/receipt", { workspace, requestId })).status, 403);
    assert.deepEqual(await store.all("SELECT * FROM hosted_handoffs"), []);
  });
