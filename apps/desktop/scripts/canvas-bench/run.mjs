// node scripts/canvas-bench/run.mjs [--uncap] [--runs 3] [--frames 240] [--canvases bench-small,bench-large]
//                                   [--scenarios idle,pan,pinch,drag,resize,hover,drop] [--profile] [--demo] [--skip-build]
//                                   [--variants base,promote,no-images,flat] [--variant-scenarios pan,pinch,drag,resize] [--variant-runs 3] [--no-demo]
//
// The canvas benchmark (#839), in the real app: builds the frontend in production mode with the
// in-page driver (src/bench) put in, serves it where the debug app loads its dev URL, starts the
// app on a scratch CARBON_HOME holding one fixture project, opens each fixture canvas through
// `carbon canvas view open`, and plays every scenario. `--profile` also samples WebKit's WebContent
// and GPU processes with Instruments for each run (scripts/canvas-bench/profile.mjs splits them).
// `--uncap` asks for WebKit's 60 fps cap to be lifted, which only a build with uncap-120hz.patch applied does.
// `--variants` then plays the bench-only experiments in canvasBench.ts against each other, rounds alternating.
// `--demo` starts no app: it serves the browser demo and waits for a browser to post its runs.
//
// Needs `cargo build` in src-tauri first (a debug app built without `tauri dev`, so it loads
// http://localhost:1420). Everything lives under CANVAS_BENCH_DIR (/private/tmp/canvas-bench);
// the scratch home is deleted at the end unless --keep. No real canvas or home is touched.
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = join(dirname(fileURLToPath(import.meta.url)), "../..");
const arg = (name, fallback) => {
  const i = process.argv.indexOf("--" + name);
  return i < 0 ? fallback : process.argv[i + 1];
};
const flag = (name) => process.argv.includes("--" + name);
const root = process.env.CANVAS_BENCH_DIR ?? "/private/tmp/canvas-bench";
const home = join(root, "home");
const project = join(root, "project");
const runs = Number(arg("runs", 3));
const frameCount = Number(arg("frames", 240));
const canvases = arg("canvases", "bench-small,bench-large").split(",");
const scenarios = arg("scenarios", "idle,pan,pinch,drag,resize,hover,drop").split(",");
const variants = flag("variants") ? arg("variants", "").split(",").filter(Boolean) : [];
const variantScenarios = arg("variant-scenarios", "pan,pinch,drag,resize").split(",");
const variantRuns = Number(arg("variant-runs", 3));
const variantCanvases = arg("variant-canvases", "bench-large").split(",");
const port = Number(process.env.CARBON_DEV_PORT ?? 1420);
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const out = join(root, "results", stamp + (flag("uncap") ? "-uncapped" : ""));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

if (!existsSync(join(project, "canvases/bench-large.canvas.json"))) {
  execFileSync(process.execPath, [join(desktop, "scripts/canvas-bench/fixtures.mjs"), project], { stdio: "inherit" });
}

// The runner's end of the driver: commands go out on GET /next, results come back on POST /result.
const queue = [];
const waiting = new Map();
let hello = null;
const results = [];
const sink = createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.method === "GET" && req.url === "/next") return res.end(JSON.stringify(queue.shift() ?? { op: "wait" }));
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    res.end("{}");
    const data = body ? JSON.parse(body) : {};
    if (req.url === "/hello") hello = data;
    if (req.url === "/result") {
      results.push(data);
      waiting.get(data.tag)?.(data);
      waiting.delete(data.tag);
    }
  });
});
await new Promise((r) => sink.listen(0, "127.0.0.1", r));
const sinkPort = sink.address().port;
let tags = 0;
function ask(command, timeout = 120000) {
  const tag = `${command.op}-${++tags}`;
  queue.push({ ...command, tag });
  return new Promise((resolve, reject) => {
    waiting.set(tag, resolve);
    setTimeout(() => reject(Error(`no answer to ${tag}`)), timeout);
  });
}

