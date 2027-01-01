import { useTranslate, translate } from "@/lib/i18n";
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
import ReviewRules from "./ReviewRules";
import SettingRow from "./SettingRow";

type Section = "instructions" | "git" | "reviewRepositories" | "reviewAgent";

function PreferencesForm({ user, org }: { user?: string; org: PrDefaults | null }) {
  const tr = useTranslate();
  const [saved, setSaved] = useState(() => readAgentPreferences(user));
  const [value, setValue] = useState(saved);
  const [status, setStatus] = useState("");
  const valid = validPrefix(value.prefix) && validEmail(value.email);
  // Until a first save nothing is added to a thread, so the values shown can be saved as they are.
  const unused = !saved.git && !org;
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
      setStatus(translate("Saved on this device."));
    } catch { setStatus(translate("Couldn’t save these settings. Allow local storage and try again.")); }
  }}>
    <GitYou value={value} change={change} org={org} />
    <div className="flex items-center justify-end gap-2">
      <p className="mr-auto text-muted-foreground" role="status">{status || (unused && tr("Threads don’t follow these yet. Save to start."))}</p>
      {value !== saved && <Button size="sm" variant="ghost" type="button" onClick={() => { setValue(saved); setStatus(""); }}>{tr("Cancel")}</Button>}
      <Button size="sm" type="submit" disabled={(value === saved && !unused) || !valid}>{tr("Save changes")}</Button>
    </div>
  </form>;
}

/** Review › Agent config: one repository at a time, its agent, instructions, filters and limit. */
/// Agent config: one repository's mode and guides, then the workspace's review rules.
function ReviewProjects({ w, overview }: { w: Workspace; overview: Overview }) {
  const tr = useTranslate();
  const [picked, setPicked] = useState("");
  const projects = w.projects.filter(p => p.creator === overview.user.id && p.repo && !p.archived && (!overview.hosted || p.audience === "private"));
  const project = projects.find(p => p.id === picked) ?? projects[0];
  const workspaces = overview.workspaces.length > 1 && <SettingRow id="review-workspace" label="Workspace" asGroup>
    <SelectField label={tr("Workspace")} value={w.id} options={overview.workspaces.map(item => ({ value: item.id, label: item.name }))}
      roundedMenu size="sm" variant="ghost" onChange={selectWorkspace} />
  </SettingRow>;
  const heading = <header>
    <h2>{tr("Reviews")}</h2>
    <p className="text-muted-foreground">{tr("When Carbon reviews pull requests in a repository")}</p>
  </header>;
  return <>
    {project ? <ReviewForm key={project.id} w={w} overview={overview} project={project} agentOnly heading={heading} picker={<>
      {workspaces}
      <SettingRow id="review-project" label="Repository" asGroup description={tr("Mode, daily limit and guides apply to this repository.")}>
        <SelectField label={tr("Repository")} size="sm" variant="ghost" roundedMenu className="max-w-72" value={project.id} onChange={setPicked}
          options={projects.map(p => ({ value: p.id, label: p.repo }))} />
      </SettingRow>
    </>} /> : <section className="settings-section">
      {heading}
      <div className="settings-card settings-rows">
        {workspaces}
        <div className="flex items-center justify-between gap-2">
          <p>{tr("Reviews need a GitHub project you own.")}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => openCloudSettings.emit("workspaceProjects")}>{tr("Add project")}</Button>
        </div>
      </div>
    </section>}
    <ReviewRules w={w} overview={overview} projects={projects} />
  </>;
}

export default function AgentPreferences({ section, projects = [] }: { section: Section; projects?: Project[] }) {
  const tr = useTranslate();
  const { w, overview } = useCloudAccount(true);
  const user = overview?.user.id;
  if (section === "reviewRepositories" || section === "reviewAgent") {
    if (!w?.plan || !overview?.codeReviews || overview.sandbox || (overview.hosted && (!w.owner || !hasPrivateWorkflows(overview)))) {
      return <div className="settings-card settings-rows text-ui"><div className="flex flex-wrap items-center justify-between gap-2">
        <p>{!managedCloud ? tr("Reviews require Carbon Cloud.") : !user ? tr("Sign in to configure Cloud reviews.") :
          !w?.plan ? tr("Reviews require an active Cloud plan.") : tr("Reviews are unavailable in this workspace.")}</p>
        {managedCloud && <Button size="sm" variant="outline" onClick={() => openCloudSettings.emit(user ? "workspaceBilling" : "personalProfile")}>{user ? tr("Billing") : tr("Profile")}</Button>}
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
