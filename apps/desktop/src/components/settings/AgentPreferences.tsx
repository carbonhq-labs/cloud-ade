import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { agentKey, cloudScope, instructionPreview, readAgentPreferences, validPrefix, type AgentPreferences as Preferences } from "@/lib/agentPreferences";
import { LOCAL, serverOfPath } from "@/lib/transport";
import { hasPrivateWorkflows, managedCloud, openCloudSettings, selectWorkspace, useCloudAccount, type Overview, type Workspace } from "@/lib/workspaceCloud";
import type { Project } from "@/types/events";
import { ReviewForm } from "./Reviews";
import ReviewRepositories from "./ReviewRepositories";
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

function PreferencesForm({ user, scopes, section, privateCloud }: { user?: string; scopes: Scope[]; section: Section; privateCloud: boolean }) {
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
    {section === "git" ? <Git value={value} change={change} /> :
      <Instructions value={value} change={change} privateCloud={privateCloud} scopes={scopes} />}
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
        <Button type="button" variant="outline" size="sm" onClick={() => openCloudSettings.emit(overview.hosted ? "cloudAccount" : "workspaceProjects")}>Add project</Button>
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
        {managedCloud && <Button size="sm" variant="outline" onClick={() => openCloudSettings.emit("cloudAccount")}>My account</Button>}
      </div></div>;
    }
    if (section === "reviewRepositories") return <ReviewRepositories key={JSON.stringify([user, w.id])} w={w} overview={overview} />;
    return <ReviewProjects key={JSON.stringify([user, w.id, section])} w={w} overview={overview} />;
  }
  const privateCloud = !!(overview?.hosted && overview.privateTasks && overview.macLogins && w?.owner);
  const scopes: Scope[] = projects.filter(p => serverOfPath(p.path) === LOCAL)
    .map(p => ({ value: "local:" + p.path, label: p.name, description: p.path }));
  if (privateCloud && w) {
    for (const p of w.projects) if (p.creator === user && p.audience === "private" && !p.archived && p.repo) {
      scopes.push({ value: cloudScope(w.id, p.id), label: p.repo, description: "Cloud · " + w.name });
    }
  }
  return <PreferencesForm key={JSON.stringify([user, section])} user={user} scopes={scopes} section={section} privateCloud={privateCloud} />;
}
