// Runs commands on generated canvases of up to 110 MB through the real CLI and `carbon-serve` (#163), with
// Chromium working, broken and missing:
//
//   CANVAS_TEST_CHROMIUM=~/.carbon/chromium node scripts/verify-canvas-large.mjs
//
// CANVAS_TEST_CLI and CANVAS_TEST_SERVER name other builds; only release timings mean anything.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { access, chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { newLayer } from "../src/components/canvases/model.js";

const at = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const cli = process.env.CANVAS_TEST_CLI ?? at("../../cli/target/debug/carbon");
const server = process.env.CANVAS_TEST_SERVER ?? at("../src-tauri/target/debug/carbon-serve");
const chromium = process.env.CANVAS_TEST_CHROMIUM;
assert.ok(chromium, "Set CANVAS_TEST_CHROMIUM to a home's chromium directory");
await Promise.all([access(cli), access(server), access(chromium)]);

const text = (layers) => JSON.stringify({ version: 1, elements: layers }, null, 2) + "\n";
const perLayer = text([newLayer("Rectangle", "page-1"), newLayer("Rectangle", "page-1")]).length
  - text([newLayer("Rectangle", "page-1")]).length;
const canvas = (megabytes) => text(Array.from({ length: megabytes * 1e6 / perLayer }, (_, i) => (
  { ...newLayer("Rectangle", "page-1"), id: "layer-" + i, parent: null, x: i, y: 0 })));

/** One image fill of `megabytes` on each of `count` layers. */
const photos = (count, megabytes) => text(Array.from({ length: count }, (_, i) => {
  const layer = { ...newLayer("Rectangle", "page-1"), id: "layer-" + i, parent: null, x: i, y: 0 };
  layer.effects[0].fields.image = "data:image/png;base64," + "iVBORw0K".repeat(megabytes * 1e6 / 8);
  return layer;
}));

/** Runs `check` against a server whose home holds the canvases and whatever `prepare` puts there. */
async function withServer(prepare, check) {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), "canvas-large-")));
  const project = path.join(home, "project");
  await mkdir(path.join(project, "canvases"), { recursive: true });
  await prepare(home, project);
  const env = {
    ...process.env, CARBON_HOME: home, CARBON_ENDPOINT: path.join(home, "carbon.sock"),
    CARBON_NO_ANALYTICS: "1", CARBON_SESSION_ID: "canvas-large-test",
  };
  const child = spawn(server, ["--port", "0"], { env, stdio: "ignore" });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const run = (name, args, expected) => {
    const started = performance.now();
    const result = spawnSync(cli, ["canvas", "--project", project, "--canvas", name, ...args],
      { env, encoding: "utf8", timeout: 135_000, maxBuffer: 1 << 30 });
    if (result.error) throw result.error;
    console.log(`${String(Math.round(performance.now() - started)).padStart(6)} ms  ${name}  ${args.join(" ")}`);
    if (expected) {
      assert.notEqual(result.status, 0, args.join(" "));
      assert.match(result.stderr, expected);
      return result.stderr;
    }
    assert.equal(result.status, 0, args.join(" ") + "\n" + result.stderr);
    return JSON.parse(result.stdout);
  };
  try {
    for (let i = 0; ; i++) {
      try { await access(env.CARBON_ENDPOINT); break; } catch (err) {
        if (i > 200 || child.exitCode !== null) throw err;
        await delay(50);
      }
    }
    run("Small", ["attach"]);
    await check(run, project);
  } finally {
    child.kill();
    await exited;
    await rm(home, { recursive: true, force: true });
  }
}

const file = (project, name) => path.join(project, "canvases", name + ".canvas.json");
const write = (project, name, megabytes) => writeFile(file(project, name), canvas(megabytes));

