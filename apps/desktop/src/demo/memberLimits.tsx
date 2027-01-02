import "./memberLimitsCloud";
import React from "react";
import ReactDOM from "react-dom/client";
import Members from "@/components/settings/Members";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { loadOverview, restoreCloudSession, useCloudAccount } from "@/lib/workspaceCloud";
import "../App.css";
import "@/components/settings/settings.css";

await restoreCloudSession();
await loadOverview();

function Page() {
  const { w, overview } = useCloudAccount(true);
  return w && overview ? <Members w={w} overview={overview} embedded /> : null;
}

ReactDOM.createRoot(document.getElementById("root")!).render(<React.StrictMode>
  <TooltipProvider>
    <DemoThemeBar />
    <main className="settings-scroll h-dvh bg-background text-foreground">
      <div className="settings-page" data-page="workspaceMembers">
        <header className="settings-heading"><h1>Members</h1></header>
        <div className="settings-body text-ui"><Page /></div>
      </div>
    </main>
  </TooltipProvider>
</React.StrictMode>);
