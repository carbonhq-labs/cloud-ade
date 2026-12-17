import { useState } from "react";
import { Check, ChevronRight } from "lucide-react";
import GitHubIcon from "@/components/GitHubIcon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import InstructionsSettings from "./InstructionsSettings";
import { agentKey, readAgentPreferences, validPrefix, type AgentPreferences as Preferences } from "@/lib/agentPreferences";
import { hasPrivateWorkflows, managedCloud, openCloudSettings, selectWorkspace, useCloudAccount, type Overview, type Workspace } from "@/lib/workspaceCloud";
import type { Project } from "@/types/events";
import { ReviewForm } from "./Reviews";
import ReviewRules from "./ReviewRules";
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

function ReviewProjects({ w, overview, agent }: { w: Workspace; overview: Overview; agent: boolean }) {
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState("");
  const projects = w.projects.filter(p => p.creator === overview.user.id && p.repo && !p.archived && (!overview.hosted || p.audience === "private"));
  const project = projects.find(p => p.id === picked) ?? (agent ? projects[0] : undefined);
  const matches = projects.filter(p => p.repo.toLowerCase().includes(query.trim().toLowerCase()));
  const workspaces = overview.workspaces.length > 1 && <SettingRow id="review-workspace" label="Workspace" asGroup>
    <SelectField label="Workspace" value={w.id} options={overview.workspaces.map(item => ({ value: item.id, label: item.name }))}
      roundedMenu size="sm" variant="ghost" onChange={selectWorkspace} />
  </SettingRow>;
  if (agent) {
    const heading = <header>
      <h2>Reviews</h2>
      <p className="text-muted-foreground">When Carbon reviews pull requests in a repository</p>
    </header>;
    return <>
      {project ? <ReviewForm key={project.id} w={w} overview={overview} project={project} agentOnly heading={heading} picker={<>
        {workspaces}
        <SettingRow id="review-project" label="Repository" asGroup description="Mode, daily limit and guides apply to this repository.">
          <SelectField label="Repository" size="sm" variant="ghost" roundedMenu className="max-w-72" value={project.id} onChange={setPicked}
            options={projects.map(p => ({ value: p.id, label: p.repo }))} />
        </SettingRow>
      </>} /> : <section className="settings-section">
        {heading}
        <div className="settings-card settings-rows">
          {workspaces}
          <div className="flex items-center justify-between gap-2">
            <p>Reviews need a GitHub project you own.</p>
            <Button type="button" variant="outline" size="sm" onClick={() => openCloudSettings.emit("workspaceProjects")}>Add project</Button>
          </div>
        </div>
      </section>}
      <ReviewRules w={w} overview={overview} projects={projects} />
    </>;
  }
  return <section className="settings-section text-ui">
    <header>
      <h2>Repositories</h2>
      <p className="text-muted-foreground">Choose a repository to configure automatic reviews, review a pull request or inspect recent findings.</p>
    </header>
    <div className="settings-card settings-rows">
      {workspaces}
      {!projects.length ? <div className="flex items-center justify-between gap-2">
        <p>Reviews need a GitHub project you own.</p>
        <Button type="button" variant="outline" size="sm" onClick={() => openCloudSettings.emit("workspaceProjects")}>Add project</Button>
      </div> : <div data-setting="Repositories" className="grid gap-2">
        <Input aria-label="Search repositories" placeholder="Search repositories" value={query} onChange={e => setQuery(e.target.value)} />
        <div className="max-h-64 overflow-auto">
          {matches.map(p => <button key={p.id} type="button" aria-pressed={p.id === project?.id}
            className="flex w-full cursor-pointer items-center gap-2 rounded-xl px-2 py-2 text-left hover:bg-accent aria-pressed:bg-accent"
            onClick={() => setPicked(p.id)}>
            <GitHubIcon className="text-muted-foreground" /><span className="truncate">{p.repo}</span>
            <span className="ml-auto truncate text-muted-foreground">{p.branch}</span>
            {project?.id === p.id ? <Check className="size-3.5" /> : <ChevronRight className="size-3.5 text-muted-foreground" />}
          </button>)}
          {!matches.length && <p role="status" className="p-2 text-muted-foreground">No matching repositories.</p>}
        </div>
      </div>}
    </div>
    {project && <>
      <header><h2 className="wrap-anywhere">{project.repo}</h2></header>
      <ReviewForm key={project.id} w={w} overview={overview} project={project} />
    </>}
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
    return <ReviewProjects key={JSON.stringify([user, w.id, section])} w={w} overview={overview} agent={section === "reviewAgent"} />;
  }
  if (section === "instructions") return <InstructionsSettings key={user ?? ""} projects={projects} />;
  return <PreferencesForm key={user ?? ""} user={user} />;
}
