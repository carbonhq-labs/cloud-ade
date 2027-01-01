import { useTranslate, translate } from "@/lib/i18n";
import { ChevronDown, Folder, GitBranch, History, Inbox, Laptop, Link, Lock, Plus, Smile } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import CarbonIcon from "@/components/CarbonIcon";
import GitHubIcon from "@/components/GitHubIcon";
import ProjectAppearancePicker from "@/components/settings/ProjectAppearancePicker";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import Spinner from "@/components/ui/spinner";
import { pathBasename } from "@/lib/paths";
import { LOCAL_MACHINE, LOCAL_MACHINE_LOWER } from "@/lib/platform";
import { DEFAULT_PROFILE_APPEARANCE, PROFILE_ICON_LABELS } from "@/lib/profileAppearance";
import { isDefaultAppearance, projectMark, type ProjectAppearance } from "@/lib/projectAppearance";
import { lastSelected, remoteOf } from "@/lib/projectMachines";
import { serverName, useServers } from "@/lib/servers";
import { invoke, listen, LOCAL, type ServerId } from "@/lib/transport";
import { cn } from "@/lib/utils";
import { openCloudSettings, useCloudAccount } from "@/lib/workspaceCloud";
import type { CloneProgress, GithubRepo, Project } from "@/types/events";
import ProjectFolderPicker from "./ProjectFolderPicker";
import ProjectRepoPicker, { recordRepoPicks } from "./ProjectRepoPicker";
import { useProjectRepos } from "./useProjectRepos";

type Source = "github" | "folder" | "url" | "empty";
type Step = "sources" | Source | "review" | "destination";
type Props = {
  hidden: boolean;
  setHidden: (value: boolean) => void;
  initialQuery: string;
  initialServer: ServerId;
  projects: Project[];
  onClose: () => void;
  onAttached: (server: ServerId, list: Project[]) => void;
};

const row = "flex h-10 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-ui outline-none hover:bg-accent focus-visible:bg-accent [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground";
const input = "h-11 w-full shrink-0 border-b border-hairline px-4 text-ui outline-none placeholder:text-muted-foreground";
const heading = "px-2.5 py-1.5 text-xs font-medium text-muted-foreground";
const hint = "ml-auto min-w-0 truncate text-xs text-muted-foreground";
const machine = (id: string) => id === LOCAL ? LOCAL_MACHINE : serverName(id);

function Footer({ children }: { children: ReactNode }) {
  return <div className="flex shrink-0 items-center gap-2 border-t border-hairline px-4 py-2 text-xs text-muted-foreground">
    <CarbonIcon className="mr-auto opacity-60" />
    {children}
  </div>;
}

