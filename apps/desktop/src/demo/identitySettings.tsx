import "./identityCloud";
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
    <main className="settings-page">
      <header className="settings-heading"><h1>Identity & access</h1></header>
      <div className="settings-body text-ui"><OrganizationSettings section="workspaceIdentity" /></div>
    </main>
  </TooltipProvider>
</React.StrictMode>);
