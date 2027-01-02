import { useTranslate } from "@/lib/i18n";
import { useEffect, useRef, useState, type ComponentType } from "react";
import { Building2, ChevronRight, Cloud, FolderGit2, User, UserPen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { saveSetting } from "@/components/cloud/PrivateWorkflow";
import { agentKey, cloudScope, readAgentPreferences, type AgentPreferences } from "@/lib/agentPreferences";
import { LOCAL, serverOfPath } from "@/lib/transport";
import { localOnlyBuild, hasPrivateWorkflows, linkedProject, loadOverview, request, useCloudAccount, type Overview, type Workspace } from "@/lib/workspaceCloud";
import type { Project } from "@/types/events";
import SettingRow from "./SettingRow";

type Scope = { value: string; label: string; remote?: string | null; cloud?: boolean };
type File = {
  id: string;
  /// What search reveals; also the row's accessible name.
  setting: string;
  title: string;
  tag: string;
  Icon: ComponentType<{ className?: string }>;
  heading: string;
  description: string;
  text: string;
  limit: number;
  where: string;
  /// Why the reader can only read this file, or nothing when they can write it.
  locked?: string;
  save: (text: string) => Promise<void>;
};

const PERSONAL_LIMIT = 4000;
const SHARED_LIMIT = 8000;

function sharedLock(overview: Overview, may: boolean, who: string) {
  if (overview.hosted && !hasPrivateWorkflows(overview)) return "This Cloud service can’t save instructions yet.";
  return may ? undefined : `Only ${who} can change these.`;
}

/// Saves, then reloads the overview so every row and the next thread read the new text.
async function saveShared(overview: Overview, w: Workspace, data: { text: string; project?: string }) {
  if (overview.hosted) await saveSetting(w.id, "instructions", data);
  else await request("instructions", { workspace: w.id, ...data });
  await loadOverview();
}

function preview(text: string) {
  return text.split("\n").map(line => line.trim()).find(Boolean) ?? "";
}

/// The page's files, widest first: the workspace's, the project's, yours everywhere and yours in this project.
/// Each opens in a sheet with its own Save; the shared two are read-only to whoever may not write them.
export default function InstructionsSettings({ projects }: { projects: Project[] }) {
  const tr = useTranslate();
  const { w, overview } = useCloudAccount(true);
  const user = overview?.user.id;
  const [prefs, setPrefs] = useState(() => readAgentPreferences(user));
  const [picked, setPicked] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const workspace = overview && w?.plan ? w : undefined;
  const privateCloud = !!(overview?.hosted && overview.privateTasks && overview.macLogins && (w?.owner || w?.plan));

  const scopes: Scope[] = projects.filter(p => serverOfPath(p.path) === LOCAL)
    .map(p => ({ value: "local:" + p.path, label: p.name, remote: p.remote }));
  if (privateCloud && w) {
    for (const p of w.projects) if (p.creator === user && p.audience === "private" && !p.archived && p.repo) {
      scopes.push({ value: cloudScope(w.id, p.id), label: p.repo, cloud: true });
    }
  }
  const scope = scopes.find(s => s.value === picked) ?? scopes[0];
  const shared = workspace && scope && (scope.cloud
    ? workspace.projects.find(p => cloudScope(workspace.id, p.id) === scope.value)
    : linkedProject(workspace, scope.remote));

  function savePrefs(patch: Partial<AgentPreferences>) {
    const next = { ...readAgentPreferences(user), ...patch };
    localStorage.setItem(agentKey(user), JSON.stringify(next));
    setPrefs(next);
  }

  const files: File[] = [];
  if (workspace && overview) {
    // The hosted service takes shared instructions from the owner alone.
    const manager = workspace.owner || (!overview.hosted && !!workspace.admin);
    files.push({
      id: "organization", setting: "Organization instructions", title: workspace.name, tag: "Organization", Icon: Building2,
      heading: tr("Organization instructions"), description: tr("Every thread in {{0}}", workspace.name),
      text: workspace.instructions ?? "", limit: SHARED_LIMIT, where: `Shared with ${workspace.name}`,
      locked: sharedLock(overview, manager, overview.hosted ? "the owner" : "the owner and admins"),
      save: text => saveShared(overview, workspace, { text }),
    });
    if (shared) {
      const name = shared.name || shared.repo;
      files.push({
        id: "project", setting: "Project instructions", title: name, tag: "Project", Icon: FolderGit2,
        heading: tr("Project instructions"), description: tr("Every thread in {{0}}", name),
        text: shared.instructions ?? "", limit: SHARED_LIMIT, where: `Shared with ${workspace.name}`,
        locked: sharedLock(overview, manager || (!overview.hosted && shared.creator === user),
          overview.hosted ? "the owner" : "the project’s creator, the owner and admins"),
        save: text => saveShared(overview, workspace, { text, project: shared.id }),
      });
    }
  }
  files.push({
    id: "you", setting: "Personal instructions", title: tr("You"), tag: "Every project", Icon: User,
    heading: tr("Your instructions"), description: tr("Your threads in every project"),
    text: prefs.personal, limit: PERSONAL_LIMIT, where: "Saved on this device",
    save: async personal => savePrefs({ personal }),
  });
  if (scope) files.push({
    id: "youHere:" + scope.value, setting: "Your project instructions", title: tr("You in {{0}}", scope.label), tag: "Only you, only here",
    Icon: UserPen, heading: tr("Your project instructions"), description: tr("Your threads in {{0}}", scope.label),
    text: prefs.projects[scope.value] ?? "", limit: PERSONAL_LIMIT, where: "Saved on this device",
    save: async text => savePrefs({ projects: { ...readAgentPreferences(user).projects, [scope.value]: text } }),
  });
  const file = files.find(f => f.id === open);

  return <div className="settings-stack text-ui">
    <section className="settings-section">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div>
          <h2>{tr("Files")}</h2>
          <p className="text-muted-foreground">{tr("Open one to edit it")}</p>
        </div>
        {scopes.length > 0 && <SelectField label={tr("Project")} size="sm" variant="ghost" roundedMenu className="max-w-64"
          options={scopes} value={scope!.value} onChange={setPicked}
          renderIcon={value => value.startsWith("cloud:") ? <Cloud className="size-3.5" /> : <FolderGit2 className="size-3.5" />} />}
      </header>
      <div className="settings-card settings-list">
        {files.map(f => <button key={f.id} type="button" data-setting={f.setting} aria-label={f.setting}
          className="flex w-full cursor-pointer items-center gap-3 px-3 py-3 text-left hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
          onClick={() => setOpen(f.id)}>
          <span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground"><f.Icon className="size-4" /></span>
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-baseline gap-2">
              <span className="truncate">{f.title}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{f.tag}</span>
            </span>
            <span className="block truncate text-muted-foreground">{preview(f.text) || tr("Empty")}</span>
          </span>
          <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
        </button>)}
      </div>
      {!localOnlyBuild && !workspace && <p className="px-(--settings-inset) text-muted-foreground">{tr("Sign in to Carbon Cloud to share instructions with your workspace.")}</p>}
    </section>
    {privateCloud && <section className="settings-section">
      <div className="settings-card settings-rows">
        <SettingRow id="cloud-instructions" label="Use your instructions in Cloud"
          description={tr("Include your instructions and Git preferences in new private Cloud threads from this device.")}>
          <Switch id="cloud-instructions" checked={prefs.cloud} onCheckedChange={cloud => savePrefs({ cloud })} />
        </SettingRow>
      </div>
    </section>}
    <Sheet open={!!file} onOpenChange={next => !next && setOpen(null)}>
      {file && <SheetContent aria-describedby={undefined}><Editor key={file.id} file={file} close={() => setOpen(null)} /></SheetContent>}
    </Sheet>
  </div>;
}

function Editor({ file, close }: { file: File; close: () => void }) {
  const tr = useTranslate();
  const [draft, setDraft] = useState(file.text);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  const changed = draft !== file.text;
  return <form className="flex min-h-0 flex-1 flex-col text-ui" onSubmit={async event => {
    event.preventDefault();
    if (file.locked || !changed) return;
    setSaving(true);
    setError("");
    try {
      await file.save(draft);
      if (live.current) close();
    } catch (e) {
      if (live.current) setError(e instanceof Error ? e.message : tr("Couldn’t save these instructions."));
    } finally {
      if (live.current) setSaving(false);
    }
  }}>
    <div className="flex flex-col gap-1 px-5 pt-4 pb-3 pe-12">
      <SheetTitle>{file.heading}</SheetTitle>
      <SheetDescription>{file.description}</SheetDescription>
    </div>
    <div className="flex min-h-0 flex-1 flex-col gap-2 px-5">
      <textarea aria-label={file.heading} autoFocus={!file.locked} readOnly={!!file.locked} maxLength={file.limit}
        placeholder={file.locked ? tr("No instructions yet") : tr("Write instructions in Markdown")} value={draft}
        onChange={e => { setDraft(e.target.value); setError(""); }}
        className="min-h-0 flex-1 resize-none rounded-xl border border-border bg-background px-3 py-2.5 text-ui outline-none focus-visible:border-ring read-only:text-muted-foreground" />
      <div className="flex items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
        <span>{file.where}</span>
        <span>{draft.length.toLocaleString()} {tr("of")} {file.limit.toLocaleString()}</span>
      </div>
    </div>
    <div className="mt-4 flex items-center justify-end gap-2 border-t border-border px-5 py-3">
      <p role="status" className="mr-auto text-muted-foreground">{error || file.locked}</p>
      {file.locked ? <Button type="button" size="sm" variant="outline" onClick={close}>{tr("Close")}</Button>
        : <Button type="submit" size="sm" disabled={!changed || saving}>{saving ? tr("Saving…") : tr("Save")}</Button>}
    </div>
  </form>;
}
