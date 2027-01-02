import { useTranslate } from "@/lib/i18n";
import { useEffect, useEffectEvent, useContext, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Check, Ellipsis, Plus, Search, Settings, SquarePen, Upload } from "lucide-react";
import { localOnlyBuild, useCloudAccount, selectWorkspace } from "@/lib/workspaceCloud";
import { workSummary } from "./atomWork";
import { WorkspaceData } from "./data";
import { ThreadActivity } from "./ThreadActivity";
import AgentIcon from "@/components/AgentIcon";
import AtomAvatar from "@/components/atoms/AtomAvatar";
import AtomMachine from "@/components/atoms/AtomMachine";
import { atomPreview, type Atom } from "@/components/atoms/types";
import LogoOrb from "@/components/LogoOrb";
import { HoverCard } from "radix-ui";
import { useWarmHoverCard } from "@/hooks/useWarmHoverCard";
import { useWorkspacePreview, type PreviewHeroProps } from "@/components/WorkspacePreview";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useSessionDerived } from "@/lib/sessionStore";
import { channel } from "@/lib/channel";
import { relativeTime } from "@/lib/format";
import { useCloudAtoms } from "@/lib/cloudThreads";
import { serverOfPath } from "@/lib/transport";
import { useCloud } from "../cloud/useCloud";
import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";

type Workspace = { id: string; name: string; avatar: string };
const initial: Workspace[] = [{ id: "carbon", name: "Carbon", avatar: "carbon" }];

const storage = "demo.thread.workspaces";
const changed = channel<void>();
let spaces = readLocalStorage(storage, initial);
const imageKey = "carbon.workspace.images";
let images = readLocalStorage<Record<string, string>>(imageKey, {});

function saveAvatar(id: string, avatar: string) {
  images = { ...images, [id]: avatar };
  writeLocalStorage(imageKey, images);
  changed.emit();
}

function useWorkspaces() {
  const demo = useWorkspacePreview()?.demo;
  const { w, overview } = useCloudAccount("tasks");
  useSyncExternalStore(changed.subscribe, () => images);
  const list = useSyncExternalStore(changed.subscribe, () => spaces);
  function select(w: Workspace) {
    spaces = [w, ...spaces.filter(item => item.id !== w.id)];
    writeLocalStorage(storage, spaces);
    changed.emit();
  }
  if (demo) return { list, current: list[0], select, canCreate: true };
  const enrollment = overview?.hosted ?? overview?.sandbox;
  const canCreate = !!overview && !overview.demo && !overview.preview && !overview.local &&
    (!enrollment || (enrollment.enrollment && !overview.workspaces.some(item => item.owner)));
  const live = overview?.workspaces.map(({ id, name, logo }) => ({ id, name, avatar: logo ?? images[id] ?? "carbon" })) ?? [];
  const current = live.find(item => item.id === w?.id) ?? { id: "local", name: "Carbon", avatar: images.local ?? "carbon" };
  return { list: live.length ? live : [current], current, canCreate, select: (item: Workspace) => {
    if (item.id !== current.id) selectWorkspace(item.id);
    else if (item.avatar !== current.avatar) saveAvatar(item.id, item.avatar);
  } };

}

function Logo({ avatar, size }: { avatar: string; size: number }) {
  return avatar === "carbon" ? <LogoOrb state="idle" size={size} /> :
    <img alt="" className="rounded-[22%]" width={size} height={size} src={avatar} />;
}

export function WorkspaceLogo({ size }: { size: number }) {
  const { current } = useWorkspaces();
  return <Logo avatar={current.avatar} size={size} />;
}

async function avatarImage(file: File) {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 160;
  const side = Math.min(bitmap.width, bitmap.height);
  canvas.getContext("2d")!.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2,
    side, side, 0, 0, 160, 160);
  bitmap.close();
  return canvas.toDataURL("image/webp", 0.92);
}

