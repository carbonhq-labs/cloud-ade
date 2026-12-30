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
      <div className="settings-page" data-page="workspaceCloud">
        <header className="settings-heading"><h1>Cloud</h1></header>
        <div className="settings-body text-ui"><OrganizationSettings section="workspaceCloud" /></div>
      </div>
    </main>
  </TooltipProvider>
</React.StrictMode>);
