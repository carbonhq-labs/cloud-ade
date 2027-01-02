// Run from apps/desktop after building carbon-serve with --features serve.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { once } from "node:events";

const home = mkdtempSync("/tmp/carbon-atom-");
const repo = join(home, "repo");
const path = name => join(home, name);
const bin = resolve("src-tauri/target/debug/carbon-serve");
const env = { ...process.env, CARBON_HOME: home, HOME: home, CLAUDE_CONFIG_DIR: path("claude"),
  CARBON_NO_ANALYTICS: "1", PATH: path("bin") + ":/usr/bin:/bin" };
delete env.CARBON_ENDPOINT;
delete env.CARBON_SESSION_ID;
let server, remote, ws, log = "";
async function wait(read) {
  for (let i = 0; i < 400; i++) {
    try { const result = await read(); if (result) return result; } catch (e) { if (e.code !== "ENOENT") throw e; }
    await sleep(75);
  }
  throw Error("Timed out waiting for " + read + "\n" + log.slice(-1300));
}
async function request(args) {
  const socket = createConnection(path("carbon.sock"));
  await once(socket, "connect");
  socket.write(JSON.stringify({ v: 19, ...args }) + "\n");
  let text = "";
  for await (const chunk of socket) text += chunk;
  const reply = JSON.parse(text);
  return reply.response ?? reply;
}
let next = 0;
async function call(cmd, args = {}) {
  const id = ++next;
  return new Promise((resolve, reject) => {
    const reply = event => {
      const frame = JSON.parse(event.data);
      if (frame.id !== id) return;
      ws.removeEventListener("message", reply);
      if ("err" in frame) reject(Error(JSON.stringify(frame.err)));
      else resolve(frame.ok);
    };
    ws.addEventListener("message", reply);
    ws.send(JSON.stringify({ id, cmd, args }));
  });
}
async function start() {
  server = spawn(bin, ["--port", "0"], { env, detached: true });
  server.stderr.on("data", data => { log += data; });
  const port = await wait(() => readFileSync(path("serve-port"), "utf8").trim().split(/\s/)[0]);
  ws = new WebSocket("ws://127.0.0.1:" + port);
  await once(ws, "open");
  const hello = once(ws, "message");
  ws.send(JSON.stringify({ v: 1, token: readFileSync(path("serve-token"), "utf8").trim() }));
  assert.ok(JSON.parse((await hello)[0].data).v);
}
async function stop() {
  ws?.close();
  if (server?.exitCode === null && !server.signalCode) {
    const exit = once(server, "exit");
    process.kill(-server.pid, "SIGKILL");
    await exit;
  }
}
try {
  for (const dir of ["bin", "repo", "claude/projects/fixture"]) mkdirSync(path(dir), { recursive: true });
  const fixture = readFileSync("scripts/fixtures/task-claude.py", "utf8");
  writeFileSync(path("bin/claude"), `#!/usr/bin/python3
import sys, pathlib, os, json
if sys.argv[1:3] == ["auth", "status"]:
    print(json.dumps({"loggedIn": True, "authMethod": "apiKey" if (pathlib.Path(os.environ["HOME"]) / "paid").exists() else "claude.ai"}))
    sys.exit()
if "--append-system-prompt" in sys.argv:
    session = sys.argv[sys.argv.index("--session-id" if "--session-id" in sys.argv else "--resume") + 1]
    (pathlib.Path(os.environ["HOME"]) / ("prompt-" + session)).write_text(sys.argv[sys.argv.index("--append-system-prompt") + 1])
` + fixture, { mode: 0o755 });
  for (const name of ["codex", "grok", "gh"]) writeFileSync(path("bin/" + name), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const git = (...args) => execFileSync("git", args, { cwd: repo, env });
  git("init", "-q");
  git("-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "test", "--allow-empty");
  await start();
  await call("atom_create", { name: "Scout", harness: "claude_code", model: "sonnet" });
  const [atom] = (await call("atom_list")).atoms;
  const { id, sessionId: owner } = atom;
  const coordinator = readFileSync("src-tauri/src/atoms/system_prompt.md", "utf8");
  const worker = readFileSync("src-tauri/src/harness/claude_code/system_prompt.md", "utf8");
  const prompt = (session, dir = home) => readFileSync(join(dir, "prompt-" + session), "utf8");
  assert.equal(await wait(() => prompt(owner)), coordinator);
  assert.notEqual(worker, coordinator);
  const guide = path("atoms/" + id + "/ATOM.md");
  assert.match(readFileSync(guide, "utf8"), /Scout/);
  const rules = { ...atom.rules, limit: 1, standing: "Report failures", instructions: "Keep work isolated" };
  await call("atom_save_rules", { id, rules, expected: atom.rules });
  await assert.rejects(call("atom_save_rules", { id, rules, expected: atom.rules }), /changed elsewhere/);
  const queue = () => call("atom_queue", { owner });
  const create = (requestId, prompt) => request({ cmd: "create_session", parentSessionId: owner, requestId,
    projectPath: repo, prompt, title: prompt, model: "sonnet", harness: "claude_code", task: { awaited: false } });
  const first = await create("first", "TASK_HOLD");
  assert.equal(first.status, "task", JSON.stringify(first));
  assert.equal(await wait(() => prompt(first.task.childSessionId)), worker);
  assert.equal((await create("first", "TASK_HOLD")).task.taskId, first.task.taskId);
  assert.equal((await create("second", "Second task")).status, "atom_queued");
  assert.equal((await queue()).pending.length, 1);
  assert.equal((await create("second", "Different task")).status, "error");
  await assert.rejects(call("atom_reset", { id }), /queued threads/);
  assert.equal((await call("atom_list")).atoms[0].pending.queued, 1);
  writeFileSync(path("finish-" + first.task.childSessionId), "");
  await wait(async () => !(await queue()).pending.length);
  const messages = () => readFileSync(path("received.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line).text);
  await wait(() => messages().some(text => text.includes("Second task")));
  assert.equal(messages().filter(text => text.includes("Second task") && text.includes("Keep work isolated")).length, 1);
  await wait(() => messages().some(text => text.includes("Delegated task " + first.task.taskId) && text.includes("Report failures")));
  assert.ok(!messages().some(text => text.includes("Second task") && text.includes("Report failures")));
  writeFileSync(path("paid"), "");
  await create("third", "Paid task");
  const job = await wait(async () => (await queue()).pending.find(j => j.approval));
  assert.ok(!messages().some(text => text.includes("Paid task")));
  assert.equal((await call("atom_list")).atoms[0].pending.blocked, 1);
  await stop();
  writeFileSync(guide, "Outdated guide");
  rmSync(path("prompt-" + owner));
  rmSync(path("serve-port"), { force: true });
  await start();
  await wait(() => readFileSync(guide, "utf8").includes("Scout"));
  assert.deepEqual((await call("atom_list")).atoms[0].rules, rules);
  assert.equal((await queue()).pending.length, 1);
  await assert.rejects(call("atom_decide", { owner, id: job.id, action: "approve", route: { ...job.route, account: "changed" } }));
  await call("atom_decide", { owner, id: job.id, action: "approve", route: job.route });
  await wait(() => messages().some(text => text.includes("Paid task")));
  assert.equal(await wait(() => prompt(owner)), coordinator);
  assert.equal(messages().filter(text => text.includes("Paid task")).length, 1);
  await create("wait", "Hold until reset");
  const waiting = await wait(async () => (await queue()).pending.find(j => j.id === "wait" && j.approval));
  await call("atom_decide", { owner, id: "wait", action: "wait", route: waiting.route });
  await assert.rejects(call("atom_decide", { owner, id: "wait", action: "approve", route: job.route }));
  await call("atom_decide", { owner, id: "wait", action: "cancel" });
  assert.equal((await queue()).pending.length, 0);
  assert.ok(!messages().some(text => text.includes("Hold until reset")));
  const far = path("far");
  const checkout = join(far, "checkout");
  mkdirSync(join(far, "claude/projects/fixture"), { recursive: true });
  git("remote", "add", "origin", "https://github.com/example/atom-fixture.git");
  execFileSync("git", ["clone", "-q", repo, checkout], { env });
  execFileSync("git", ["remote", "set-url", "origin", "https://github.com/example/atom-fixture.git"], { env, cwd: checkout });
  writeFileSync(join(far, "projects.json"), JSON.stringify([{ name: "fixture", path: checkout, lastSelected: new Date().toISOString() }]));
  remote = spawn(bin, ["--port", "0"], { env: { ...env, HOME: far, CARBON_HOME: far, CLAUDE_CONFIG_DIR: join(far, "claude") }, detached: true });
  remote.stderr.on("data", data => { log += data; });
  const port = await wait(() => readFileSync(join(far, "serve-port"), "utf8").trim().split(/\s/)[0]);
  const token = readFileSync(join(far, "serve-token"), "utf8").trim();
  const added = await request({ cmd: "add_server", name: "Far", address: "ws://127.0.0.1:" + port, token });
  assert.notEqual(added.status, "error", JSON.stringify(added));
  await call("atom_save_rules", { id, expected: rules, rules: { ...rules, machine: "home" } });
  await create("fourth", "Run remotely");
  const pinned = await wait(async () => (await queue()).pending.find(j => j.id === "fourth" && j.approval));
  assert.equal(pinned.route.machine, "home");
  await assert.rejects(call("atom_decide", { owner, id: pinned.id, action: "reroute", route: pinned.route, machine: "missing" }));
  await call("atom_decide", { owner, id: pinned.id, action: "reroute", route: pinned.route, machine: null });
  await assert.rejects(call("atom_decide", { owner, id: pinned.id, action: "approve", route: pinned.route }));
  await call("atom_save_rules", { id, expected: { ...rules, machine: "home" }, rules });
  const farMessages = () => readFileSync(join(far, "received.jsonl"), "utf8");
  await wait(() => farMessages().includes("Run remotely"));
  assert.ok(!messages().some(text => text.includes("Run remotely")));
  assert.ok(farMessages().includes("Keep work isolated"));
  const replay = await create("fourth", "Run remotely");
  assert.equal(replay.status, "task", JSON.stringify(replay));
  assert.equal(await wait(() => prompt(replay.task.childSessionId, far)), worker);
  assert.equal(farMessages().match(/Run remotely/g).length, 1);
  const automatic = await request({ cmd: "create_session", parentSessionId: owner, requestId: "auto",
    projectPath: repo, prompt: "Automatic route", task: { awaited: false } });
  assert.notEqual(automatic.status, "error", JSON.stringify(automatic));
  await wait(() => farMessages().includes("Automatic route"));
  assert.ok(!messages().some(text => text.includes("Automatic route")));
  console.log("Passed Atom rules, concurrency, receipt replay, restart, paid approval, wait, cancel and remote subscription routing");
} catch (error) {
  console.error(log.slice(-1600));
  throw error;
} finally {
  if (remote?.exitCode === null && !remote.signalCode) {
    const exit = once(remote, "exit");
    process.kill(-remote.pid, "SIGKILL");
    await exit;
  }
  await stop();
  rmSync(home, { recursive: true, force: true });
}
