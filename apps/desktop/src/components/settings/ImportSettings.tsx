import { useTranslate, displayLocale } from "@/lib/i18n";
import { useEffect, useState } from "react";
import { ChevronRight, CloudUpload, Eye, Folder } from "lucide-react";
import AgentIcon from "@/components/AgentIcon";
import GitHubIcon from "@/components/GitHubIcon";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { SelectField } from "@/components/ui/select-field";
import { LOCAL_MACHINE_LOWER as here } from "@/lib/platform";
import { groupSessions, startImport, useImportProgress, type Batch, type Source, type SourceAgent } from "@/lib/sessionImports";
import { invoke, LOCAL } from "@/lib/transport";
import { localOnlyBuild, transferScope, useCloudAccount, type Workspace } from "@/lib/workspaceCloud";
import type { Project } from "@/types/events";
import TranscriptImport from "./TranscriptImport";

const agents = { claude_code: "Claude Code", codex: "Codex" };
const count = (n: number) => n + (n === 1 ? " session" : " sessions");
const icon = "grid size-8 shrink-0 place-items-center rounded-md bg-foreground/8 [&_svg]:size-4";
const hint = "mt-0.5 block text-xs text-muted-foreground";
const panel = "session-picker flex max-h-[76dvh] w-[calc(100vw-32px)] max-w-xl flex-col gap-4 text-ui";
const date = (value: string | number) => new Date(value).toLocaleDateString(displayLocale("en-US"), { month: "short", day: "numeric", year: "numeric" });

/// Importing sessions as threads needs a Cloud model to summarize them, so the free version only saves them to Pages.
export default function ImportSettings() {
  return localOnlyBuild ? <TranscriptImport /> : <SessionImport />;
}

function SessionImport() {
  const { w, overview } = useCloudAccount(true);
  const scope = transferScope(overview?.user.id ?? "", w?.id ?? "");
  return <Access key={scope} scope={scope} settings={w?.modelSettings} />;
}

function Access({ scope, settings }: { scope: string; settings: Workspace["modelSettings"] }) {
  const tr = useTranslate();
  const [since, set] = useState<string | null>(null);
  const [busy, wait] = useState(true);
  const [error, fail] = useState("");
  const [dialog, open] = useState<SourceAgent | "progress">();
  const job = useImportProgress();
  const progress = job?.scope === scope ? job : undefined;
  async function access(allow?: boolean) {
    wait(true);
    fail("");
    try { set(await invoke<string | null>("session_import_access", { scope, allow }, LOCAL)); }
    catch { fail("Open Carbon on your computer to manage session access."); }
    finally { wait(false); }
  }
  useEffect(() => { void access(); }, []);
  const close = () => open(undefined);
  return <div className="settings-stack device-settings">
    <section className="settings-section" data-setting={"Session access on " + here}>
      <header><h2>{tr("Session access on")} {here}</h2><p>{tr("What Carbon reads and sends to find sessions")}</p></header>
      <div className="settings-card settings-rows">
        <div className="flex items-center gap-3"><span className={icon}><Eye /></span>
          <div>{tr("Finds Claude Code and Codex sessions on")} {here}<span className={hint}>{tr("Uses dates, repositories, and folders on this device to suggest projects")}</span></div>
        </div>
        <div className="flex items-center gap-3"><span className={icon}><CloudUpload /></span>
          <div>{tr("Uploads only the sessions you pick")}<span className={hint}>{tr("Carbon Cloud stores their messages and sends conversation text to your chosen model for a summary")}</span></div>
        </div>
        <div className="flex items-center justify-between gap-3">
          <div>{since ? tr("Allowed") : tr("Not allowed")}<p className="text-muted-foreground">{since ? (tr("On") + " ") + here + (" " + tr("since") + " ") + date(since) : tr("No session file is read until you allow it")}</p></div>
          <Button className={since ? "" : "session-primary"} size="sm" variant={since ? "outline" : "default"} disabled={busy} onClick={() => void access(!since)}>{since ? tr("Revoke") : tr("Allow")}</Button>
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
    <section className="settings-section" data-setting="Import history">
      <header><h2>{tr("Import history")}</h2><p>{since ? (tr("Find sessions on") + " ") + here + tr(", then choose which become threads") : tr("Allow access above to find sessions")}</p></header>
      <div className="settings-card settings-rows">
        {(Object.keys(agents) as SourceAgent[]).map(agent => <button key={agent} data-setting={agents[agent]}
          className="flex w-full items-center gap-3 text-left enabled:hover:bg-foreground/5 disabled:opacity-50"
          disabled={!since || (!!job && !job.done)} onClick={() => open(agent)}>
          <span className={icon}><AgentIcon harness={agent} /></span>
          <span>{agents[agent]}<span className={hint}>{tr("Sessions in ~/.")}{agent === "codex" ? tr("codex") : tr("claude")}</span></span>
          <ChevronRight className="ml-auto size-3 text-muted-foreground" />
        </button>)}
      </div>
      {progress && <button className="text-left text-muted-foreground" onClick={() => open("progress")}>
        {progress.done ? (tr("Imported") + " ") + count(progress.imported) : tr("Importing threads…")} {progress.error && tr("· View details")}
      </button>}
    </section>
    <details><summary className="cursor-pointer px-4 text-muted-foreground">{tr("Save a transcript as a local page")}</summary><TranscriptImport /></details>
    {dialog && <Dialog open onOpenChange={v => { if (!v) close(); }}>
      <DialogContent className={panel}>
        {dialog !== "progress" ? <Picker agent={dialog} scope={scope} close={close} settings={settings} started={() => open("progress")} />
          : progress && <>
            <DialogTitle className="text-sm">{progress.done ? tr("Import finished") : tr("Importing sessions")}</DialogTitle>
            <DialogDescription className="text-ui">{progress.done ? tr("Imported threads are in their projects.") : tr("You can close this dialog while your sessions import in the background")}</DialogDescription>
            <div role="status" className="text-xs text-muted-foreground">{progress.imported} {tr("of")} {count(progress.total)} {tr("imported")}
              <progress max={progress.total} value={progress.imported} className="mt-2 block h-1 w-full accent-primary" /></div>
            {progress.error && <p role="alert">{progress.failed > 0 && progress.failed + (" " + tr("failed.") + " ")}{progress.error}</p>}
            <Button className="self-end" variant="ghost" size="sm" onClick={close}>{tr("Close")}</Button>
          </>}
      </DialogContent>
    </Dialog>}
  </div>;
}