const children = [];
function start(cmd, args, opts, logName) {
  const child = spawn(cmd, args, { ...opts, stdio: ["ignore", "pipe", "pipe"] });
  const file = join(out, logName);
  const chunks = [];
  child.stdout.on("data", (d) => chunks.push(d));
  child.stderr.on("data", (d) => chunks.push(d));
  child.on("exit", () => writeFileSync(file, Buffer.concat(chunks)));
  children.push(child);
  return child;
}
function cleanup() {
  for (const c of children) if (c.exitCode === null) c.kill("SIGTERM");
  // A dev app starts its server as a child that outlives it; this worktree's binary path names only ours.
  try {
    execFileSync("pkill", ["-f", join(desktop, "src-tauri/target/debug/carbon")]);
  } catch {
    /* none left */
  }
  sink.close();
}
process.on("SIGINT", () => {
  cleanup();
  process.exit(130);
});

if (!flag("skip-build")) {
  log("building the frontend (production, driver included)");
  execFileSync("npx", ["vite", "build", "--config", "vite.bench.config.ts", "--logLevel", "warn"], {
    cwd: desktop,
    stdio: "inherit",
    env: { ...process.env, VITE_CANVAS_BENCH_SINK: `http://127.0.0.1:${sinkPort}`, NODE_ENV: "production" },
  });
} else log("WARNING: --skip-build keeps the sink port baked into the last build; results will not arrive unless it matches");
const dist = join(root, "dist");
cpSync(join(project, "canvases"), join(dist, "canvas-bench-fixtures"), { recursive: true });
start("npx", ["vite", "preview", "--config", "vite.bench.config.ts", "--port", String(port), "--strictPort"], { cwd: desktop }, "preview.log");
await sleep(2500);

if (flag("demo")) {
  for (const name of canvases) {
    log(`open http://localhost:${port}/demo/canvas-bench.html?canvas=${name}&sink=${sinkPort}&auto`);
    await new Promise((resolve) => waiting.set(`browser:${name}:done`, resolve));
    log(`browser run on ${name} done`);
  }
  finish();
} else
  await runApp().catch((e) => {
    log("FAILED", e.message);
    finish();
  });

