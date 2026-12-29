import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { ownWorktree } from "./carbon.mjs";
import { installGithub } from "./githubGuest.mjs";
import { proxy } from "./proxy.mjs";
import { now, secret } from "./store.mjs";

test("git and gh use the owner's saved login, which is never written down and stops with the connection", async t => {
  const home = mkdtempSync(join(tmpdir(), "github-guest-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const login = secret();
  let connected = true;
  const gateway = await proxy(null, now() + 60, undefined, null, null, undefined, false, async () => connected ? login : null);
  t.after(() => gateway.close());
  writeFileSync(join(home, ".carbon-gateway"), gateway.token);
  const tools = join(home, "it's tools");
  mkdirSync(tools);
  writeFileSync(join(tools, "gh"), `#!/bin/sh\nif test "$1" = api; then echo '{"id":7,"login":"sam","name":"Sam Doe"}'; else printf %s "$GH_TOKEN"; fi`, { mode: 0o755 });
  const env = { HOME: home, PATH: tools + ":" + process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
  const run = async (bin, ...args) => (await promisify(execFile)(bin, args, { env })).stdout.trim();
  const script = installGithub.replaceAll("127.0.0.1:7412", "127.0.0.1:" + gateway.port).replace("--retry 3 --retry-all-errors", "");
  for (let i = 0; i < 2; i++) await run("python3", "-I", "-c", script);

  const fill = () => run("sh", "-c", "printf 'protocol=https\\nhost=github.com\\n\\n' | git credential fill");
  assert.match(await fill(), new RegExp(`username=x-access-token\\npassword=${login}`));
  assert.equal(await run(join(home, ".local/bin/gh"), "auth"), login);
  assert.equal(await run("git", "config", "--global", "user.email"), "7+sam@users.noreply.github.com");
  assert.equal(await run("git", "config", "--global", "user.name"), "Sam Doe");
  for (const file of readdirSync(home, { recursive: true }).map(f => join(home, f)).filter(f => statSync(f).isFile())) {
    assert(!readFileSync(file, "utf8").includes(login), file);
  }

  const ask = token => fetch(`http://127.0.0.1:${gateway.port}/github-login`, { headers: { authorization: "Bearer " + token } });
  assert.equal((await ask("wrong")).status, 403);
  connected = false;
  assert.equal((await ask(gateway.token)).status, 403);
  await assert.rejects(fill());
  assert.equal(await run(join(home, ".local/bin/gh"), "auth"), "");
});

test("a machine with no login offered has nothing to ask for", async t => {
  const gateway = await proxy(null, now() + 60);
  t.after(() => gateway.close());
  const answer = await fetch(`http://127.0.0.1:${gateway.port}/github-login`, { headers: { authorization: "Bearer " + gateway.token } });
  assert.equal(answer.status, 403);
});

test("a thread gets a worktree unless its project already runs something in the project folder", () => {
  const thread = (repository, more) => ownWorktree({ kind: "task", config: { repositories: [repository] }, ...more });
  assert(thread({ repo: "a/b" }));
  assert(thread({ repo: "a/b", scripts: { initialize: "" }, startup: [] }));
  assert(!thread({ repo: "a/b", scripts: { initialize: "make" } }));
  assert(!thread({ repo: "a/b", startup: [{ command: "make dev" }] }));
  assert(!thread({ repo: "a/b" }, { transfer: {} }));
  assert(!thread({ repo: "a/b" }, { kind: "atom" }));
  assert(!ownWorktree({ kind: "task" }));
});
