import { useState, type ReactNode } from "react";
import { Check, ChevronRight } from "lucide-react";
import GitHubIcon from "@/components/GitHubIcon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { agentKey, cloudScope, instructionPreview, readAgentPreferences, validEmail, validPrefix, type AgentPreferences as Preferences, type PrDefaults } from "@/lib/agentPreferences";
import { orgDefaults, prFeedbackChanged } from "@/lib/prFeedback";
import { LOCAL, serverOfPath } from "@/lib/transport";
import { hasPrivateWorkflows, managedCloud, openCloudSettings, selectWorkspace, useCloudAccount, type Overview, type Workspace } from "@/lib/workspaceCloud";
import type { Project } from "@/types/events";
import { GitOrg, GitYou, ScopeTabs } from "./GitSettings";
import { ReviewForm } from "./Reviews";
import SettingRow from "./SettingRow";

type Section = "instructions" | "git" | "reviewRepositories" | "reviewAgent";
type Editor = { value: Preferences; change: (patch: Partial<Preferences>) => void };
type Scope = { value: string; label: string; description?: string };

const field = "w-full resize-y rounded-xl border border-border bg-background px-3 py-2 text-ui outline-none focus-visible:border-ring";
function Instructions({ value, change, scopes, privateCloud }: Editor & { scopes: Scope[]; privateCloud: boolean }) {
  const [picked, setPicked] = useState("");
  const scope = scopes.find(s => s.value === picked)?.value ?? scopes[0]?.value ?? "";
  const preview = instructionPreview(value, scope);
  return <>
    <section className="settings-section">
      <h2>Personal instructions</h2>
      <div className="settings-card settings-rows">
        <SettingRow stacked id="personal-instructions" label="Personal instructions"
          description="Carbon adds these to the first message of new local threads. They appear in the transcript. Keep secrets out of instructions.">
          <textarea id="personal-instructions" className={field} rows={5} maxLength={4000} placeholder="Write instructions in Markdown"
            value={value.personal} onChange={e => change({ personal: e.target.value })} />
        </SettingRow>
        {privateCloud && <SettingRow id="cloud-instructions" label="Use personal instructions in Cloud"
          description="Include your personal instructions and Git preferences in new private Cloud threads from this device.">
          <Switch id="cloud-instructions" checked={value.cloud} onCheckedChange={cloud => change({ cloud })} />
        </SettingRow>}
      </div>
    </section>
    <section className="settings-section">
      <h2>Projects</h2>
      <div className="settings-card settings-rows">
        {scope ? <SettingRow stacked id="project-instructions" label="Project instructions"
          description={scope.startsWith("cloud:") ? "Sent with new private Cloud threads for this project, even when personal instructions are off."
            : "Only used for this local checkout. The repository’s instruction files stay unchanged."}
          trailing={<SelectField label="Project" size="sm" roundedMenu className="max-w-64" options={scopes} value={scope} onChange={setPicked} />}>
          <textarea key={scope} id="project-instructions" className={field} rows={4} maxLength={4000} placeholder="Add project-specific guidance"
            value={value.projects[scope] ?? ""} onChange={e => change({ projects: { ...value.projects, [scope]: e.target.value } })} />
        </SettingRow> : <p data-setting="Project instructions" className="text-muted-foreground">Attach a project to give it its own instructions.</p>}
        <details data-setting="Preview">
          <summary className="cursor-pointer">Preview</summary>
          <pre className="mt-3 select-text whitespace-pre-wrap wrap-anywhere text-ui">{preview || "No extra instructions for this thread."}</pre>
        </details>
      </div>
    </section>
  </>;
}

function PreferencesForm({ user, scopes, section, privateCloud, org }: {
  user?: string; scopes: Scope[]; section: Section; privateCloud: boolean; org: PrDefaults | null;
}) {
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
    const next = section === "git" ? { ...value, git: true } : value;
    try {
      localStorage.setItem(agentKey(user), JSON.stringify(next));
      setSaved(next);
      setValue(next);
      if (section === "git") prFeedbackChanged();
      setStatus("Saved on this device.");
    } catch { setStatus("Couldn’t save these settings. Allow local storage and try again."); }
  }}>
    {section === "git" ? <GitYou value={value} change={change} org={org} /> :
      <Instructions value={value} change={change} privateCloud={privateCloud} scopes={scopes} />}
    <div className="flex items-center justify-end gap-2">
      <p className="mr-auto text-muted-foreground" role="status">{status}</p>
      {value !== saved && <Button size="sm" variant="ghost" type="button" onClick={() => { setValue(saved); setStatus(""); }}>Cancel</Button>}
      <Button size="sm" type="submit" disabled={value === saved || !valid}>Save changes</Button>
    </div>
  </form>;
}

