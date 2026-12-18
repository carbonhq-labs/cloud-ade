import "./reviewCloud";
import React from "react";
import ReactDOM from "react-dom/client";
import AgentPreferences from "@/components/settings/AgentPreferences";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { loadOverview, restoreCloudSession } from "@/lib/workspaceCloud";
import "../App.css";

await restoreCloudSession();
await loadOverview();

ReactDOM.createRoot(document.getElementById("root")!).render(<React.StrictMode>
  <TooltipProvider>
    <DemoThemeBar />
    <main className="settings-page">
      <header className="settings-heading">
        <h1>Agent config</h1>
        <p className="text-ui text-muted-foreground">How Carbon reviews, what it skips, and what it follows</p>
      </header>
      <div className="settings-body text-ui"><AgentPreferences section="reviewAgent" /></div>
    </main>
  </TooltipProvider>
</React.StrictMode>);
