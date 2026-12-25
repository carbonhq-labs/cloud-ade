import { useState } from "react";
import ReactDOM from "react-dom/client";
import { canvasContent, newLayer, type Document, type Layer } from "@/components/canvases/document";
import { CanvasEditor } from "@/components/canvases/sdk/CanvasEditor";
import { openCanvasDocument } from "@/components/canvases/useCanvasDocument";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { DraftReplies, revisionOf } from "@/demo/canvasSdk/draftReplies";
import DemoThemeBar from "@/demo/ThemeBar";
import "../App.css";

/// What each step of an agent's draft costs a large open canvas (#179): the bytes sent for it, and
/// the longest the main thread was held while it landed. `?layers=N` sets the size, `?images=N`
/// adds N MB of embedded images, and `?run` measures at once and puts the results in the title.
/// Replies are made before the clock starts, so nothing of the stand-in server is timed.

const query = new URLSearchParams(location.search);
const count = Number(query.get("layers")) || 1000;
const megabytes = Number(query.get("images")) || 0;
const file = { project: "/Users/demo/carbon", folder: "", name: "Draft" };
const projects = [{ name: "Demo", path: file.project, folders: [], icon: null, color: null, pinned: false, space: null, lastSelected: "", remote: null }];

function build(): Document {
  const elements: Layer[] = [];
  const add = (kind: Layer["kind"], parent: Layer | null, x: number, y: number, name: string, text = "") => {
    const l = newLayer(kind, "page-1", parent?.id ?? null, x, y);
    Object.assign(l, { id: name.replace(" ", "-"), name, ...(kind === "Text" && { text }) });
    if (kind === "Text") l.style.width = "max-content";
    elements.push(l);
    return l;
  };
  for (let f = 0; elements.length < count; f++) {
    const frame = add("Frame", null, (f % 20) * 440, Math.floor(f / 20) * 800, `Frame ${f}`);
    Object.assign(frame.style, { width: "390px", height: "720px" });
    for (let i = 0; i < 49 && elements.length < count; i++) {
      const l = add(i % 2 ? "Text" : "Rectangle", frame, 16 + (i % 4) * 90, 16 + Math.floor(i / 4) * 56, `Layer ${f}-${i}`, `Label ${i}`);
      if (l.kind === "Rectangle") Object.assign(l.style, { width: "80px", height: "48px" });
    }
  }
  // Noise, so gzip cannot shrink the images any more than it can real ones. Never drawn, only carried.
  for (let i = 0; i < megabytes; i++) {
    const noise = new Uint8Array(3 << 18);
    for (let at = 0; at < noise.length; at += 65536) crypto.getRandomValues(noise.subarray(at, at + 65536));
    let binary = "";
    for (let at = 0; at < noise.length; at += 8192) binary += String.fromCharCode(...noise.subarray(at, at + 8192));
    const photo = add("Rectangle", null, 440 * 20 + i * 200, 0, `Photo ${i}`);
    photo.effects[0].fields = { ...photo.effects[0].fields, type: "Image", image: "data:image/png;base64," + btoa(binary) };
  }
  return { version: 1, pages: [{ id: "page-1", name: "Screens", background: "#e4e2dd" }], elements, tokens: [] };
}

const patch = (id: string, change: (l: Layer) => Partial<Layer>) => (d: Document): Document => ({
  ...d,
  elements: d.elements.map((l) => (l.id === id ? { ...l, ...change(l) } : l)),
});
const agent: [name: string, apply: (d: Document) => Document][] = [
  ["first step: one text", patch("Layer-0-1", () => ({ text: "Good evening" }))],
  ["one text", patch("Layer-0-3", () => ({ text: "Good night" }))],
  ["one more text", patch("Layer-0-5", () => ({ text: "Good morning" }))],
  ["one new layer", (d) => ({ ...d, elements: [...d.elements, { ...newLayer("Rectangle", "page-1", "Frame-0", 40, 640), id: "new-1", name: "New" }] })],
  ["a layer added at the bottom", (d) => ({ ...d, elements: [d.elements[0], { ...newLayer("Rectangle", "page-1", "Frame-0", 90, 640), id: "new-2", name: "New" }, ...d.elements.slice(1)] })],
  ...(megabytes ? [["an image layer moved", patch("Photo-0", (l) => ({ x: l.x + 10 }))] as [string, (d: Document) => Document]] : []),
];

async function wire(text: string) {
  if (text.length < 1 << 20) return text;
  const packed = new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
  let binary = "";
  for (let i = 0; i < packed.length; i += 8192) binary += String.fromCharCode(...packed.subarray(i, i + 8192));
  return "gzip:" + btoa(binary);
}

/** The answers to the read a step sets off, by what the reader says it holds: parsed when asked for, as a socket's frame is. */
let ready: { whole: string; steps: string } | null = null;
let sent = 0;

