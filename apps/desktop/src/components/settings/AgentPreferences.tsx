import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import InstructionsSettings from "./InstructionsSettings";
import { agentKey, readAgentPreferences, validEmail, validPrefix, type AgentPreferences as Preferences, type PrDefaults } from "@/lib/agentPreferences";
import { orgDefaults, prFeedbackChanged } from "@/lib/prFeedback";
import { hasPrivateWorkflows, managedCloud, openCloudSettings, selectWorkspace, useCloudAccount, type Overview, type Workspace } from "@/lib/workspaceCloud";
import type { Project } from "@/types/events";
import { GitOrg, GitYou, ScopeTabs } from "./GitSettings";
import { ReviewForm } from "./Reviews";
import ReviewRepositories from "./ReviewRepositories";
import SettingRow from "./SettingRow";

type Section = "instructions" | "git" | "reviewRepositories" | "reviewAgent";

function PreferencesForm({ user, org }: { user?: string; org: PrDefaults | null }) {
  const [saved, setSaved] = useState(() => readAgentPreferences(user));
  const [value, setValue] = useState(saved);
  const [status, setStatus] = useState("");
  const valid = validPrefix(value.prefix) && validEmail(value.email);
  const change = (patch: Partial<Preferences>) => {
    setStatus("");
    setValue(prev => ({ ...prev, ...patch }));
  };
  return <form className="settings-stack text-ui" onSubmit={event => {
    event.preventDefault();
    if (!valid) return;
    const next = { ...value, git: true };
    try {
      localStorage.setItem(agentKey(user), JSON.stringify(next));
      setSaved(next);
      setValue(next);
      prFeedbackChanged();
      setStatus("Saved on this device.");
    } catch { setStatus("Couldn’t save these settings. Allow local storage and try again."); }
  }}>
    <GitYou value={value} change={change} org={org} />
    <div className="flex items-center justify-end gap-2">
      <p className="mr-auto text-muted-foreground" role="status">{status}</p>
      {value !== saved && <Button size="sm" variant="ghost" type="button" onClick={() => { setValue(saved); setStatus(""); }}>Cancel</Button>}
      <Button size="sm" type="submit" disabled={value === saved || !valid}>Save changes</Button>
    </div>
  </form>;
}

/** Review › Agent config: one repository at a time, its agent, instructions, filters and limit. */
function ReviewProjects({ w, overview }: { w: Workspace; overview: Overview }) {
  const [picked, setPicked] = useState("");
  const projects = w.projects.filter(p => p.creator === overview.user.id && p.repo && !p.archived && (!overview.hosted || p.audience === "private"));
  const project = projects.find(p => p.id === picked) ?? projects[0];
  return <section className="settings-section text-ui">
    <header>
      <h2>Review agent</h2>
      <p className="text-muted-foreground">Set instructions, filters and a daily limit per repository. Choose a review mode to save changes.</p>
    </header>
    <div className="settings-card settings-rows">
      {overview.workspaces.length > 1 && <SettingRow id="review-workspace" label="Workspace" asGroup>
        <SelectField label="Workspace" value={w.id} options={overview.workspaces.map(item => ({ value: item.id, label: item.name }))}
          roundedMenu size="sm" onChange={selectWorkspace} />
      </SettingRow>}
      {!projects.length ? <div className="flex items-center justify-between gap-2">
        <p>Reviews need a GitHub project you own.</p>
        <Button type="button" variant="outline" size="sm" onClick={() => openCloudSettings.emit("workspaceProjects")}>Add project</Button>
      </div> : <SettingRow id="review-project" label="Repository" asGroup>
        <SelectField label="Repository" size="sm" roundedMenu className="max-w-72" value={project!.id} onChange={setPicked}
          options={projects.map(p => ({ value: p.id, label: p.repo }))} />
      </SettingRow>}
    </div>
    {project && <ReviewForm key={project.id} w={w} overview={overview} project={project} agentOnly />}
  </section>;
}

export default function AgentPreferences({ section, projects = [] }: { section: Section; projects?: Project[] }) {
  const { w, overview } = useCloudAccount(true);
  const user = overview?.user.id;
  if (section === "reviewRepositories" || section === "reviewAgent") {
    if (!w?.plan || !overview || overview.sandbox || (overview.hosted && (!w.owner || !hasPrivateWorkflows(overview)))) {
      return <div className="settings-card settings-rows text-ui"><div className="flex flex-wrap items-center justify-between gap-2">
        <p>{!managedCloud ? "Reviews require Carbon Cloud." : !user ? "Sign in to configure Cloud reviews." :
          !w?.plan ? "Reviews require an active Cloud plan." : "Reviews are unavailable in this workspace."}</p>
        {managedCloud && <Button size="sm" variant="outline" onClick={() => openCloudSettings.emit(user ? "workspaceBilling" : "personalProfile")}>{user ? "Billing" : "Profile"}</Button>}
      </div></div>;
    }
    if (section === "reviewRepositories") return <ReviewRepositories key={JSON.stringify([user, w.id])} w={w} overview={overview} />;
    return <ReviewProjects key={JSON.stringify([user, w.id, section])} w={w} overview={overview} />;
  }
  if (section === "instructions") return <InstructionsSettings key={user ?? ""} projects={projects} />;
  const form = <PreferencesForm key={user ?? ""} user={user} org={orgDefaults(w)} />;
  // Org defaults are a paid workspace's, like its other settings: Cloud answers `git` only for one.
  if (!w?.git) return form;
  return <GitScopes w={w} overview={overview} you={form} />;
}

/// The Git page under a workspace: your own settings, or the workspace's defaults.
function GitScopes({ w, overview, you }: { w: Workspace; overview?: Overview; you: ReactNode }) {
  const [scope, setScope] = useState<"you" | "org">("you");
  return <div className="settings-stack">
    <ScopeTabs scope={scope} onScope={setScope} />
    {scope === "you" ? you : <GitOrg key={w.id} w={w} hosted={!!overview?.hosted} />}
  </div>;
}
