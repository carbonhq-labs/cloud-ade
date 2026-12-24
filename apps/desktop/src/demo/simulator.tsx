import React, { useEffect, useState } from "react";
import ReactDOM from "react-dom/client";

import SimulatorPane from "@/components/simulator/SimulatorPane";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { useAnnotations } from "@/hooks/useAnnotations";
import { useDraft } from "@/hooks/useDraft";
import type { SimulatorState, SimulatorStill } from "@/types/simulator";
import "../App.css";

/// The simulator pane in each state it draws, over a bridge that fakes the
/// device: a phone whose screen is drawn here and sent as the server sends it.
/// `?token=…&server=ws://…&session=<id>` drops the fakes and mounts one pane
/// on a real `carbon-serve`.
const real = new URLSearchParams(location.search).get("session");

const device = { udid: "demo", model: "iPhone 17 Pro", system: "iOS 27.2", copyOf: null };
const idle = { phase: "idle", step: null, app: null, error: null, started: null, again: false } as const;
const base = (owner: string): SimulatorState =>
  ({ owner, unsupported: null, phase: "on", error: null, device, orientation: 1, run: { ...idle } });

const states: Record<string, SimulatorState> = {
  running: { ...base("running"), run: { ...idle, phase: "running", app: "Tally", again: true } },
  side: { ...base("side"), orientation: 3 },
  building: { ...base("building"), phase: "booting", run: { ...idle, phase: "working", step: "Building", app: "Tally", started: Date.now() - 42_000 } },
  failed: { ...base("failed"), run: { ...idle, phase: "failed", app: "Tally", started: Date.now(),
    error: "Sources/App.swift:12:17: error: cannot find 'Txt' in scope\nSources/App.swift:18:9: error: missing return in closure expected to return 'some View'" } },
  new: { ...base("new"), phase: "off", device: null },
  off: { ...base("off"), phase: "off" },
  creating: { ...base("creating"), phase: "creating", device: null },
  broken: { ...base("broken"), phase: "failed", device: null,
    error: "Xcode has no iOS simulator yet. Add one in Xcode → Settings → Components, or run `xcodebuild -downloadPlatform iOS`." },
  noXcode: { ...base("noXcode"), phase: "off", device: null, unsupported: "Simulators need Xcode, which is not installed on this Mac." },
};

const W = 402, H = 874;
const taps: { x: number; y: number }[] = [];
let count = 0;

/// The phone's app: a counter, a field and a list that scrolls.
function drawApp(offset: number, typed: string): HTMLCanvasElement {
  const canvas = Object.assign(document.createElement("canvas"), { width: W * 2, height: H * 2 });
  const c = canvas.getContext("2d")!;
  c.scale(2, 2);
  c.fillStyle = "#f2f2f7"; c.fillRect(0, 0, W, H);
  c.fillStyle = "#111"; c.textAlign = "center"; c.font = "600 34px -apple-system"; c.fillText(`Count ${count}`, W / 2, 150);
  c.fillStyle = "#0a84ff"; c.beginPath(); c.roundRect(W / 2 - 50, 180, 100, 40, 20); c.fill();
  c.fillStyle = "#fff"; c.font = "17px -apple-system"; c.fillText("Plus", W / 2, 206);
  c.fillStyle = "#fff"; c.fillRect(20, 250, W - 40, 44);
  c.textAlign = "left"; c.fillStyle = typed ? "#111" : "#aaa"; c.fillText(typed || "Name", 34, 278);
  c.save(); c.beginPath(); c.rect(0, 320, W, H - 320); c.clip();
  for (let i = 0; i < 40; i++) {
    const y = 320 + i * 52 - offset;
    c.fillStyle = "#fff"; c.fillRect(20, y, W - 40, 51);
    c.fillStyle = "#111"; c.fillText(`Row ${i}`, 34, y + 32);
  }
  c.restore();
  c.fillStyle = "#000"; c.beginPath(); c.roundRect(W / 2 - 62, 14, 124, 36, 18); c.fill();
  c.beginPath(); c.roundRect(W / 2 - 70, H - 14, 140, 5, 3); c.fill();
  c.fillStyle = "rgba(255,59,48,.5)";
  for (const tap of taps.slice(-1)) { c.beginPath(); c.arc(tap.x * W, tap.y * H, 14, 0, 7); c.fill(); }
  return canvas;
}

type Channel = { id: number };
type Open = { session: string; channel: Channel; index: number; timer: ReturnType<typeof setInterval>; offset: number; typed: string };
const callbacks = new Map<number, (event: unknown) => void>();
const listeners = new Map<string, number[]>();
const open = new Map<string, Open>();
const log: string[] = [];
let nextId = 1;
let bump = () => {};