(window as unknown as { __TAURI_EVENT_PLUGIN_INTERNALS__: unknown }).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
(window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  transformCallback: () => 1,
  invoke: async (outer: string, outerArgs: Record<string, unknown>) => {
    const wrapped = outer === "server_invoke";
    const cmd = wrapped ? (outerArgs.cmd as string) : outer;
    const args = (wrapped ? outerArgs.args : outerArgs) as Record<string, unknown>;
    if (cmd === "read_canvas_document") {
      const unchanged = args.known === saved.revision;
      const draft = ready && (args.knownDraft ? ready.steps : ready.whole);
      if (!draft) return unchanged ? { unchanged: true } : saved.wire;
      const reply = JSON.stringify(unchanged ? { unchanged: true } : { content: saved.wire }).slice(0, -1) + "," + draft.slice(1);
      sent += reply.length;
      return JSON.parse(reply);
    }
    if (cmd === "list_session_index_items") return [{ sessionId: "demo-claude", harness: "claude_code" }];
    if (cmd === "list_servers") return [];
    if (cmd.startsWith("plugin:event|")) return 1;
    return null;
  },
};

const text = canvasContent(build());
const saved = { text, wire: await wire(text), revision: await revisionOf(text) };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The longest gap between turns of the main thread until `stop`, drawing included. WebKit reports no long tasks. */
function watchThread() {
  const channel = new MessageChannel();
  let last = performance.now(), longest = 0, live = true;
  channel.port1.onmessage = () => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
    if (live) channel.port2.postMessage(0);
  };
  channel.port2.postMessage(0);
  return () => {
    live = false;
    channel.port1.close();
    return Math.round(longest * 10) / 10;
  };
}

async function measure(report: (line: string) => void) {
  const session = openCanvasDocument(file);
  const results: Record<string, unknown>[] = [];
  const time = async (name: string, expected: string) => {
    await sleep(400);
    sent = 0;
    const stop = watchThread();
    await sleep(30);
    const start = performance.now();
    await session.load(true);
    const landed = Math.round(performance.now() - start);
    await sleep(700);
    const longest = stop();
    const right = !expected || canvasContent(session.get().preview!) === expected;
    results.push({ name, bytes: sent, longestMs: longest, landedMs: landed, ...(!right && { WRONG: true }) });
    report(`${right ? "" : "WRONG "}${name}: ${sent.toLocaleString()} bytes, longest block ${longest} ms, landed in ${landed} ms`);
  };
  const replies = new DraftReplies(wire);
  const answer = async (draft: string, held: string) => {
    const [whole, steps] = [await replies.reply(saved.text, draft, {}), await replies.reply(saved.text, draft, { knownDraft: held })];
    const rest = { owner: "demo-claude", merges: true };
    ready = { whole: JSON.stringify({ ...whole, ...rest }), steps: JSON.stringify({ ...steps, ...rest }) };
  };
  await time("nothing changed", "");
  let content = saved.text, doc = JSON.parse(saved.text) as Document;
  for (const [name, apply] of agent) {
    const before = await revisionOf(content);
    doc = apply(doc);
    content = canvasContent(doc);
    await answer(content, before);
    await time(name, content);
  }
  await answer(content, await revisionOf(content));
  await time("window focused, draft unchanged", content);
  return { layers: count, imageMB: megabytes, savedBytes: saved.wire.length, results };
}

function Demo() {
  const [lines, setLines] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const run = async () => {
    setRunning(true);
    setLines([]);
    // Lines drawn as they came would be timed with the next step.
    const out: string[] = [];
    const results = await measure((line) => out.push(line)).catch((error) => ({ error: String(error) }));
    setLines(out);
    setRunning(false);
    (window as unknown as { __results: unknown }).__results = results;
    document.title = "done " + JSON.stringify(results);
  };
  start = run;
  return (
    <TooltipProvider>
      <div className="app-shell flex h-screen flex-col bg-background">
        <div className="flex items-center gap-2 border-b border-border px-3 py-2 text-ui">
          <strong>Draft steps</strong>
          <span className="text-muted-foreground">{count.toLocaleString()} layers{megabytes ? `, ${megabytes} MB of images` : ""}</span>
          <Button size="sm" variant="outline" className="ml-auto" disabled={running} onClick={() => void run()}>
            {running ? "Measuring…" : "Measure"}
          </Button>
        </div>
        {lines.length > 0 && <pre className="border-b border-border px-3 py-2 text-xs">{lines.join("\n")}</pre>}
        <div className="flex min-h-0 flex-1">
          <CanvasEditor rememberView file={file} projects={projects} collapsed={false} sidebarStyle={{ width: 240 }} />
        </div>
        <DemoThemeBar />
      </div>
    </TooltipProvider>
  );
}

let start: (() => Promise<void>) | undefined;
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(<Demo />);
if (query.has("run")) {
  while (!openCanvasDocument(file).get().doc) await sleep(50);
  await sleep(1500);
  await start?.();
}