console.log("Chromium on disk");
await withServer(async (home, project) => {
  await symlink(await realpath(chromium), path.join(home, "chromium"), "dir");
  await writeFile(path.join(project, "DESIGN.md"), "---\ncolors:\n  primary: '#667788'\n---\n");
  await Promise.all([write(project, "Small", 0.1), write(project, "Large", 32), write(project, "Huge", 90),
    writeFile(file(project, "Photos"), photos(110, 1))]);
}, async (run, project) => {
  const layer = (id) => run("Large", ["layer", "info", id]).data;
  run("Small", ["layer", "rename", "layer-1", "Card"]);
  const first = run("Large", ["layer", "rename", "layer-1", "Card"]);
  run("Large", ["layer", "style", "layer-1", "opacity", "50%"]);
  run("Large", ["layer", "move", "layer-1", "-5", "2"]);
  const edited = layer("layer-1");
  assert.deepEqual([edited.name, edited.style.opacity, edited.x, edited.y], ["Card", "50%", -5, 2]);
  run("Large", ["layer", "rename", "missing", "Card"], /Unknown Canvas ID: missing/);
  run("Large", ["--revision", first.revision, "layer", "rename", "layer-1", "Stale"], /revision changed/i);

  assert.equal(run("Large", ["token", "import", "DESIGN.md"]).data.ids.length, 1);
  assert.equal(run("Large", ["token", "import", "DESIGN.md"]).data.ids.length, 0);
  assert.equal(run("Large", ["token", "list"]).data[0].value, "#667788");
  run("Small", ["token", "import", "DESIGN.md"]);
  const keys = async (name) => Object.keys(JSON.parse(await readFile(file(project, name), "utf8")).tokens[0]);
  assert.deepEqual(await keys("Large"), await keys("Small"), "both engines save a token alike");
  assert.equal(run("Large", ["page", "list"]).data.length, 1);

  run("Large", ["preview", "layer", "rename", "layer-2", "Draft"]);
  run("Large", ["preview", "layer", "style", "layer-2", "opacity", "25%"]);
  run("Large", ["preview", "layer", "move", "layer-2", "7", "8"]);
  assert.equal(layer("layer-2").name, "Rectangle");
  run("Large", ["preview", "save"]);
  const saved = layer("layer-2");
  assert.deepEqual([saved.name, saved.style.opacity, saved.x, saved.y], ["Draft", "25%", 7, 8]);
  run("Large", ["undo"]);
  assert.equal(layer("layer-2").name, "Rectangle");
  assert.equal(run("Large", ["read"]).data.elements.length, Math.floor(32e6 / perLayer));
  console.log("          " + run("Huge", ["layer", "rename", "layer-1", "Card"], /too large \(\d+ MB\) for this command/).trim());
  // Too long a message for Chromium, yet QuickJS can still read it.
  assert.equal(run("Photos", ["page", "list"]).data.length, 1);
  run("Photos", ["layer", "rename", "layer-1", "Card"], /too large \(\d+ MB\) for this command/);
  // Chromium stops answering at all once sent a message past its limit.
  run("Large", ["layer", "rename", "layer-1", "Still works"]);
});

console.log("Chromium that will not start");
await withServer(async (home, project) => {
  const [version] = await readdir(chromium);
  const [platform] = await readdir(path.join(chromium, version));
  const folder = path.join(home, "chromium", version, platform);
  await mkdir(folder, { recursive: true });
  for (const name of ["chrome-headless-shell", "chrome-headless-shell.exe"]) {
    await writeFile(path.join(folder, name), "#!/bin/sh\nexit 1\n");
    await chmod(path.join(folder, name), 0o755);
  }
  await Promise.all([write(project, "Medium", 2), write(project, "Large", 32)]);
}, (run) => {
  run("Medium", ["layer", "rename", "layer-1", "Card"]);
  const said = run("Large", ["layer", "rename", "layer-1", "Card"], /too large \(\d+ MB\) to use without Chromium.*did not start/);
  console.log("          " + said.trim());
});

console.log("Chromium that cannot be downloaded");
await withServer(async (home, project) => {
  await writeFile(path.join(home, "chromium"), "A file here stops the download before it starts.");
  await Promise.all([write(project, "Medium", 2), write(project, "Large", 32), writeFile(file(project, "Photo"), photos(1, 10))]);
}, (run) => {
  run("Medium", ["layer", "rename", "layer-1", "Card"]);
  const refusal = /too large \(\d+ MB\) to use without Chromium/;
  assert.doesNotMatch(run("Photo", ["layer", "rename", "layer-0", "Card"], refusal), /quickjs|out of memory|null/i);
  const said = run("Large", ["layer", "rename", "layer-1", "Card"], refusal);
  assert.doesNotMatch(said, /quickjs|out of memory|null/i);
  console.log("          " + said.trim());
});