function note(line: string) {
  log.unshift(line);
  bump();
}

function change(session: string, next: Partial<SimulatorState>) {
  states[session] = { ...states[session], ...next };
  for (const id of listeners.get("simulator_changed") ?? []) callbacks.get(id)?.({ event: "simulator_changed", id, payload: states[session] });
}

const post = (viewer: Open, message: unknown) => callbacks.get(viewer.channel.id)?.({ index: viewer.index++, message });

async function frame(viewer: Open) {
  const blob = await new Promise<Blob | null>((done) => drawApp(viewer.offset, viewer.typed).toBlob(done, "image/jpeg", 0.85));
  if (!blob) return;
  const bytes = new Uint8Array(blob.size + 1);
  bytes[0] = 4;
  bytes.set(new Uint8Array(await blob.arrayBuffer()), 1);
  post(viewer, bytes.buffer);
}

function input(viewer: Open, ask: Record<string, unknown>) {
  if (ask.op === "touch" && ask.phase === "down") {
    taps.push({ x: ask.x as number, y: ask.y as number });
    if (Math.abs((ask.x as number) - 0.5) < 0.13 && Math.abs((ask.y as number) - 200 / H) < 0.03) count++;
  }
  if (ask.op === "scroll") viewer.offset = Math.max(0, viewer.offset + (ask.dy as number) * H);
  if (ask.op === "text") viewer.typed += ask.text;
  if (ask.op === "key" && ask.usage === 0x2a && ask.down) viewer.typed = viewer.typed.slice(0, -1);
  if (ask.op === "rotate") change(viewer.session, { orientation: ask.orientation as SimulatorState["orientation"] });
  if (ask.op !== "scroll" && ask.phase !== "move") note(`${viewer.session} ${JSON.stringify(ask)}`);
}

const still = (): SimulatorStill => ({
  app: "com.example.tally", width: W, height: H, picture: drawApp(0, "").toDataURL("image/png").split(",")[1],
  elements: [
    { role: "static text", label: `Count ${count}`, value: "", frame: [130, 118, 142, 42] },
    { role: "button", label: "Plus", value: "", frame: [W / 2 - 50, 180, 100, 40] },
    { role: "text field", label: "Name", value: "", frame: [20, 250, W - 40, 44] },
    ...Array.from({ length: 10 }, (_, i) => ({ role: "cell", label: `Row ${i}`, value: "", frame: [20, 320 + i * 52, W - 40, 51] as [number, number, number, number] })),
  ],
});

function answer(cmd: string, args: Record<string, unknown>): unknown {
  const session = args.sessionId as string;
  switch (cmd) {
    case "simulator_state": return states[session];
    case "simulator_apps": return session === "off" ? [] : [
      { id: "Tally", name: "Tally", detail: "Xcode, Tally.xcodeproj", selected: true },
      { id: "Widgets", name: "Widgets", detail: "Xcode, Tally.xcodeproj", selected: false },
      { id: "mobile", name: "mobile", detail: "Expo, apps/mobile", selected: false },
    ];
    case "simulator_bases": return [
      { id: "", name: "New iPhone 17 Pro", detail: "iOS 27.2", selected: true, running: false },
      { id: "a", name: "iPhone 17 Pro", detail: "iOS 27.2", selected: false, running: true },
      { id: "b", name: "Signed in", detail: "iPhone Air, iOS 27.2", selected: false, running: false },
    ];
    case "simulator_log": return args.build
      ? "CompileSwift normal arm64 Sources/App.swift\nSources/App.swift:12:17: error: cannot find 'Txt' in scope\n** BUILD FAILED **"
      : Array.from({ length: 30 }, (_, i) => `[tally] row ${i} drawn`).join("\n");
    case "simulator_still": return still();
    case "simulator_run":
      change(session, { phase: "on", device, run: { ...idle, phase: "working", step: "Building", app: String(args.app ?? "Tally"), started: Date.now() } });
      setTimeout(() => change(session, { run: { ...idle, phase: "running", app: String(args.app ?? "Tally"), again: true } }), 4000);
      return states[session];
    case "simulator_open":
    case "simulator_pick_base":
      change(session, { phase: "on", device, error: null });
      return states[session];
    case "simulator_close": change(session, { phase: "off" }); return null;
    case "simulator_stop_run": change(session, { run: { ...idle } }); return null;
    default: return null;
  }
}

