import React, { useState } from "react";
import ReactDOM from "react-dom/client";
import { CanvasEditor } from "@/components/canvases/CanvasEditor";
import { CanvasComposer } from "@/components/canvases/CanvasComposer";
import { Button } from "@/components/ui/button";
import DictateControl from "@/components/composer/DictateControl";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CanvasComposerSlot, useCanvasChat } from "@/lib/canvasChat";
import { canvasKey } from "@/lib/canvasFile";
import DemoThemeBar from "@/demo/ThemeBar";
import type { ApprovalPolicy, Attachment, Effort, Model, SessionIndexItem } from "@/types/events";
import "../App.css";

const file = { project: "/Users/demo/carbon", folder: "", name: "Home" };
/// A running engine's canvas, so the page in the frame is the real one:
/// `?design=<id>&engine=<port>&key=<token>`, as `canvas_open` answers them.
const engine = new URLSearchParams(location.search);

const sessions = [
  { sessionId: "s-ruler", title: "Fix top ruler number spacing" },
  { sessionId: "s-tokens", title: "Port the colour tokens" },
].map((s) => ({ ...s, projectPath: file.project, cwd: file.project, harness: "codex", branch: null, worktreeName: "canvas-ruler", hidden: false, archived: false }) as unknown as SessionIndexItem);

const attachment = (path: string): Attachment => ({
  path,
  name: path.split("/").pop()!,
  mimeType: "text/plain",
  size: 2048,
  isImage: false,
  preview: null,
});

(window as unknown as { __TAURI_EVENT_PLUGIN_INTERNALS__: unknown }).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
  unregisterListener: () => {},
};
(window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  transformCallback: () => 1,
  invoke: async (outer: string, outerArgs: Record<string, unknown>) => {
    const wrapped = outer === "server_invoke";
    const cmd = wrapped ? (outerArgs.cmd as string) : outer;
    const args = (wrapped ? outerArgs.args : outerArgs) as Record<string, unknown>;
    if (cmd === "canvas_snapshot") return { ...attachment("ask.png"), isImage: true, preview: "data:image/png;base64," + args.png };
    if (cmd === "list_slash_commands") return [{ name: "review", description: "Review the changes", argumentHint: "", aliases: [] }];
    if (cmd === "list_mcp_mentions") return [{ name: "design", scope: "project" }];
    if (cmd === "warm_file_index") return null;
    if (cmd === "canvas_open") {
      if (!engine.has("engine")) throw "Name a running engine in the address to see the editor here.";
      return { path: "Home", design: engine.get("design"), port: Number(engine.get("engine")), token: engine.get("key") };
    }
    if (cmd === "canvas_editor_port") return args.port;
    if (cmd === "save_canvas_exports") {
      console.log("exports", (args.files as { name: string }[]).map((f) => f.name).join(", "));
      return null;
    }
    if (cmd === "list_session_index_items") return sessions;
    if (cmd === "read_attachments") return (args.paths as string[]).map(attachment);
    if (cmd === "plugin:dialog|open") return ["/Users/demo/notes/ruler-spec.md"];
    if (cmd === "paste_attachments") return [];
    if (cmd === "search_files" || cmd === "list_servers" || cmd === "list_open_apps") return [];
    if (cmd.startsWith("plugin:event|")) return 1;
    throw new Error(`demo: nothing stubbed for ${cmd}`);
  },
};

const demoModels: Model[] = [
  { id: "gpt56_sol", label: "GPT-5.6 Sol", efforts: ["low", "medium", "high"], defaultEffort: "medium", arg: "gpt-5.6-sol", provider: "", acceptsImages: true, secondary: false, supportsFast: false },
  { id: "gpt56_luna", label: "GPT-5.6 Luna", efforts: [], defaultEffort: null, arg: "gpt-5.6-luna", provider: "", acceptsImages: true, secondary: false, supportsFast: false },
];

const widths = { Wide: "100%", Medium: "1100px", Narrow: "760px", Tight: "380px" } as const;

