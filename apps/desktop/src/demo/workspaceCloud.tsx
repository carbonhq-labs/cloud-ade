import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import FirstLaunch from "@/components/onboarding/FirstLaunch";
import WorkspaceDialog from "@/components/cloud/WorkspaceDialog";
import { SharedAutomations } from "@/components/cloud/SharedAutomations";
import { SharedItems } from "@/components/cloud/SharedItems";
import ProfileMenu from "@/components/profile/ProfileMenu";
import { AccountSettings } from "@/components/settings/CloudPreferences";
import { ProviderSettings } from "@/components/cloud/Connections";
import OrganizationSettings from "@/components/settings/OrganizationSettings";
import WorkspaceSettings from "@/components/settings/WorkspaceSettings";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { cloudDialog, hasTaskAccess, isCloudConversation, useCloudAccount, openCloudSettings, openCloudTask } from "@/lib/workspaceCloud";
import { CloudTaskRows, CloudTaskChat } from "@/components/cloud/CloudTaskChat";
import "../App.css";
import "@/components/settings/settings.css";

const sections = ["General", "Members", "Projects", "Machines", "Issues", "Activity", "Reviews", "Usage", "Billing"] as const;
function Demo() {
  const [section, setSection] = useState<typeof sections[number] | "Profile" | "Models">("Profile");
  const { w, overview, ready, plan } = useCloudAccount();
  const { w: team } = useCloudAccount("tasks");
  const [selected, select] = useState("");
  useEffect(() => openCloudTask.subscribe(select), []);
  const task = team?.machines.find(m => m.id === selected && isCloudConversation(m, overview, team));
  useEffect(() => openCloudSettings.subscribe(tab => setSection(tab === "models" ? "Models" : tab === "personalProfile" ? "Profile" : tab === "workspaceBilling" ? "Billing" : tab === "workspaceMembers" ? "Members" : "Projects")), []);
  return <TooltipProvider><main className="h-dvh overflow-y-auto bg-background text-foreground">
    <div className="settings-page">
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <ProfileMenu profile={{ name: overview?.user.name ?? "Local", avatar: null }} onProfile={() => {}} onSettings={tab => setSection(tab === "models" ? "Models" : tab === "workspaceBilling" ? "Billing" : tab === "workspaceProjects" ? "Projects" : "Profile")} />
        <Button onClick={() => setSection("Profile")}>Profile</Button>
        {overview && !plan && <Button onClick={() => setSection("Billing")}>Billing</Button>}
        {plan && <Button onClick={() => setSection("Models")}>Models</Button>}
        {plan && <Button onClick={() => ready ? cloudDialog.emit({}) : setSection("Models")}>Open Carbon Cloud</Button>}
        <SharedItems collection="folder" /><SharedItems collection="space" /><SharedItems collection="issue" /><SharedAutomations />
      </div>
      {w && plan && <>
        <nav className="mb-6 flex flex-wrap gap-1">
          {sections.filter(s => s !== "Activity" || w.admin).map(s => <Button variant={s === section ? "secondary" : "ghost"} size="sm" key={s} onClick={() => setSection(s)}>{s}</Button>)}
        </nav>
      </>}
      {overview?.privateTasks && team && hasTaskAccess(team, overview) && <div className="mb-5 grid gap-3">
        <CloudTaskRows w={team} search="" selected={selected} />
        {task && <div className="flex h-[55dvh] rounded-2xl border border-border">
          <CloudTaskChat key={task.id} w={team} m={task} overview={overview} close={() => select("")} />
        </div>}
      </div>}
      {section === "Profile" || (!plan && section !== "Billing") ? <AccountSettings /> : section === "Models" ? <ProviderSettings /> :
        section === "Billing" && (overview?.hosted || overview?.sandbox) ? <OrganizationSettings section="workspaceBilling" /> :
        <WorkspaceSettings key={section} section={section} />}
    </div>
    <WorkspaceDialog />
  </main></TooltipProvider>;
}

createRoot(document.getElementById("root")!).render(<FirstLaunch><Demo /></FirstLaunch>);