if (!real) {
  // The faked frames are JPEG, which a pane with no H.264 decoder asks for.
  Reflect.deleteProperty(window, "VideoDecoder");
  Object.assign(window, {
    __TAURI_INTERNALS__: {
      transformCallback: (callback: (event: unknown) => void) => {
        callbacks.set(nextId, callback);
        return nextId++;
      },
      unregisterCallback: (id: number) => callbacks.delete(id),
      invoke: async (cmd: string, args: Record<string, unknown>) => {
        switch (cmd) {
          case "plugin:event|listen":
            listeners.set(args.event as string, [...(listeners.get(args.event as string) ?? []), args.handler as number]);
            return args.handler;
          case "simulator_watch": {
            const viewer: Open = { session: args.sessionId as string, channel: args.frames as Channel, index: 0, offset: 0, typed: "",
              timer: setInterval(() => void frame(viewer), 100) };
            open.set(args.id as string, viewer);
            setTimeout(() => post(viewer, { width: W * 3, height: H * 3 }), 50);
            return null;
          }
          case "simulator_unwatch": {
            clearInterval(open.get(args.id as string)?.timer);
            open.delete(args.id as string);
            return null;
          }
          case "simulator_input": {
            const viewer = open.get(args.id as string);
            if (viewer) input(viewer, JSON.parse(args.input as string));
            return null;
          }
          case "server_invoke": {
            const inner = args.args as Record<string, unknown>;
            if (args.cmd === "canvas_snapshot") {
              note(`canvas_snapshot ${String(inner.png).length} characters`);
              return { path: "/demo/crop.png", name: "crop.png", kind: "image", size: 1, dataUrl: `data:image/png;base64,${String(inner.png)}` };
            }
            if (!["simulator_state", "simulator_apps", "simulator_bases", "simulator_log"].includes(args.cmd as string)) {
              note(`${String(args.cmd)} ${JSON.stringify(inner)}`);
            }
            return answer(args.cmd as string, inner);
          }
          case "list_servers": return [];
          default: return null;
        }
      },
    },
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
  });
}

/// What Ask and Ask to fix leave for the composer.
function Composer({ sessionId }: { sessionId: string }) {
  const notes = useAnnotations(sessionId);
  const [draft] = useDraft(sessionId);
  if (!notes.length && !draft) return null;
  return (
    <div data-composer={sessionId} className="border-t border-border p-2 text-ui whitespace-pre-wrap">
      {notes.map((n) => <p key={n.id}>{n.note} · {n.target.kind === "element" ? n.target.selector : n.target.kind} · {n.url} · {n.imagePath ? "with a crop" : "no crop"}</p>)}
      {draft}
    </div>
  );
}

function Frame({ id, width, height = 640, title }: { id: string; width: number; height?: number; title: string }) {
  const [active, setActive] = useState(true);
  return (
    <section data-state={id} className="flex flex-col gap-1.5">
      <h2 className="text-ui text-muted-foreground">
        {title} <button type="button" className="underline" onClick={() => setActive(!active)}>{active ? "Hide" : "Show"}</button>
      </h2>
      <div style={{ width, height }} className="flex flex-col overflow-hidden rounded-xl border border-border bg-background">
        <SimulatorPane sessionId={id} active={active} reveal={() => note(`${id}: composer`)} />
        <Composer sessionId={id} />
      </div>
    </section>
  );
}

function Demo() {
  const [, render] = useState(0);
  useEffect(() => { bump = () => render((n) => n + 1); }, []);
  if (real) return <div className="flex h-screen flex-col bg-background text-foreground"><Frame id={real} width={innerWidth - 40} height={innerHeight - 60} title="A real simulator" /></div>;
  return (
    <div className="flex min-h-screen flex-col gap-6 bg-background p-6 pb-40 text-foreground">
      <div className="flex flex-wrap gap-6">
        <Frame id="running" width={512} title="Running, in the side pane" />
        <Frame id="side" width={900} title="On its side, in the full view" />
        <Frame id="building" width={512} title="Building while it starts" />
        <Frame id="failed" width={512} title="A build that failed" />
        <Frame id="running" width={320} title="The narrowest pane" />
        <Frame id="new" width={512} height={420} title="Nothing made yet" />
        <Frame id="off" width={512} height={420} title="Switched off, no app here" />
        <Frame id="creating" width={512} height={420} title="Being made" />
        <Frame id="broken" width={512} height={420} title="Could not be made" />
        <Frame id="noXcode" width={512} height={420} title="No Xcode" />
      </div>
      <pre id="log" className="font-mono text-ui text-muted-foreground">{log.slice(0, 12).join("\n")}</pre>
      <DemoThemeBar />
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode><TooltipProvider><Demo /></TooltipProvider></React.StrictMode>,
);