function ReviewProjects({ w, overview, agent }: { w: Workspace; overview: Overview; agent: boolean }) {
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState("");
  const projects = w.projects.filter(p => p.creator === overview.user.id && p.repo && !p.archived && (!overview.hosted || p.audience === "private"));
  const project = projects.find(p => p.id === picked) ?? (agent ? projects[0] : undefined);
  const matches = projects.filter(p => p.repo.toLowerCase().includes(query.trim().toLowerCase()));
  return <section className="settings-section text-ui">
    <header>
      <h2>{agent ? "Review agent" : "Repositories"}</h2>
      <p className="text-muted-foreground">{agent ? "Set instructions, filters and a daily limit per repository. Choose a review mode to save changes." :
        "Choose a repository to configure automatic reviews, review a pull request or inspect recent findings."}</p>
    </header>
    <div className="settings-card settings-rows">
      {overview.workspaces.length > 1 && <SettingRow id="review-workspace" label="Workspace" asGroup>
        <SelectField label="Workspace" value={w.id} options={overview.workspaces.map(item => ({ value: item.id, label: item.name }))}
          roundedMenu size="sm" onChange={selectWorkspace} />
      </SettingRow>}
      {!projects.length ? <div className="flex items-center justify-between gap-2">
        <p>Reviews need a GitHub project you own.</p>
        <Button type="button" variant="outline" size="sm" onClick={() => openCloudSettings.emit(overview.hosted ? "cloudAccount" : "workspaceProjects")}>Add project</Button>
      </div> : agent ? <SettingRow id="review-project" label="Repository" asGroup>
        <SelectField label="Repository" size="sm" roundedMenu className="max-w-72" value={project!.id} onChange={setPicked}
          options={projects.map(p => ({ value: p.id, label: p.repo }))} />
      </SettingRow> : <div data-setting="Repositories" className="grid gap-2">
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
      {!agent && <header><h2 className="wrap-anywhere">{project.repo}</h2></header>}
      <ReviewForm key={project.id} w={w} overview={overview} project={project} agentOnly={agent} />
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
        {managedCloud && <Button size="sm" variant="outline" onClick={() => openCloudSettings.emit("cloudAccount")}>My account</Button>}
      </div></div>;
    }
    return <ReviewProjects key={JSON.stringify([user, w.id, section])} w={w} overview={overview} agent={section === "reviewAgent"} />;
  }
  const privateCloud = !!(overview?.hosted && overview.privateTasks && overview.macLogins && w?.owner);
  const scopes: Scope[] = projects.filter(p => serverOfPath(p.path) === LOCAL)
    .map(p => ({ value: "local:" + p.path, label: p.name, description: p.path }));
  if (privateCloud && w) {
    for (const p of w.projects) if (p.creator === user && p.audience === "private" && !p.archived && p.repo) {
      scopes.push({ value: cloudScope(w.id, p.id), label: p.repo, description: "Cloud · " + w.name });
    }
  }
  const form = <PreferencesForm key={JSON.stringify([user, section])} user={user} scopes={scopes} section={section}
    privateCloud={privateCloud} org={orgDefaults(w)} />;
  // Org defaults are a paid workspace's, like its other settings: Cloud answers `git` only for one.
  if (section !== "git" || !w?.git) return form;
  return <GitScopes w={w} you={form} />;
}

/// The Git page under a workspace: your own settings, or the workspace's defaults.
function GitScopes({ w, you }: { w: Workspace; you: ReactNode }) {
  const [scope, setScope] = useState<"you" | "org">("you");
  return <div className="settings-stack">
    <ScopeTabs scope={scope} onScope={setScope} />
    {scope === "you" ? you : <GitOrg key={w.id} w={w} />}
  </div>;
}
