import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ChevronRight, Cloud, Copy, Ellipsis, Lock, Pencil, Plus, Search, Trash2 } from "lucide-react";
import GitHubIcon from "@/components/GitHubIcon";
import ProfileIcon from "@/components/ProfileIcon";
import { ManageLogins } from "@/components/cloud/HostedLogins";
import { PrivateProjectSetup } from "@/components/cloud/PrivateProjectSetup";
import { panels, ProjectEnvironment, type Panel } from "@/components/cloud/ProjectEnvironment";
import NewProjectDialog from "@/components/composer/NewProjectDialog";
import EditProjectDialog, { type ProjectEdit } from "@/components/sidebar/EditProjectDialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import type { DeletedProject } from "@/hooks/useDeletedProjects";
import { relativeTime } from "@/lib/format";
import { projectAppearance, projectMark, type ProjectAppearance, type ProjectMark } from "@/lib/projectAppearance";
import { machinesOf, remoteOf, sharedProject, type MachineProject } from "@/lib/projectMachines";
import { serverName } from "@/lib/servers";
import { LOCAL, readablePath, serverOfPath, type ServerId } from "@/lib/transport";
import { external, loadOverview, nativeMac, request, useCloudAccount, type Project as CloudProject, type ProjectSetup } from "@/lib/workspaceCloud";
import type { Project } from "@/types/events";
import { drawer } from "./ConnectionCard";
import ProjectAppearancePicker from "./ProjectAppearancePicker";
import { projectRows, useFolderRepos, useProjectSetups, type ProjectRow } from "./projectRows";
import WorkspaceSettings from "./WorkspaceSettings";

export type ProjectActions = {
  onAttached: (server: ServerId, list: Project[]) => void;
  onUpdate: (path: string, edit: ProjectEdit, opened: Project) => Promise<void>;
  onMark: (path: string, mark: ProjectMark) => Promise<void>;
  onRemove: (path: string) => void;
  deleted: DeletedProject[];
  onRestore: (project: Project) => Promise<void>;
};

type Props = { projects?: MachineProject[]; projectSetup?: ProjectSetup; actions?: ProjectActions };
const noProjects: MachineProject[] = [];

export default function ProjectsSettings(props: Props) {
  const { overview, w } = useCloudAccount(true);
  return <Projects key={JSON.stringify([overview?.user.id, w?.id, props.projectSetup?.localPath])}
    {...props} overview={overview} w={w} />;
}