export function WorkspaceForm({ workspace, done, create }: {
  workspace?: Workspace; done?: () => void; create?: (name: string) => Promise<string>;
}) {
  const tr = useTranslate();
  const { select } = useWorkspaces();
  const demo = useWorkspacePreview()?.demo;
  const [name, setName] = useState(workspace?.name ?? "");
  const [avatar, setAvatar] = useState(workspace?.avatar ?? "carbon");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  return <form className="grid gap-5 text-ui" onSubmit={async e => {
    e.preventDefault();
    if (busy || !name.trim() || !avatar) return;
    if (create) {
      setBusy(true);
      try {
        saveAvatar(await create(name.trim()), avatar);
      } catch (e) {
        setError(String(e));
        return;
      } finally {
        setBusy(false);
      }
    } else if (workspace || demo) {
      select({ id: workspace?.id ?? crypto.randomUUID(), name: name.trim(), avatar });
    } else return;
    setSaved(true);
    done?.();
  }}>
    {(demo || create) && <label className="grid gap-2">{tr("Workspace name")}
      <Input required maxLength={80} placeholder={tr("Workspace name")} value={name}
        onChange={e => { setName(e.target.value); setSaved(false); }} />
    </label>}
    <div className="grid gap-2" data-setting="Workspace avatar">
      {tr("Workspace avatar")}
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-2 grid size-14 place-items-center rounded-xl border bg-background">
          {avatar ? <Logo avatar={avatar} size={48} /> : <Upload className="size-4 text-muted-foreground" />}
        </div>
        <input hidden type="file" aria-label={tr("Workspace image")} ref={file} accept="image/png,image/jpeg,image/webp" onChange={async e => {
          const image = e.target.files?.[0];
          e.target.value = "";
          if (!image) return;
          setBusy(true);
          setSaved(false);
          setError("");
          try { setAvatar(await avatarImage(image)); }
          catch { setError(tr("Choose a PNG, JPEG or WebP image.")); }
          finally { setBusy(false); }
        }} />
        <Button variant="outline" type="button" size="sm" disabled={busy} onClick={() => file.current?.click()}>
          {avatar ? tr("Change image") : tr("Upload image")}
        </Button>
        {avatar !== "carbon" && <Button variant="ghost" type="button" size="sm" disabled={busy}
          onClick={() => { setAvatar("carbon"); setError(""); setSaved(false); }}>{tr("Use Carbon logo")}</Button>}
      </div>
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </div>
    <div className="flex items-center justify-end gap-3">
      {saved && <span role="status" className="text-muted-foreground">{tr("Saved")}</span>}
      <Button size="sm" disabled={busy || !name.trim() || !avatar}>{workspace ? tr("Save") : tr("Create workspace")}</Button>
    </div>
  </form>;
}

function LiveCreation({ close }: { close: () => void }) {
  const { enterWorkspace } = useCloud();
  return <WorkspaceForm create={name => enterWorkspace(false, name)} done={close} />;
}

function Onboarding({ close }: { close: () => void }) {
  const tr = useTranslate();
  const demo = useWorkspacePreview()?.demo;
  return <Dialog open onOpenChange={open => !open && close()}>
    <DialogContent aria-describedby={undefined} className="max-w-sm">
      <DialogTitle>{tr("Create a workspace")}</DialogTitle>
      {demo ? <WorkspaceForm done={close} /> : <LiveCreation close={close}/>}
    </DialogContent>
  </Dialog>;
}

export function WorkspaceIdentity() {
  const tr = useTranslate();
  const { current, canCreate } = useWorkspaces();
  const [creating, setCreating] = useState(false);
  return <section className="settings-section">
    <h2>{tr("Workspace")}</h2>
    <div className="settings-card p-4"><WorkspaceForm key={current.id} workspace={current} /></div>
    <Button disabled={!canCreate} variant="outline" size="sm" className="mt-3" onClick={() => setCreating(true)}><Plus />{tr("New workspace")}{!canCreate && tr(" · Unavailable")}</Button>
    {creating && <Onboarding close={() => setCreating(false)} />}
  </section>;
}