async function runApp() {
  rmSync(home, { recursive: true, force: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, "projects.json"),
    JSON.stringify([{ path: project, name: "canvas-bench", folders: [], icon: null, color: null, pinned: false, space: null, lastSelected: new Date().toISOString(), remote: null }]),
  );
  // A fresh home opens on first-run onboarding, which keeps the app (and its canvas commands) unmounted.
  writeFileSync(join(home, "onboarding-complete"), "2");
  // cloud-ade gates first run on this one too; without it `carbon canvas view open` finds no canvas window.
  writeFileSync(join(home, "cloud-onboarding-complete"), "2");
  const webContentBefore = new Set(pids("com.apple.WebKit.WebContent"));
  const gpuBefore = new Set(pids("com.apple.WebKit.GPU"));
  // CARBON_ENDPOINT outranks CARBON_HOME, and a Carbon session sets it: left in, `carbon` would reach the user's real app.
  const env = { ...process.env, CARBON_HOME: home, CARBON_NO_ANALYTICS: "1" };
  for (const key of Object.keys(env)) if (/^CARBON_(ENDPOINT|SESSION_ID|SETUP_)/.test(key)) delete env[key];
  // Read only by a build carrying scripts/canvas-bench/uncap-120hz.patch.
  if (flag("uncap")) env.CANVAS_BENCH_UNCAP = "1";
  log("starting the app on", home);
  const app = start(join(desktop, "src-tauri/target/debug/carbon"), [], { cwd: desktop, env }, "app.log");
  for (let i = 0; i < 120 && !hello; i++) await sleep(500);
  if (!hello) throw Error("the app's page never reached the runner; see app.log and preview.log");
  log("page up:", hello.ua);
  await sleep(4000);
  const webContent = pids("com.apple.WebKit.WebContent").filter((p) => !webContentBefore.has(p));
  const gpu = pids("com.apple.WebKit.GPU").filter((p) => !gpuBefore.has(p));
  log("WebContent", webContent, "GPU", gpu);
  front(app.pid);
  await sleep(1000);
  const idleCadence = await ask({ op: "cadence" });
  log("cadence before a canvas opens", JSON.stringify(idleCadence.result));
  results.push({ tag: "app:cadence:empty", result: idleCadence.result });

  for (const name of canvases) {
    log("opening", name);
    execFileSync("carbon", ["canvas", "view", "open", "--project", project, "--canvas", name], { env, stdio: "inherit" });
    let probe;
    for (let i = 0; i < 60; i++) {
      probe = (await ask({ op: "probe" })).result;
      if (probe?.layers) break;
      await sleep(500);
    }
    log("board", JSON.stringify(probe));
    await sleep(3000);
    front(app.pid);
    await sleep(500);
    shot(app.pid, join(out, `${name}-app.png`));
    const c = await ask({ op: "cadence" });
    results.push({ tag: `app:${name}:cadence`, result: c.result });
    log(name, "cadence", JSON.stringify(c.result));
    for (let r = 0; r < runs; r++) {
      for (const scenario of scenarios) {
        // WebContent is traced on the first run and GPU on the second: two Time Profiler sessions at once
        // fight over kperf and one records nothing. Sampling costs the page a little, so profiled runs
        // are kept apart from the timed ones after them.
        const profile = flag("profile") && r < 2 && scenario !== "idle";
        const traces = !profile ? [] : r === 0 ? webContent.slice(0, 1).map((p) => ["webcontent", p]) : gpu.slice(0, 1).map((p) => ["gpu", p]);
        const recording = traces.map(([kind, pid]) =>
          start(
            "xcrun",
            ["xctrace", "record", "--template", "Time Profiler", "--attach", String(pid), "--time-limit", `${Math.ceil(frameCount / 60) + 4}s`, "--output", join(out, `${name}-${scenario}-${kind}.trace`)],
            {},
            `${name}-${scenario}-${kind}.xctrace.log`,
          ),
        );
        if (profile) await sleep(2500);
        front(app.pid);
        const res = await ask({ op: "run", scenario, frames: frameCount });
        if (res.error) log(name, scenario, "ERROR", res.error);
        results.push({ tag: `app:${name}:${scenario}:${r}`, result: res.result, error: res.error, profiled: profile });
        if (res.result) log(name, scenario, `run ${r}`, line(res.result));
        await Promise.all(recording.map((c) => new Promise((resolve) => (c.exitCode !== null ? resolve() : c.on("exit", resolve)))));
        if (profile) await sleep(1500);
      }
    }
    // A/B of the bench-only variants in canvasBench.ts, rounds alternating so drift hits each alike.
    for (let r = 0; variants.length && variantCanvases.includes(name) && r < variantRuns; r++)
      for (const scenario of variantScenarios)
        for (const variant of variants) {
          front(app.pid);
          const res = await ask({ op: "run", scenario, frames: frameCount, variant });
          if (res.error) log(name, scenario, variant, "ERROR", res.error);
          results.push({ tag: `app:${name}:${scenario}~${variant}:${r}`, result: res.result, error: res.error });
          if (res.result) log(name, `${scenario}~${variant}`, `run ${r}`, line(res.result));
        }
  }
  // The browser demo in this same webview, to say whether the demo stands in for the app.
  if (!flag("no-demo")) {
    const url = `http://localhost:${port}/demo/canvas-bench.html?canvas=${canvases[0]}&sink=${sinkPort}&auto&where=demo&project=${encodeURIComponent(project)}${canvases[1] ? "&then=" + canvases[1] : ""}`;
    log("demo in the app's webview:", url);
    const done = canvases.map((name) => new Promise((resolve) => waiting.set(`demo:${name}:done`, resolve)));
    await ask({ op: "navigate", url });
    await Promise.race([Promise.all(done), sleep(8 * 60 * 1000)]);
    shot(app.pid, join(out, "demo-in-app.png"));
  }
  finish();
}

