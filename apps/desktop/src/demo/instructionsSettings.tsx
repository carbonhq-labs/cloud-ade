import "./instructionsCloud";
import React from "react";
import ReactDOM from "react-dom/client";
import InstructionsSettings from "@/components/settings/InstructionsSettings";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { loadOverview, restoreCloudSession } from "@/lib/workspaceCloud";
import type { Project } from "@/types/events";
import "../App.css";

const checkout = (path: string, name: string, remote: string | null): Project =>
  ({ path, name, remote, folders: [], icon: null, color: null, pinned: false, space: null, lastSelected: "" });
const projects = [
  checkout("/Users/demo/carbon", "carbonhq", "github.com/carbonhq-labs/ade"),
  checkout("/Users/demo/forge-app", "forge-app", "github.com/demo/forge-app"),
  checkout("/Users/demo/notes", "notes", null),
];

await restoreCloudSession();
await loadOverview();

ReactDOM.createRoot(document.getElementById("root")!).render(<React.StrictMode>
  <TooltipProvider>
    <DemoThemeBar />
    <main className="settings-page">
      <header className="settings-heading">
        <h1>Instructions</h1>
        <p className="text-ui text-muted-foreground">What agents follow in every new thread.</p>
      </header>
      <InstructionsSettings projects={projects} />
    </main>
  </TooltipProvider>
</React.StrictMode>);
