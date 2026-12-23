import React, { useState } from "react";
import ReactDOM from "react-dom/client";

import ProjectsSettings from "@/components/settings/ProjectsSettings";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import type { Project } from "@/types/events";
import "../App.css";
import "@/components/settings/settings.css";

/// Settings → Projects over faked projects: one with no icon, one with a
/// picked icon, one with an uploaded image. Saves take 400ms, and the line
/// under the list says what each one sent. `?fail` refuses them.
(window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  invoke: async () => { throw new Error("demo: no server"); },
};

const canvas = document.createElement("canvas");
canvas.width = canvas.height = 64;
const ctx = canvas.getContext("2d")!;
ctx.fillStyle = "#e0592a";
ctx.fillRect(0, 0, 64, 64);
ctx.fillStyle = "#fff";
ctx.beginPath();
ctx.arc(32, 32, 16, 0, Math.PI * 2);
ctx.fill();

const project = (name: string, icon: string | null = null, color: string | null = null, days = 0): Project => ({
  path: `/Users/me/code/${name}`, name, icon, color, folders: [], pinned: false, space: null, remote: `github.com/acme/${name}`,
  lastSelected: new Date(Date.now() - days * 864e5).toISOString(),
});

function Demo() {
  const [projects, setProjects] = useState([
    project("website"), project("api", "rocket", "blue", 1), project("brand", canvas.toDataURL("image/png"), "gray", 2),
    project("a-project-with-quite-a-long-name", null, null, 3),
  ]);
  const [said, setSaid] = useState<string[]>([]);
  return <main className="settings-page">
    <header className="settings-heading"><h1>Projects</h1></header>
    <div className="settings-body text-ui">
      <ProjectsSettings projects={projects} actions={{
        onAttached: () => {}, onRemove: () => {}, onRestore: async () => {},
        deleted: [{ project: project("old-site", "heart", "pink", 9), deleted: Date.now() - 864e5 }],
        onUpdate: async (path, edit) => {
          await new Promise(done => setTimeout(done, 400));
          if (location.search.includes("fail")) throw new Error("This Mac could not save the project.");
          setSaid(list => [...list, `${edit.name}: ${edit.icon?.slice(0, 24) ?? "default"} ${edit.color ?? ""}`]);
          setProjects(list => list.map(p => p.path === path ? { ...p, icon: edit.icon, color: edit.color } : p));
        },
      }} />
      <pre data-said className="mt-4 text-xs text-muted-foreground">{said.join("\n")}</pre>
    </div>
  </main>;
}

ReactDOM.createRoot(document.getElementById("root")!).render(<React.StrictMode>
  <TooltipProvider>
    <DemoThemeBar />
    <Demo />
  </TooltipProvider>
</React.StrictMode>);