function Action({ label, icon, onClick }: { label: string; icon: ReactNode; onClick: () => void }) {
  return <Tooltip><TooltipTrigger asChild>
    <Button variant="ghost" size="icon-xs" aria-label={label} className="text-muted-foreground" onClick={onClick}>{icon}</Button>
  </TooltipTrigger><TooltipContent>{label}</TooltipContent></Tooltip>;
}

/// What each Atom last said, kept because its chat leaves memory when nobody reads it.
const lastPreviews = new Map<string, string>();

function AtomRow({ atom, selected, onSelect, summary }: Pick<PreviewHeroProps, "selected" | "onSelect" | "summary"> & { atom: Atom }) {
  const tr = useTranslate();
  const activity = summary?.(atom);
  const latest = useSessionDerived(atom.sessionId, atomPreview);
  if (latest) lastPreviews.set(atom.sessionId, latest);
  const preview = latest ?? lastPreviews.get(atom.sessionId);
  const last = useSessionDerived(atom.sessionId, events => events.at(-1)?.ts);
  const workspace = useContext(WorkspaceData);
  const item = workspace?.items.find(t => t.sessionId === atom.sessionId);
  const progress = workspace?.work && workSummary(atom.sessionId, workspace.items, workspace.work);
  const pending = workspace?.pool?.owner === atom.sessionId ? workspace.pool.pending : undefined;
  const needs = (progress?.requests ?? 0) + (pending?.filter(j => j.approval || j.failed).length ?? atom.pending?.blocked ?? 0);
  const running = progress?.counts.Running ?? 0;
  const queued = (progress?.counts.Queued ?? 0) + (pending?.filter(j => !j.approval && !j.failed).length ?? atom.pending?.queued ?? 0);
  const detail = [
    running && running + " " + tr("running"), queued && queued + " " + tr("queued"),
    progress?.unread && progress.unread + " " + tr("unread"),
    progress?.counts.Stopped && progress.counts.Stopped + " " + tr("stopped"),
  ].filter(Boolean).join(" · ");
  const loadedStatus = useSessionDerived(atom.sessionId, (_, session) => session?.status);
  const active = (workspace?.status[atom.sessionId] ?? loadedStatus ?? item?.status) === "in_progress";
  // What Cloud kept of a sleeping Atom's chat carries no times.
  const age = relativeTime(last || item?.modified || atom.created);
  const server = serverOfPath(atom.folder);
  const listed = useCloudAtoms().some(a => a.server === server) || !!item;
  const warm = useEffectEvent(() => workspace?.prefetch(atom.sessionId));
  useEffect(() => {
    if (listed) warm();
  }, [atom.sessionId, listed]);
  const card = useWarmHoverCard();
  const ui = useWorkspacePreview();
  return <HoverCard.Root open={card.open} onOpenChange={card.onOpenChange} openDelay={0} closeDelay={100}>
    <HoverCard.Trigger asChild onFocus={e => e.preventDefault()} onPointerLeave={card.onTriggerLeave}
      onPointerDown={() => card.onOpenChange(false)}>
      <button aria-current={selected === atom.sessionId} className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-sidebar-accent/50 aria-current:bg-sidebar-accent"
        onClick={() => onSelect(atom.sessionId)}>
        <span className="relative grid size-8 shrink-0 place-items-center overflow-hidden rounded-[5px]">
          <AtomAvatar look={atom.look} size={32} presence={activity?.presence ?? (needs ? "waiting" : active || running ? "working" : "idle")} />
          <AgentIcon harness={atom.harness} className="absolute right-px bottom-px size-2.5" />
        </span>
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="flex items-center justify-between gap-2 text-sm leading-5 text-foreground/80">
            <span className="flex min-w-0 items-center gap-1"><span className="truncate">{atom.name}</span><AtomMachine atom={atom} /></span>
            {activity?.badge ?? (needs ? <span className="shrink-0 text-xs text-accent-command">{needs} {needs === 1 ? tr("needs you") : tr("need you")}</span> : active ? <ThreadActivity sessionId={atom.sessionId} label={tr("Working")} /> : <span className="text-xs text-muted-foreground">{age}</span>)}
          </span>
          <span className="thread-fade text-xs leading-4 text-muted-foreground">{activity?.detail ?? (detail || preview || atom.role || "Start a conversation").replace(/\[([^\]]+)\]\((?:thread|report):[^)]+\)/g, "$1")}</span>
        </span>
      </button>
    </HoverCard.Trigger>
    <HoverCard.Portal>
      <HoverCard.Content ref={card.cardRef} side="right" align="start" sideOffset={8} collisionPadding={12}
        className="z-50 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0">
        {ui && <ui.SessionPreview sessionId={atom.sessionId} />}
      </HoverCard.Content>
    </HoverCard.Portal>
  </HoverCard.Root>;
}