function Projects({ overview, w, projects: attached = noProjects, projectSetup, actions }: Props & Pick<ReturnType<typeof useCloudAccount>, "overview" | "w">) {
  const classic = overview && !overview.hosted && !overview.sandbox && w?.plan;
  const hosted = overview?.hosted && overview.privateTasks && w?.owner && w.plan;
  const canSetup = hosted && nativeMac && overview.macLogins && overview.hosted?.setup;
  const [search, setSearch] = useState("");
  const [descending, setDescending] = useState(true);
  const [creating, setCreating] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [editing, setEditing] = useState<MachineProject | null>(null);
  const [removing, setRemoving] = useState<ProjectRow>();
  const [setup, setSetup] = useState<string | undefined>(projectSetup && (projectSetup.repo ?? ""));
  const [workspaceOpen, setWorkspaceOpen] = useState(!!projectSetup);
  const [panel, setPanel] = useState<{ project: CloudProject; panel: Panel }>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);

  const cloud = useMemo(() => {
    if (!w || !overview) return [];
    if (classic) return w.projects;
    if (!hosted) return [];
    return w.projects.filter(p => p.audience === "private" && p.creator === overview.user.id);
  }, [classic, hosted, w, overview]);
  const folders = useFolderRepos(attached);
  const setups = useProjectSetups(overview?.projectSetup ? w?.id : undefined, cloud);
  const rows = useMemo(() => projectRows(attached, cloud, folders, setups), [attached, cloud, folders, setups]);
  const query = search.trim().toLowerCase();
  const matches = (...values: (string | undefined)[]) => values.some(v => v?.toLowerCase().includes(query));
  const order = (a: { updated: number }, b: { updated: number }) => (b.updated - a.updated) * (descending ? 1 : -1);
  const active = rows.filter(p => matches(p.name, p.cloud?.branch, p.local?.path, ...p.repositories)).sort(order);
  const deleted = [
    ...(actions?.deleted ?? []).map(({ project, deleted }) => ({
      key: project.path, name: project.name, repo: project.remote, updated: deleted, local: project,
      restore: () => actions!.onRestore(project),
    })),
    ...cloud.filter(p => p.archived).map(p => ({
      key: p.id, name: p.name && p.name !== p.repo ? p.name : p.repo.split("/").pop()!, repo: p.repo, updated: (p.updated ?? 0) * 1000, local: undefined,
      restore: classic && p.creator === overview?.user.id ? () => archive(p, false) : undefined,
    })),
  ].filter(p => matches(p.name, p.repo ?? "")).sort(order);

  async function archive(project: CloudProject, archived: boolean) {
    await request("projectSettings", { workspace: w!.id, id: project.id, archived });
    await loadOverview();
  }

  async function run(action: () => Promise<void> | void) {
    setError("");
    setNotice("");
    setBusy(true);
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  return <div className="projects-settings text-ui" data-setting="Projects">
    <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
      <div className="relative w-[300px] min-w-32 flex-1 max-w-[300px]">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input className="pl-8" aria-label="Search projects" placeholder="Search projects" value={search} onChange={e => setSearch(e.target.value)} />
      </div>
      <Button data-setting="New project" variant="outline" className="h-8 text-ui" disabled={!actions && !canSetup} onClick={() => {
        setNotice(""); setError("");
        if (actions) { setHidden(false); setCreating(true); }
        else setSetup("");
      }}><Plus />New project</Button>
    </div>
    {notice && <p role="status" className="mb-2 text-muted-foreground">{notice}</p>}
    {error && <p role="alert" className="mb-2 text-destructive">{error}</p>}
    <div className="project-grid h-8 text-xs text-muted-foreground" data-setting="Setup">
      <span>Project</span><span className="project-repos">Repositories</span><span className="project-setup">Setup</span>
      <span data-setting="Snapshot" className="project-snapshot">Snapshot</span>
      <button className="flex items-center gap-1 justify-self-start hover:text-foreground" onClick={() => setDescending(!descending)}
        aria-label={descending ? "Sort oldest first" : "Sort newest first"}>Updated{descending ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" />}</button>
    </div>
    <Group label="Active" count={active.length} />
    {!active.length && <p className="py-5 text-muted-foreground">{query ? "No active projects match your search." : "No projects yet."}</p>}
    {active.map(row => {
      const { name, local, cloud: project, repositories, snapshot } = row;
      const repos = repositories.join(", ") || "No repositories";
      const version = project?.setupVersion;
      const slug = local && remoteOf(local);
      const edit = () => { if (local) setEditing(sharedProject(local)); };
      const configure = () => {
        if (local) edit();
        else if (project && classic) setPanel({ project, panel: "setup" });
        else if (project?.repo) void run(() => external("https://github.com/" + project.repo));
      };
      return <div key={row.key} className="project-grid project-row text-xs text-muted-foreground">
        <span className="flex min-w-0 items-center gap-2.5">
          {local && actions ? <EditableMark project={local} onError={setError}
            onSave={mark => actions.onMark(local.path, projectMark(mark))} /> : <Mark project={local} />}
          <button className="flex min-h-8 min-w-0 items-center gap-2.5 text-left text-ui text-foreground enabled:hover:underline"
            disabled={local ? !actions : !classic && !project?.repo}
            onClick={configure}>
            <span className="min-w-0 truncate" title={local?.path ?? name}>{name}</span>
            {project?.audience === "private" && <Lock aria-label="Private" className="size-3 shrink-0 text-muted-foreground" />}
          </button>
        </span>
        <span className="project-repos truncate" title={repos}>{repos}</span>
        <span className="project-setup truncate">{version ? <>Configured <span className="opacity-70">at v{version}</span></> : "Default"}</span>
        <span className="project-snapshot flex items-center gap-2">
          <span className={`size-1.5 rounded-full ${snapshot === "Ready" ? "bg-accent-add" : "bg-muted-foreground/50"}`} />{snapshot}
        </span>
        <span>{age(row.updated, now)}</span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon-sm" variant="ghost" aria-label={`Actions for ${name}`}><Ellipsis /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            {local && actions && <DropdownMenuItem onSelect={edit}><Pencil />Edit project</DropdownMenuItem>}
            {local && <DropdownMenuItem onSelect={() => void run(async () => {
              await navigator.clipboard.writeText(readablePath(local.path)); setNotice("Project path copied.");
            })}><Copy />Copy path</DropdownMenuItem>}
            {repositories.map(repo => /^[\w.-]+\/[\w.-]+$/.test(repo) && <DropdownMenuItem key={repo}
              onSelect={() => void run(() => external("https://github.com/" + repo))}>
              <GitHubIcon /><span className="truncate">Open {repo}</span>
            </DropdownMenuItem>)}
            {canSetup && !project && slug?.startsWith("github.com/") &&
              <DropdownMenuItem onSelect={() => setSetup(slug.slice(11))}><Cloud />Set up in Cloud</DropdownMenuItem>}
            {project && (Object.keys(panels) as Panel[]).map(key => {
              const { label, icon: Icon } = panels[key];
              return <DropdownMenuItem key={key} disabled={!classic} onSelect={() => setPanel({ project, panel: key })}><Icon />{label}</DropdownMenuItem>;
            })}
            {local && actions && <DropdownMenuItem variant="destructive" onSelect={() => setRemoving(row)}>
              <Trash2 />{project ? "Remove local project" : "Remove project"}
            </DropdownMenuItem>}
            {project && classic && project.creator === overview?.user.id &&
              <DropdownMenuItem variant="destructive" onSelect={() => setRemoving({ ...row, local: undefined })}><Trash2 />Archive Cloud project</DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>;
    })}
    {!!deleted.length && <>
      <Group label="Deleted" count={deleted.length} />
      {deleted.map(p => <div key={p.key} className="project-grid project-row project-deleted text-muted-foreground">
        <span className="flex min-w-0 items-center gap-2.5"><Mark project={p.local} /><span className="truncate" title={p.local?.path ?? p.name}>{p.name}</span></span>
        <span className="text-xs">Deleted {age(p.updated, now)}</span>
        <Button size="sm" variant="ghost" className="justify-self-end" disabled={busy || !p.restore}
          aria-label={`Restore ${p.name}`} onClick={() => void run(async () => { await p.restore!(); setSearch(""); })}>Restore</Button>
      </div>)}
    </>}
    <button className="project-band mt-12 gap-2 text-left" data-setting="GitHub repository"
      onClick={() => void run(() => external("https://github.com/settings/installations"))}>
      <GitHubIcon className="size-3.5 shrink-0" />Don’t see a repository? Manage the GitHub installation
      <ChevronRight className="ml-auto size-3.5 shrink-0" />
    </button>
    <div className="mt-3 flex flex-wrap items-center justify-end gap-2 text-muted-foreground empty:hidden">
      {classic && <Button variant="ghost" size="sm" data-setting="Issue sources" onClick={() => setWorkspaceOpen(true)}>Workspace projects</Button>}
      {canSetup && overview && w && <>
        <Button variant="ghost" size="sm" onClick={() => setSetup("")}>Set up in Cloud</Button>
        <ManageLogins overview={overview} workspace={w.id} />
      </>}
    </div>
    {creating && actions && <NewProjectDialog initialQuery={search.trim()} initialServer={LOCAL}
      hidden={hidden} setHidden={setHidden} projects={attached.flatMap(machinesOf)}
      onClose={() => setCreating(false)} onAttached={(server, list) => { setSearch(""); setDescending(true); actions.onAttached(server, list); }} />}
    {editing && actions && <EditProjectDialog project={editing} onOpenChange={open => { if (!open) setEditing(null); }}
      onSave={(path, edit) => actions.onUpdate(path, edit, editing)}
      onRemove={() => setRemoving(rows.find(row => row.local?.path === editing.path))} />}
    {removing && <Dialog open onOpenChange={() => setRemoving(undefined)}>
      <DialogContent className="text-ui">
        <DialogTitle>Remove {removing.name}?</DialogTitle>
        <DialogDescription>{removing.local ? "Your folders and threads will stay on their machines." : "You can restore this Cloud project from Deleted."}</DialogDescription>
        {removing.local ? machinesOf(removing.local).map(p => <Button key={p.path} variant="destructive"
          onClick={() => { actions!.onRemove(p.path); setRemoving(undefined); }}>
          Remove from {serverName(serverOfPath(p.path))}
        </Button>) : <Button variant="destructive" onClick={() => {
          void run(() => archive(removing.cloud!, true)); setRemoving(undefined);
        }}>Archive Cloud project</Button>}
      </DialogContent>
    </Dialog>}
    {classic && workspaceOpen && <Dialog open onOpenChange={setWorkspaceOpen}>
      <DialogContent className={`${drawer} content-start`} aria-describedby={undefined}>
        <DialogTitle>Workspace projects</DialogTitle>
        <WorkspaceSettings section="Projects" projectSetup={projectSetup} />
      </DialogContent>
    </Dialog>}
    {classic && w && overview && panel && <ProjectEnvironment {...panel} w={w} overview={overview} owner={panel.project.creator === overview.user.id}
      workspace={w.id} simulated={overview.local} close={() => setPanel(undefined)} />}
    {canSetup && w && overview && setup !== undefined && <Dialog open onOpenChange={() => setSetup(undefined)}>
      <DialogContent className={`${drawer} content-start`}>
        <DialogTitle>Set up in Cloud</DialogTitle>
        <DialogDescription>Set up a private repository in {w.name}.</DialogDescription>
        <PrivateProjectSetup overview={overview} workspace={w.id} initialRepo={setup}
          onCreated={repo => { setSearch(""); setNotice(`${repo} added to ${w.name}.`); setSetup(undefined); }} />
      </DialogContent>
    </Dialog>}
  </div>;
}

function Group({ label, count }: { label: string; count: number }) {
  return <h2 data-setting={label} className="project-band gap-1.5">{label} <span className="opacity-60">{count}</span></h2>;
}

const tile = "size-8 shrink-0 rounded-lg bg-foreground/[.08]";

function Mark({ project }: { project?: Project }) {
  return <span className={`grid place-items-center ${tile}`}>
    <ProfileIcon appearance={projectAppearance(project ?? { icon: null, color: null })} className="size-4" />
  </span>;
}

/// The project's mark, saved on every pick. Arrow keys pick as they move, so
/// saves run one at a time and only the newest waiting pick follows.
function EditableMark({ project, onSave, onError }: {
  project: Project; onSave: (mark: ProjectAppearance) => Promise<void>; onError: (message: string) => void;
}) {
  const [draft, setDraft] = useState<ProjectAppearance>();
  const [error, setError] = useState("");
  const save = useRef(onSave);
  save.current = onSave;
  // The page's own message can be scrolled away, so the picker says it too.
  const report = (message: string) => { setError(message); onError(message); };
  const waiting = useRef<ProjectAppearance>(undefined);
  const saving = useRef(false);
  const change = async (mark: ProjectAppearance) => {
    setDraft(mark);
    waiting.current = mark;
    if (saving.current) return;
    saving.current = true;
    report("");
    try {
      while (waiting.current) {
        const next = waiting.current;
        waiting.current = undefined;
        await save.current(next);
      }
    } catch (e) {
      waiting.current = undefined;
      report(e instanceof Error ? e.message : String(e));
    } finally {
      saving.current = false;
      setDraft(undefined);
    }
  };
  return <ProjectAppearancePicker value={draft ?? projectAppearance(project)} label={`Change icon for ${project.name}`}
    onChange={mark => void change(mark)} error={error} className={`${tile} hover:bg-foreground/[.14] dark:hover:bg-foreground/[.14]`} />;
}

function age(at: number, now: number) {
  if (!at) return "—";
  if (now - at < 60000) return "just now";
  const text = relativeTime(new Date(at).toISOString());
  return /^\d+[mhd]$/.test(text) ? text + " ago" : text;
}
