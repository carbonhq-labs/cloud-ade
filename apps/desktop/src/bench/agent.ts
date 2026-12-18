// Loaded into the real app by vite.bench.config.ts, ahead of the app's own entry, so the commit
// counter is in place before React. It asks the benchmark runner (scripts/canvas-bench/run.mjs)
// what to do next and posts back what it measured. Nothing here runs in a normal build.
import "./reactCommits";
import { board, cadence, run, type Scenario, type Variant } from "./canvasBench";

const sink = import.meta.env.VITE_CANVAS_BENCH_SINK as string | undefined;

type Command = { op: "wait" } | { op: "run"; scenario: Scenario; frames?: number; variant?: Variant; tag: string } | { op: "cadence"; tag: string } | { op: "probe"; tag: string } | { op: "navigate"; url: string; tag: string };

async function post(path: string, body: unknown) {
  await fetch(sink + path, { method: "POST", body: JSON.stringify(body) }).catch(() => {});
}

async function loop() {
  await post("/hello", { ua: navigator.userAgent, dpr: devicePixelRatio, url: location.href });
  for (;;) {
    let cmd: Command;
    try {
      cmd = await (await fetch(sink + "/next")).json();
    } catch {
      await new Promise((r) => setTimeout(r, 1000));
      continue;
    }
    try {
      if (cmd.op === "run") await post("/result", { tag: cmd.tag, result: await run(cmd.scenario, cmd.frames, cmd.variant) });
      else if (cmd.op === "cadence") await post("/result", { tag: cmd.tag, result: await cadence() });
      else if (cmd.op === "navigate") {
        await post("/result", { tag: cmd.tag, result: {} });
        location.href = cmd.url;
        return;
      } else if (cmd.op === "probe") {
        let found: unknown = null;
        try {
          const b = board();
          found = { layers: b.querySelectorAll("[data-layer]").length, width: b.clientWidth, height: b.clientHeight };
        } catch (e) {
          found = { error: String(e) };
        }
        await post("/result", { tag: cmd.tag, result: found });
      } else await new Promise((r) => setTimeout(r, 300));
    } catch (e) {
      await post("/result", { tag: "tag" in cmd ? cmd.tag : "", error: String(e) });
    }
  }
}

if (sink) void loop();