export function ThreadHero({ atoms, onNew, onSettings, onSearch, onCreate, onManage, ...row }: PreviewHeroProps) {
  const tr = useTranslate();
  const { list, current, select, canCreate } = useWorkspaces();
  const demo = useWorkspacePreview()?.demo;
  const [creating, setCreating] = useState(() => !!demo && new URLSearchParams(location.search).has("onboarding"));
  const [collapsed, setCollapsed] = useState(false);
  return <div className="thread-hero flex max-h-[45%] shrink-0 flex-col px-2">
    <div className="flex h-11 shrink-0 items-center gap-1 pr-0 pl-2">
      {localOnlyBuild ? <span className="mr-auto"><Logo avatar={current.avatar} size={20} /></span> : <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button className="mr-auto rounded-md text-foreground" aria-label={tr("{{0}} workspace", current.name)}><Logo avatar={current.avatar} size={20} /></button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" sideOffset={8} className="w-52">
          {list.map(w => <DropdownMenuItem key={w.id} onSelect={() => select(w)}>
            <Logo avatar={w.avatar} size={14} /><span className="truncate">{w.name}</span>{w === current && <Check className="ml-auto" />}
          </DropdownMenuItem>)}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onSettings}><Settings />{tr("Workspace settings")}</DropdownMenuItem>
          <DropdownMenuItem disabled={!canCreate} onSelect={() => setCreating(true)}><Plus />{tr("New workspace")}{!canCreate && tr(" · Unavailable")}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>}
      <Action label={tr("Search")} icon={<Search className="size-3.5" />} onClick={onSearch} />
      <Action label={tr("New Thread")} icon={<SquarePen className="size-3.5" />} onClick={onNew} />
    </div>
    <div className="mt-3 mb-2 flex shrink-0 items-center gap-1 pl-2 text-ui">
      <h2 className="mr-auto truncate"><button className="text-ui" aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>{tr("Atoms")}</button></h2>
      <Action label={tr("New Atom")} icon={<Plus className="size-4" />} onClick={onCreate} />
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" aria-label={tr("Atom options")} className="text-muted-foreground"><Ellipsis className="size-4" /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem onSelect={onCreate}><Plus />{tr("New Atom")}</DropdownMenuItem>
          {onManage && <DropdownMenuItem onSelect={onManage}>{tr("Manage Atoms")}</DropdownMenuItem>}
          <DropdownMenuItem onSelect={() => setCollapsed(!collapsed)}>{collapsed ? tr("Show Atoms") : tr("Hide Atoms")}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    {!collapsed && <div className="min-h-0 overflow-auto">{atoms.map(atom => <AtomRow key={atom.id} atom={atom} {...row} />)}</div>}
    {creating && <Onboarding close={() => setCreating(false)} />}
  </div>;
}
