import React from "react";
import ReactDOM from "react-dom/client";
import { CanvasLibrary, CanvasTabs } from "@/components/canvases/CanvasLibrary";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { useCanvasLibrary } from "@/hooks/useCanvasLibrary";
import type { Project } from "@/types/events";
import "../App.css";

// The canvas dashboard over a faked project, for judging the cards and for renaming from a card's
// ⋯ menu or a tab (CBN-335). "Empty" is taken. The pictures come from the canvas's server in the
// app, and are drawn here.

const project = "/Users/demo/carbon";
const projects: Project[] = [{ name: "carbon", path: project, folders: [], icon: null, color: null, pinned: false, space: null, lastSelected: "" } as unknown as Project];

const svg = (width: number, height: number, body: string) =>
  "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">${body}</svg>`);
const day = 86_400_000;
const docs = new Map<string, { picture: string | null; modified: number }>([
  ["Card", {
    picture: svg(640, 400, '<rect width="640" height="400" rx="24" fill="#ff7a45"/><text x="40" y="90" font-family="system-ui" font-size="48" font-weight="600" fill="#fff">First page</text>'),
    modified: Date.now() - 60_000,
  }],
  ["Tall phone", { picture: svg(390, 844, '<rect width="390" height="844" rx="40" fill="#2f6bff"/>'), modified: Date.now() - day }],
  ["Wide strip", { picture: svg(2400, 300, '<rect width="2400" height="300" fill="#7c5cff"/>'), modified: Date.now() - day }],
  ["Empty", { picture: null, modified: Date.now() - 2 * day }],
]);

(window as unknown as { __TAURI_EVENT_PLUGIN_INTERNALS__: unknown }).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
(window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  transformCallback: () => 1,
  invoke: async (outer: string, outerArgs: Record<string, unknown>) => {
    const wrapped = outer === "server_invoke";
    const cmd = wrapped ? (outerArgs.cmd as string) : outer;
    const args = (wrapped ? outerArgs.args : outerArgs) as Record<string, unknown>;
    if (cmd === "canvas_library")
      return { folders: [], canvases: [...docs].map(([name, { modified }]) => ({ folder: "", name, modified, archived: false })) };
    if (cmd === "canvas_thumbnail") return docs.get(String(args.name))?.picture ?? null;
    if (cmd === "change_canvas_library") {
      const action = args.action as { kind: string; name: string; to: string };
      if (action.kind !== "rename") throw Error("The demo only renames.");
      const to = action.to.trim();
      if (to !== action.name && docs.has(to)) throw Error(`A canvas named ${to} already exists here`);
      const entry = docs.get(action.name);
      if (!entry) throw Error("No such canvas.");
      docs.delete(action.name);
      docs.set(to, { ...entry, modified: Date.now() });
      console.log("rename", action.name, "→", to);
      return to;
    }
    if (cmd === "list_servers") return [];
    if (cmd.startsWith("plugin:event|")) return 1;
    return null;
  },
};

function Demo() {
  const library = useCanvasLibrary(projects, true);
  return (
    <div className="app-shell relative flex h-screen flex-col bg-background" style={{ "--titlebar-h": "0px" } as React.CSSProperties}>
      <DemoThemeBar />
      <div className="flex h-9 shrink-0 items-center px-2">
        <CanvasTabs library={library} alignX={0} />
      </div>
      <div className="flex min-h-0 flex-1">
        <CanvasLibrary library={library} projects={projects} collapsed={false} visible
          onAttach={() => {}} onSidebarWidth={() => {}} />
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <TooltipProvider>
    <Demo />
  </TooltipProvider>,
);