function Picker({ agent, scope, close, started, settings }: {
  agent: SourceAgent; scope: string; close: () => void; started: () => void; settings: Workspace["modelSettings"];
}) {
  const tr = useTranslate();
  const [groups, setGroups] = useState<Batch[]>();
  const [projects, setProjects] = useState<Project[]>([]);
  const [selected, select] = useState(new Set<string>());
  const [older, setOlder] = useState(0);
  const [mapping, map] = useState<Record<string,string>>({});
  const [second, next] = useState(false);
  const [error, fail] = useState("");
  const [pin, choose] = useState(settings?.routes[0]?.pin);
  const route = settings?.routes.find(r => r.pin === pin);
  useEffect(() => {
    let live = true;
    void Promise.all([invoke<Source[]>("session_sources", { agent, scope }, LOCAL), invoke<Project[]>("list_projects", {}, LOCAL)])
      .then(([rows, projects]) => {
        if (!live) return;
        const groups = groupSessions(rows, projects);
        const recent = rows.filter(r => r.date >= Date.now() - 7*86400000);
        setOlder(rows.length - recent.length);
        select(new Set(recent.map(r => r.id)));
        map(Object.fromEntries(groups.map(g => [g.key, g.suggested])));
        setProjects(projects);
        setGroups(groups);
      }).catch(e => { if (live) fail(String(e)); });
    return () => { live = false; };
  }, [scope,agent]);
  function toggle(rows: Source[], checked: boolean) {
    const ids = new Set(selected);
    for (const row of rows) { if (checked) ids.add(row.id); else ids.delete(row.id); }
    select(ids);
  }
  const total = groups?.reduce((n,g) => n + g.rows.length,0);
  const chosen = (groups ?? []).map(g => ({ ...g, rows: g.rows.filter(r => selected.has(r.id)) })).filter(g => g.rows.length);
  const ready = chosen.every(g => mapping[g.key]);
  const version = groups?.[0]?.rows[0]?.version;
  return <>
    <div className="grid gap-2">
      <DialogTitle className="flex items-center gap-3 text-sm">{second ? tr("Map projects") : (tr("Select") + " ") + agents[agent] + (" " + tr("sessions"))}
        <span className="text-xs font-normal text-muted-foreground">{second ? 2 : 1} {tr("of 2")}</span>
      </DialogTitle>
      <DialogDescription className="text-ui">{second ? tr("Carbon stores the selected sessions in these projects and a model provider summarizes them.")
        : error || (total === undefined ? (tr("Finding") + " ") + agents[agent] + (" " + tr("sessions on") + " ") + here :
          count(total) + (" " + tr("from") + " ") + agents[agent] + (version ? " " + version : "") + (" " + tr("on") + " ") + here)}</DialogDescription>
    </div>
    {!second ? <div className="min-h-0 overflow-y-auto">
      {!!older && <p className="px-2 pb-2 text-xs text-muted-foreground">{count(older)} {tr("older than 7 days")} {older === 1 ? tr("is") : tr("are")} {tr("initially unselected")}</p>}
      {!groups && !error && <div aria-busy className="space-y-2 motion-safe:animate-pulse">
        <div className="h-8 rounded-lg bg-foreground/5" />{[1,2,3].map(i => <div key={i} className="mx-3 h-4 w-2/3 rounded bg-foreground/10" />)}
      </div>}
      {[true,false].map(repo => {
        const list = groups?.filter(g => !!g.repo === repo);
        return !!list?.length && <div key={String(repo)} className="mb-1">
          <h3 className="mb-0.5 rounded-lg bg-foreground/5 p-2 text-xs text-muted-foreground">{repo ? tr("Repositories") : tr("Local folders")}　{list.length}</h3>
          {list.map(g => <Group key={g.key} group={g} selected={selected} toggle={toggle} />)}
        </div>;
      })}
    </div> : <>
      {settings?.routes.length ? <div className="flex items-center justify-between gap-2">{tr("Summary model")}
        <SelectField size="sm" label={tr("Summary model")} value={pin ?? null} onChange={choose} options={settings.routes.map(r => ({ value:r.pin,label:r.model }))} />
      </div> : <p role="alert">{tr("Connect a model API key in Models to summarize imported sessions.")}</p>}
      <div className="min-h-0 overflow-y-auto divide-y divide-border">
        <div className="grid grid-cols-2 gap-4 pb-2 text-xs text-muted-foreground"><span>{tr("Repository or folder")}</span><span>{tr("Carbon project")}</span></div>
        {chosen.map(g => {
          const options = projects.map(p => ({ value:p.path, label:p.name, description:p.path }));
          const paths = new Set(g.rows.filter(r => !r.deleted).map(r => r.cwd));
          for (const path of paths) if (!projects.some(p => p.path === path)) options.push({ value:path, label:"New project · " + path.split("/").pop(), description:path });
          return <div key={g.key} className="grid grid-cols-2 items-center gap-4 py-2">
            <div className="flex min-w-0 items-center gap-2"><Mark group={g} /><span className="truncate">{g.repo ?? g.path}<span className={hint}>{count(g.rows.length)}</span></span></div>
            {options.length ? <SelectField label={(tr("Project for") + " ") + g.name} size="sm" className="w-full min-w-0" placeholder={tr("Choose project")}
              options={options} value={mapping[g.key] || null} onChange={path => map({...mapping,[g.key]:path})} /> : <span>{tr("Add a project first")}</span>}
          </div>;
        })}
      </div>
    </>}
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <span className="mr-auto">{second && !ready ? tr("Choose a project to continue") : selected.size ? selected.size + (" " + tr("selected")) : tr("Nothing to import")}</span>
      <Button variant="ghost" size="sm" onClick={() => second ? next(false) : close()}>{second ? tr("Back") : tr("Cancel")}</Button>
      <Button className="session-primary" size="sm" disabled={!selected.size || (second && (!route || !ready))} onClick={() => {
        if (!second) next(true);
        else if (route) { void startImport(scope,agent,chosen,mapping,route.pin,route.model); started(); }
      }}>{second ? tr("Import") : tr("Next")}</Button>
    </div>
  </>;
}