function Demo() {
  const dock = useCanvasChat(canvasKey(file))!;
  const [width, setWidth] = useState<keyof typeof widths>((engine.get("width") as keyof typeof widths | null) ?? "Wide");
  const [busy, setBusy] = useState(false);
  const [fail, setFail] = useState(false);
  const [modelId, setModelId] = useState(demoModels[0].id);
  const [effort, setEffort] = useState<Effort | null>("medium");
  const [permissionMode, setPermissionMode] = useState<ApprovalPolicy>("auto");
  const [log, setLog] = useState<string[]>([]);
  const composer = (
    <CanvasComposer
      file={file}
      dock={dock}
      items={sessions}
      cwd={file.project}
      harness="codex"
      issueTrackers={{ linear: false, github: false }}
      transcript={() => (
        <div className="h-full overflow-auto p-3">
          {log.filter(line => line.startsWith(dock.active + ":")).map((line, index) =>
            <p key={index}>{line.slice(dock.active.length + 2)}</p>)}
        </div>
      )}
      modelTakesImages
      busy={busy}
      send={async (text, attachments, annotations) => {
        await new Promise((r) => setTimeout(r, 600));
        if (fail) throw Error("This conversation is no longer available.");
        if (!dock.open) dock.setOpen(true);
        dock.sent(dock.active);
        setLog((l) => [...l, `${dock.active}: ${text} [${[...attachments.map(a => a.name), ...annotations.map(a => a.note)].join(", ")}]`]);
        return dock.active;
      }}
      onStop={async () => setBusy(false)}
      onOpenInTasks={() => setLog((l) => [...l, `open in Tasks: ${dock.active}`])}
      dictation={
        <DictateControl state="idle" level={0} savedAudio={null} onStart={() => setLog((l) => [...l, "dictate"])}
          onStop={() => {}} onCancel={() => {}} onRetry={() => {}} onReveal={() => {}} />
      }
      dictating={false}
      onCancelRecording={() => false}
      appError={null}
      onDismissAppError={() => {}}
      picker={{
        models: demoModels, modelId, effort, fast: false, fastNote: null, permissionMode,
        contextUsage: { used: 42000, max: 200000 }, loadingModels: false,
        onPick: pick => {
          if (pick.modelId) setModelId(pick.modelId);
          if (pick.effort !== undefined) setEffort(pick.effort);
          if (pick.permissionMode) setPermissionMode(pick.permissionMode);
        },
        onRefreshModels: () => {}, onReloadModels: () => {}, onSeedProvider: () => {},
      }}
    />
  );
  return (
    <TooltipProvider>
      <div className="app-shell relative flex h-screen flex-col bg-background">
        <div className="flex flex-wrap items-center gap-2 border-b border-hairline px-3 py-2 text-ui">
          {(Object.keys(widths) as (keyof typeof widths)[]).map((w) => (
            <Button key={w} size="sm" variant={w === width ? "default" : "outline"} onClick={() => setWidth(w)}>
              {w}
            </Button>
          ))}
          <Button size="sm" variant={busy ? "default" : "outline"} onClick={() => setBusy(!busy)}>
            Turn running
          </Button>
          <Button size="sm" variant={fail ? "default" : "outline"} onClick={() => setFail(!fail)}>
            Fail sends
          </Button>
          <span data-testid="log" className="truncate text-muted-foreground">
            {log.at(-1) ?? "Nothing sent yet"}
          </span>
        </div>
        <div className="flex min-h-0 flex-1">
          <div className="flex min-h-0 border-r border-hairline" style={{ width: widths[width] }}>
            <CanvasComposerSlot.Provider value={composer}>
              <CanvasEditor file={file} />
            </CanvasComposerSlot.Provider>
          </div>
        </div>
        <div className="shrink-0 [&>div]:static [&>div]:flex-row [&>div]:items-center">
          <DemoThemeBar />
        </div>
      </div>
    </TooltipProvider>
  );
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Demo />
  </React.StrictMode>,
);
