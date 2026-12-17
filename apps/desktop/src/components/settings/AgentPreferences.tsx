import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import InstructionsSettings from "./InstructionsSettings";
import { agentKey, readAgentPreferences, validPrefix, type AgentPreferences as Preferences } from "@/lib/agentPreferences";
import { hasPrivateWorkflows, managedCloud, openCloudSettings, selectWorkspace, useCloudAccount, type Overview, type Workspace } from "@/lib/workspaceCloud";
import type { Project } from "@/types/events";
import { ReviewForm } from "./Reviews";
import ReviewRepositories from "./ReviewRepositories";
import SettingRow from "./SettingRow";

type Section = "instructions" | "git" | "reviewRepositories" | "reviewAgent";
type Editor = { value: Preferences; change: (patch: Partial<Preferences>) => void };

function Git({ value, change }: Editor) {
  return <>
    <section className="settings-section">
      <header><h2>Commits</h2>
        <p className="text-ui text-muted-foreground">These are instructions for the agent in new local threads and the Commit and Create PR buttons. Your Git configuration stays unchanged.</p>
      </header>
      <div className="settings-card settings-rows">
        <SettingRow id="commit-author" asGroup label="Commit author" description="Use the identity configured in Git.">
          <SelectField label="Commit author" roundedMenu size="sm" value={value.author} onChange={author => change({ author })}
            options={[{ value: "default", label: "Agent default" }, { value: "me", label: "You" }, { value: "coauthor", label: "You, agent co-author" }]} />
        </SettingRow>
        <SettingRow id="signed-commits" label="Signed commits" description="Ask the agent to sign with your existing Git key and stop if signing fails.">
          <Switch id="signed-commits" checked={value.sign} onCheckedChange={sign => change({ sign })} />
        </SettingRow>
      </div>
    </section>
    <section className="settings-section">
      <h2>Branches and pull requests</h2>
      <div className="settings-card settings-rows">
        <SettingRow id="branch-prefix" label="Branch prefix" description={validPrefix(value.prefix)
          ? "For branches the agent creates. Carbon’s worktree names stay unchanged."
          : "Use lowercase letters, numbers and interior hyphens."}>
          <div className="flex items-center gap-1">
            <Input id="branch-prefix" className="w-36" value={value.prefix} placeholder="No prefix" maxLength={48}
              aria-invalid={!validPrefix(value.prefix)} onChange={e => change({ prefix: e.target.value })} />
            <span className="text-muted-foreground">/</span>
          </div>
        </SettingRow>
        <SettingRow id="pull-request-mode" label="Pull requests" asGroup description="How the agent should open a pull request when you ask for one.">
          <SelectField label="Pull requests" roundedMenu size="sm" value={value.pull} onChange={pull => change({ pull })}
            options={[{ value: "default", label: "Agent default" }, { value: "ready", label: "Ready for review" }, { value: "draft", label: "Draft" }]} />
        </SettingRow>
      </div>
    </section>
  </>;
}

function PreferencesForm({ user }: { user?: string }) {
  const [saved, setSaved] = useState(() => readAgentPreferences(user));
  const [value, setValue] = useState(saved);
  const [status, setStatus] = useState("");
  const change = (patch: Partial<Preferences>) => {
    setStatus("");
    setValue(prev => ({ ...prev, ...patch }));
  };
  return <form className="settings-stack text-ui" onSubmit={event => {
    event.preventDefault();
    if (!validPrefix(value.prefix)) return;
    try {
      localStorage.setItem(agentKey(user), JSON.stringify(value));
      setSaved(value);
      setStatus("Saved on this device.");
    } catch { setStatus("Couldn’t save these settings. Allow local storage and try again."); }
  }}>
    <Git value={value} change={change} />
    <div className="flex items-center justify-end gap-2">
      <p className="mr-auto text-muted-foreground" role="status">{status}</p>
      {value !== saved && <Button size="sm" variant="ghost" type="button" onClick={() => { setValue(saved); setStatus(""); }}>Cancel</Button>}
      <Button size="sm" type="submit" disabled={value === saved || !validPrefix(value.prefix)}>Save changes</Button>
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
  return <PreferencesForm key={user ?? ""} user={user} />;
}