function Mark({ group }: { group: Batch }) {
  const Icon = group.repo ? GitHubIcon : Folder;
  return <Icon className="size-4 shrink-0 text-muted-foreground" />;
}

function Group({ group, selected, toggle }: { group: Batch; selected: Set<string>; toggle: (rows: Source[], on: boolean) => void }) {
  const tr = useTranslate();
  const [open, expand] = useState(false);
  const n = group.rows.filter(r => selected.has(r.id)).length;
  return <>
    <div className="flex items-center gap-2 rounded-md px-2 hover:bg-foreground/5">
      <input type="checkbox" className="size-4 shrink-0" aria-label={group.name} checked={n === group.rows.length}
        ref={el => { if (el) el.indeterminate = n > 0 && n < group.rows.length; }} onChange={e => toggle(group.rows,e.target.checked)} />
      <button className="flex h-[29px] min-w-0 flex-1 items-center gap-2 text-left" aria-expanded={open} onClick={() => expand(!open)}>
        <Mark group={group} /><span className="truncate">{group.name}</span>
        {!group.repo && <span className="min-w-0 truncate text-muted-foreground">{group.path}{group.rows[0].deleted && tr(" (deleted)")}</span>}
        <span className="ml-auto text-xs text-muted-foreground">{group.rows.length}</span>
        <ChevronRight className={"size-3 shrink-0 text-muted-foreground " + (open ? "rotate-90" : "")} />
      </button>
    </div>
    {open && group.rows.map(r => <label key={r.id} className="flex items-center gap-2 py-1 pl-8 text-xs">
      <input type="checkbox" className="size-4 shrink-0" checked={selected.has(r.id)} onChange={e => toggle([r],e.target.checked)} />
      {date(r.date)} · {new Date(r.date).toLocaleTimeString(displayLocale())}<span className="truncate text-muted-foreground">{r.cwd}</span>
    </label>)}
  </>;
}
