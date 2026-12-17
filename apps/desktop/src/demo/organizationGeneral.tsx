import "./organizationCloud";
import React from "react";
import ReactDOM from "react-dom/client";
import OrganizationSettings from "@/components/settings/OrganizationSettings";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { loadOverview, restoreCloudSession } from "@/lib/workspaceCloud";
import "../App.css";
import "@/components/settings/settings.css";

await restoreCloudSession();
await loadOverview();

ReactDOM.createRoot(document.getElementById("root")!).render(<React.StrictMode>
  <TooltipProvider>
    <DemoThemeBar />
    <main className="settings-scroll h-dvh bg-background text-foreground">
      <div className="settings-page" data-page="workspace">
        <header className="settings-heading"><h1>Organization</h1></header>
        <div className="settings-body text-ui"><OrganizationSettings section="workspace" /></div>
      </div>
    </main>
  </TooltipProvider>
</React.StrictMode>);