/** Brings the bench app forward: WebKit stops animation frames in a window another one covers. */
function front(pid) {
  try {
    execFileSync("osascript", ["-e", `tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`], { stdio: "ignore" });
  } catch {
    log("could not bring the app forward; frames may be throttled if its window is covered");
  }
}

/** Captures the bench app's front window alone, by its bounds, so nothing else on screen is recorded. */
function shot(pid, file) {
  try {
    const b = execFileSync("osascript", ["-e", `tell application "System Events" to tell (first process whose unix id is ${pid}) to get {position, size} of front window`], { encoding: "utf8" })
      .trim()
      .split(/,\s*/)
      .map(Number);
    execFileSync("screencapture", ["-x", "-o", `-R${b[0]},${b[1]},${b[2]},${b[3]}`, file]);
  } catch (e) {
    log("screenshot failed:", e.message.split("\n")[0]);
  }
}

function pids(name) {
  try {
    return execFileSync("pgrep", ["-f", name], { encoding: "utf8" }).trim().split("\n").filter(Boolean).map(Number);
  } catch {
    return [];
  }
}

function line(r) {
  return `interval p50 ${r.interval.p50} p95 ${r.interval.p95} · busy p50 ${r.busy.p50} p95 ${r.busy.p95} · dropped ${r.droppedPct}% · over-budget ${r.overBudget}/${r.frames} · split ${JSON.stringify(r.split)} · reads/f ${r.layoutReadsPerFrame} · muts/f ${r.mutationsPerFrame} · commits ${r.react.commits}${r.note ? " · " + r.note : ""}`;
}

function finish() {
  writeFileSync(join(out, "results.json"), JSON.stringify({ hello, results }, null, 2));
  // The table takes the median run of each scenario by interval p95, profiled runs left out where others exist.
  const rows = new Map();
  for (const { tag, result, profiled } of results) {
    const m = /^(app|browser|demo):([^:]+):([\w~-]+)(?::(\d+))?$/.exec(tag);
    if (!m || !result?.interval) continue;
    const key = `${m[1]}|${m[2]}|${m[3]}`;
    rows.set(key, [...(rows.get(key) ?? []), { result, profiled }]);
  }
  const table = ["| where | canvas | interaction | interval p50 | interval p95 | dropped @8.3ms | busy p50 | busy p95 | over budget | input | rAF | style+layout | rest | reads/frame | mutations/frame | React commits |", "|" + " --- |".repeat(16)];
  for (const [key, list] of rows) {
    const [where, canvas, scenario] = key.split("|");
    const pool = list.filter((x) => !x.profiled).length ? list.filter((x) => !x.profiled) : list;
    const r = pool.map((x) => x.result).sort((a, b) => a.interval.p95 - b.interval.p95)[Math.floor(pool.length / 2)];
    const s = r.split;
    table.push(`| ${where} | ${canvas.replace("bench-", "")} | ${scenario} | ${r.interval.p50} | ${r.interval.p95} | ${r.droppedPct}% | ${r.busy.p50} | ${r.busy.p95} | ${r.overBudget}/${r.frames} | ${s.input} | ${s.raf} | ${s.layout} | ${s.rest} | ${r.layoutReadsPerFrame} | ${r.mutationsPerFrame} | ${r.react.commits} |`);
  }
  writeFileSync(join(out, "table.md"), table.join("\n") + "\n");
  console.log(table.join("\n"));
  log("results in", out);
  cleanup();
  if (!flag("keep")) rmSync(home, { recursive: true, force: true });
  setTimeout(() => process.exit(0), 1500);
}
