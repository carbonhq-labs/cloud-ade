// The canvas benchmark in a browser (#839): the real CanvasEditor over a fixture canvas, its
// server faked in the page, driven by the same frame-timed scenarios the app run uses.
//   ?fixtures=<url prefix holding bench-small/bench-large.canvas.json>&canvas=bench-large
//   &auto runs every scenario once; &sink=<port> also posts each result to the runner, tagged
//   with &where (default "browser"); &then=<canvas> opens that canvas next once the run is done.
//   Inside the app the server is real (Tauri's bridge is read-only), so &project= names where the fixtures are attached.
import "@/bench/reactCommits";
import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CanvasEditor } from "@/components/canvases/sdk/CanvasEditor";
import { cadence, run, scenarios, type Scenario } from "@/bench/canvasBench";
import DemoThemeBar from "./ThemeBar";
import "../App.css";

const params = new URLSearchParams(location.search);
const name = params.get("canvas") ?? "bench-small";
const fixtures = params.get("fixtures") ?? "/canvas-bench-fixtures";
const sink = params.get("sink") && `http://127.0.0.1:${params.get("sink")}`;
const where = params.get("where") ?? "browser";
const file = { project: params.get("project") ?? "/bench", folder: "", name };
let saved: string | null = null;
let saves = 0;
if (!("__TAURI_INTERNALS__" in window)) Object.assign(window, {
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
  __TAURI_INTERNALS__: {
    transformCallback: () => 1,
    invoke: async (outer: string, input: Record<string, unknown>) => {
      const cmd = outer === "server_invoke" ? input.cmd : outer;
      const args = outer === "server_invoke" ? (input.args as Record<string, unknown>) : input;
      if (cmd === "read_canvas_document") return (saved ??= await (await fetch(`${fixtures}/${name}.canvas.json`)).text());
      if (cmd === "save_canvas_document") {
        saves++;
        saved = String(args.content);
      }
      if (cmd === "save_canvas_document_gzip") throw Error("unknown command");
      return 1;
    },
  },
});

function Demo() {
  const [log, setLog] = useState<string[]>([]);
  const say = (line: string) => setLog((l) => [...l, line]);
  async function once(s: Scenario) {
    const result = await run(s);
    const line = `${s}: interval p50 ${result.interval.p50} p95 ${result.interval.p95} · busy p50 ${result.busy.p50} p95 ${result.busy.p95} · dropped ${result.droppedPct}% · saves ${saves}`;
    say(line);
    document.title = line;
    if (sink) await fetch(sink + "/result", { method: "POST", body: JSON.stringify({ tag: `${where}:${name}:${s}`, result }) }).catch(() => {});
  }
  async function all() {
    const c = await cadence();
    say(`cadence: ${JSON.stringify(c)}`);
    if (sink) await fetch(sink + "/result", { method: "POST", body: JSON.stringify({ tag: `${where}:${name}:cadence`, result: c }) }).catch(() => {});
    for (const s of scenarios) await once(s);
    say("done");
    const then = params.get("then");
    if (sink) await fetch(sink + "/result", { method: "POST", body: JSON.stringify({ tag: `${where}:${name}:done`, result: {} }) }).catch(() => {});
    if (then) {
      params.set("canvas", then);
      params.delete("then");
      location.search = params.toString();
    }
  }
  useEffect(() => {
    if (!params.has("auto")) return;
    const t = setTimeout(() => void all(), 3000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <TooltipProvider>
      <main className="flex h-screen flex-col bg-background text-foreground">
        <div className="flex flex-wrap items-center gap-3 p-3">
          <DemoThemeBar />
          {scenarios.map((s) => (
            <button key={s} onClick={() => void once(s)}>
              {s}
            </button>
          ))}
          <button onClick={() => void all()}>Run all</button>
          <output className="text-xs">{log.at(-1)}</output>
        </div>
        <div className="flex min-h-0 flex-1">
          <CanvasEditor file={file} projects={[]} collapsed={false} rememberView={false} />
        </div>
      </main>
    </TooltipProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Demo />);