function Sources({ server, choices, onServer, repos, pick, close }: {
  server: ServerId; choices: ServerId[]; onServer: (id: ServerId) => void; repos: GithubRepo[] | null;
  pick: (source: Source) => void; close: () => void;
}) {
  const tr = useTranslate();
  const id = useId();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const owners = new Set(repos?.map(r => r.slug.split("/")[0]));
  const count = repos && (owners.size === 1 ? [...owners][0] + " · " : "") + repos.length + (repos.length === 1 ? " repo" : " repos");
  const sources = [
    { key: "github", label: tr("GitHub repository"), Icon: GitHubIcon, detail: count },
    { key: "folder", label: tr("Folder on a machine"), Icon: Laptop, detail: machine(server) },
    { key: "url", label: tr("Git URL"), Icon: GitBranch, detail: "Clone onto " + (server === LOCAL ? LOCAL_MACHINE_LOWER : machine(server)) },
    { key: "empty", label: tr("Empty project"), Icon: Inbox, detail: tr("No repository yet") },
  ] as const;
  const matches = sources.filter(item => item.label.toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <div className="flex items-center border-b border-hairline">
      <input autoFocus aria-label={tr("Search sources")} placeholder={tr("Search sources")} className={cn(input, "min-w-0 border-0")}
        role="combobox" aria-expanded aria-controls={id} aria-activedescendant={matches[index] && id + index}
        value={query} onChange={e => { setQuery(e.target.value); setIndex(0); }}
        onKeyDown={e => {
          if (!matches.length || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
          if (e.key === "Enter") {
            e.preventDefault();
            pick(matches[index].key);
          } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            setIndex((index + (e.key === "ArrowUp" ? -1 : 1) + matches.length) % matches.length);
          }
        }} />
      {choices.length > 1 && <DropdownMenu>
        <DropdownMenuTrigger asChild><Button type="button" className="mr-3" size="sm" variant="ghost">{machine(server)}<ChevronDown /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end"><DropdownMenuRadioGroup value={server} onValueChange={onServer}>
          {choices.map(id => <DropdownMenuRadioItem key={id} value={id}>{machine(id)}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup></DropdownMenuContent>
      </DropdownMenu>}
    </div>
    <div className="min-h-0 overflow-y-auto p-1.5">
      <h3 className={heading}>{tr("Where does this project live?")}</h3>
      <div id={id} role="listbox" aria-label={tr("Project sources")}>
        {matches.map(({ key, label, Icon, detail }, i) => <button key={key} type="button" role="option" aria-selected={index === i}
          id={id + i} className={cn(row, index === i && "bg-accent")} onMouseMove={() => setIndex(i)} onClick={() => pick(key)}>
          <Icon /><span className="shrink-0">{label}</span><span className={hint}>{detail}</span>
        </button>)}
        {!matches.length && <p role="status" className={heading}>{tr("No matching sources")}</p>}
      </div>
    </div>
    <Footer>{!!matches.length && <span className="flex items-center gap-1"><Kbd>↵</Kbd>{tr("Open")}</span>}
      <Button type="button" size="sm" variant="ghost" onClick={close}>{tr("Close")} <Kbd>Esc</Kbd></Button>
    </Footer>
  </>;
}

function ProjectAccess({ name, repo, canSetup, setup, onSetup, close }: {
  name: string; repo?: string; canSetup: boolean; setup: boolean; onSetup: (value: boolean) => void; close: () => void;
}) {
  const tr = useTranslate();
  const { overview } = useCloudAccount();
  const owner = overview?.user.name || overview?.user.email || "You";
  const [copied, setCopied] = useState("");
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="max-w-[min(28rem,95vw)] text-ui" aria-describedby={undefined}>
      <DialogTitle className="truncate pr-8 text-sm">{tr("Share")} {name || tr("project")}</DialogTitle>
      <div className="flex items-center justify-between">{tr("Access")} <span className="flex items-center gap-1 text-muted-foreground"><Lock className="size-3.5" />{tr("Only you")}</span></div>
      <div className="flex items-center gap-2"><span className="grid size-6 shrink-0 place-items-center rounded-md bg-accent">{owner[0]}</span>
        <span className="min-w-0 truncate">{owner}</span><span className={hint}>{tr("Owner")}</span></div>
      {canSetup ? <label className="flex items-center gap-2"><input type="checkbox" checked={setup} onChange={e => onSetup(e.target.checked)} />
        {tr("Set up workspace sharing after creation")}</label> :
        <p className="text-xs text-muted-foreground">{tr("Workspace sharing is unavailable for this project.")}</p>}
      <div className="flex items-center justify-between border-t border-hairline pt-3">
        <Button type="button" variant="outline" size="sm" disabled={!repo} onClick={async () => {
          try { await navigator.clipboard.writeText("https://github.com/" + repo); setCopied(translate("Copied")); }
          catch { setCopied(translate("Copy failed")); }
        }}><Link />{copied || (repo ? tr("Copy repository link") : tr("Copy link"))}</Button>
        <Button type="button" size="sm" onClick={close}>{tr("Done")}</Button>
      </div>
    </DialogContent>
  </Dialog>;
}

export default function NewProjectDialog(props: Props) {
  const choices = [LOCAL, ...useServers().filter(s => s.status === "connected" && !s.id.startsWith("cloud-")).map(s => s.id)];
  const [server, setServer] = useState(choices.includes(props.initialServer) ? props.initialServer : LOCAL);
  return <ProjectFlow key={server} {...props} server={server} choices={choices} onServer={setServer} />;
}

function ProjectFlow({ server, choices, onServer, onClose, projects, initialQuery, onAttached, hidden, setHidden }: Props & {
  server: ServerId; choices: ServerId[]; onServer: (id: ServerId) => void;
}) {
  const tr = useTranslate();
  const [step, setStep] = useState<Step>("sources");
  const [source, setSource] = useState<Source>("github");
  const [selected, setSelected] = useState<GithubRepo[]>([]);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [parent, setParent] = useState("~");
  const [mark, setMark] = useState<ProjectAppearance>(DEFAULT_PROFILE_APPEARANCE);
  const [iconOpen, setIconOpen] = useState(false);
  const [access, setAccess] = useState(false);
  const [setup, setSetup] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [progress, setProgress] = useState("");
  const running = useRef(false);

  const prepared = useRef(new Map<string, string>());
  const { overview, ready } = useCloudAccount();
  const canSetup = ready && !overview?.hosted && server === LOCAL;
  const { repos, loading, read, unavailable } = useProjectRepos(server, step === "github");
  const attached = new Set(projects.map(p => p.path));
  const git = url.trim();
  const validUrl = /^(?:(?:https:\/\/|ssh:\/\/(?:git@)?)[\w.-]+(?::\d+)?\/|git@[\w.-]+:)[\p{L}\p{N}_.~+/-]+$/u.test(git);
  const title = source === "url" ? git.replace(/\/+$/, "").split(/[/:]/).at(-1)!.replace(/\.git$/, "") : name.trim();
  const valid = title && !/[\\/:\x00-\x1f]|\.$/.test(title) && title.toLowerCase() !== ".git" && (source !== "url" || validUrl);
  const customIcon = !isDefaultAppearance(mark);
  const review = source === "github" ? "review" : source;
  const back = () => {
    setError("");
    if (step === "sources") onClose();
    else if (step === "destination") setStep(review);
    else if (step === "review") setStep("github");
    else setStep("sources");
  };
  const pick = (choice: Source) => {
    setError("");
    setSource(choice);
    setSetup(false);
    setMark(DEFAULT_PROFILE_APPEARANCE);
    setParent("~");
    setName(choice === "empty" ? initialQuery : "");
    setUrl(choice === "url" ? initialQuery : "");
    setStep(choice);
  };
  const create = async (paths?: string[]) => {
    if (running.current || (!paths && !valid)) return;
    if (!choices.includes(server)) return setError(tr("Connect the selected machine first."));
    running.current = true;
    setError("");
    setProgress("");
    setBusy(translate("Creating project…"));
    try {
      const folders = paths ? [...paths] : [];
      const clones = paths ? [] : source === "github" ? selected.map(r => ({ source: r.slug, path: r.path }))
        : [{ source: source === "url" ? git : null, path: null }];
      const grouped = clones.length > 1 || customIcon;
      let list: Project[] | undefined;
      const names = clones.map((repo, i) => i && repo.source ? pathBasename(repo.source) : title);
      const pendingNames = names.filter((_, i) => !clones[i].path);
      if (new Set(pendingNames).size !== pendingNames.length) throw Error("Choose a different project name to avoid duplicate clone folders.");
      for (const [i, repo] of clones.entries()) {
        const folder = names[i];
        const key = JSON.stringify([parent, folder, repo.source]);
        const prior = repo.path ?? prepared.current.get(key);
        if (prior) {
          folders.push(prior);
          continue;
        }
        setProgress("");
        if (repo.source) setBusy(translate("Cloning {{0}}", repo.source));
        const unsubscribe = repo.source && await listen<CloneProgress>("clone_progress", ({ payload, server: from }) => {
          if (from === server && payload.slug === repo.source) setProgress(payload.line);
        });
        try {
          const result = await invoke<Project[]>("create_machine_project", {
            parent, name: folder, source: repo.source, github: source === "github", folderOnly: grouped,
          }, server);
          if (!grouped) list = result;
          else {
            prepared.current.set(key, result[0].path);
            folders.push(result[0].path);
          }
        } finally { if (unsubscribe) unsubscribe(); }
      }
      if (!list) {
        const path = folders[0];
        const existing = folders.length === 1 && (paths || (!grouped && title === pathBasename(path)));
        list = existing ? await invoke<Project[]>("add_project", { path }, server)
          : await invoke<Project[]>("attach_project_folders", {
            folders, name: paths ? pathBasename(path) : title, ...projectMark(mark),
          }, server);
      }
      if (source === "github") recordRepoPicks(server, selected.map(repo => repo.slug));
      const project = lastSelected(list);
      onAttached(server, list);
      onClose();
      if (canSetup && setup && project) {
        const remote = remoteOf(project);
        openCloudSettings.emit({ projects: true, name: project.name, localPath: project.path, repo: remote?.startsWith("github.com/") ? remote.slice(11) : undefined });
      }
    } catch (e) {
      setHidden(false);
      setError(String(e));
    } finally {
      running.current = false;
      setBusy("");
    }
  };

  const action = source === "url" ? "Clone" : title ? "Create " + title : "Create project";
  const dismiss = () => busy ? setHidden(true) : onClose();
  return <Dialog open={!hidden} onOpenChange={open => { if (!open) dismiss(); }}>
    <DialogContent aria-describedby={undefined} showClose={false} onEscapeKeyDown={e => {
      if (step !== "sources" && !busy) { e.preventDefault(); back(); }
    }} className="top-[min(16vh,120px)] flex max-h-[82vh] max-w-[min(45rem,calc(100vw-2rem))] translate-y-0 flex-col gap-0 overflow-hidden rounded-xl p-0 text-ui">
      <DialogTitle className="sr-only">{tr("New project")}</DialogTitle>
      {busy ? <>
        <div role="status" className="flex items-center gap-2 px-4 py-3"><Spinner className="size-4 shrink-0" /><span className="truncate">{busy}</span></div>
        {progress && <p className="truncate px-4 pb-3 text-xs text-muted-foreground">{progress}</p>}
        <Footer><Button type="button" size="sm" variant="ghost" onClick={dismiss}>{tr("Close")} <Kbd>Esc</Kbd></Button></Footer>
      </> : <>
        {error && <p role="alert" className="shrink-0 border-b border-hairline px-4 py-2 text-destructive wrap-anywhere">{error}</p>}
        {step === "sources" ? <Sources {...{ server, choices, onServer, repos, pick }} close={onClose} />
          : step === "github" ? <ProjectRepoPicker {...{ server, initialQuery, repos, loading, unavailable, attached, selected }}
            onRefresh={read} onBack={back} onContinue={items => {
              setSelected(items);
              setName(pathBasename(items[0].slug));
              setStep("review");
            }} />
          : step === "folder" || step === "destination" ? <ProjectFolderPicker server={server} destination={step === "destination"}
            initialPath={step === "destination" ? parent : undefined} onBack={back} onSelect={paths => {
              if (step === "folder") void create(paths);
              else { setParent(paths[0]); setStep(review); }
            }} />
          : <>
            <input autoFocus className={input} aria-label={step === "url" ? tr("Git URL") : tr("Project name")}
              spellCheck={false} autoComplete="off" placeholder={step === "url" ? "https://github.com/owner/repo" : tr("Project name")}
              value={step === "url" ? url : name} onChange={e => {
                setError("");
                if (step === "url") setUrl(e.target.value);
                else setName(e.target.value);
              }} onKeyDown={e => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
                  e.preventDefault();
                  void create();
                }
              }} />
            <div className="min-h-0 overflow-y-auto p-1.5">
              {step === "review" && !!title && <button type="button" disabled={!valid} className={cn(row, "bg-accent")} onClick={() => void create()}>
                <Plus /><span className="min-w-0 truncate">{action}</span>
                <span className={hint}>{selected.map(r => r.slug).join(", ")}</span><Kbd>↵</Kbd>
              </button>}
              {step !== "url" && <h3 className={heading}>{tr("Settings")}</h3>}
              {(step !== "review" || selected.some(repo => !repo.path)) && <button type="button" className={row} onClick={() => setStep("destination")}>
                <Folder /><span className="min-w-0 truncate">{step === "empty" ? tr("Create in ") : tr("Clone into ")}{parent}</span><span className={hint}>{tr("Change")}</span>
              </button>}
              {step !== "url" && <>
                <button type="button" className={row} onClick={() => setAccess(true)}>
                  <Lock />{tr("Access")}<span className={hint}>{tr("Only you")}</span>
                </button>
                <div className="flex items-center rounded-lg pr-2.5 hover:bg-accent">
                  <button type="button" className={row} onClick={() => setIconOpen(true)}>
                    <Smile />{tr("Icon")}<span className={hint}>{mark.image ? tr("Image") : customIcon ? PROFILE_ICON_LABELS[mark.icon] : tr("Default")}</span>
                  </button>
                  <ProjectAppearancePicker label={tr("Project icon")} value={mark} onChange={setMark}
                    open={iconOpen} onOpenChange={setIconOpen} />
                </div>
                {step === "empty" && <button type="button" className={row} onClick={() => setName("Untitled project")}>
                  <History />{tr("Name")}<span className={hint}>{tr("Use Untitled project")}</span>
                </button>}
              </>}
            </div>
            <Footer>
              {!valid && <span className="min-w-0 truncate">{step === "url" ? git && tr("Enter an HTTPS or SSH Git URL") : title ? tr("Choose a valid folder name") : tr("Type a project name")}</span>}
              <Button type="button" variant="ghost" size="sm" onClick={back}>{tr("Back")} <Kbd>Esc</Kbd></Button>
              <Button type="button" size="sm" className="min-w-0 max-w-3/5 shrink" disabled={!valid} onClick={() => void create()}>
                <span className="truncate">{action}</span><Kbd className="bg-current/10 text-inherit">↵</Kbd>
              </Button>
            </Footer>
            {access && <ProjectAccess name={title} repo={source === "github" ? selected[0].slug : undefined}
              canSetup={canSetup} setup={setup} onSetup={setSetup} close={() => setAccess(false)} />}
          </>}
      </>}
    </DialogContent>
  </Dialog>;
}
