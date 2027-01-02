import { useTranslate } from "@/lib/i18n";
import { canvasPath } from "@/lib/canvasFile";
import { useCanvasActivity } from "@/lib/canvasActivity";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  CloudUpload,
  Ellipsis,
  Folder,
  FolderMinus,
  FolderPlus,
  LayoutGrid,
  List,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";

import { useSidebarResize } from "@/components/ResizeHandle";
import ShortcutKeys from "@/components/ShortcutKeys";
import { SidebarFrame } from "@/components/layout/AppShell";
import { SidebarSearch, sidebarRow } from "@/components/layout/SidebarSearch";
import { PenNib2Outline18 } from "@/components/icons/nucleo";
import { TabActivityBeam, TabActivityOrb } from "@/components/layout/TabActivity";
import { ItemTab, TitleInput } from "@/components/layout/ViewTabs";
import TabStrip from "@/components/layout/TabStrip";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import Segmented from "@/components/Segmented";
import { canvasKey, type CanvasAction, type CanvasFile, type useCanvasLibrary } from "@/hooks/useCanvasLibrary";
import { useHotkey, useDigitHotkey } from "@/hooks/useHotkey";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { projectLabel } from "@/lib/servers";
import type { Level } from "@/lib/spaceTabs";
import { invoke, LOCAL, serverOfPath } from "@/lib/transport";
import { useSpacesWorkspace } from "@/lib/workspaceCloud";
import { moveToWorkspace } from "@/lib/workspaceItems";
import { cn } from "@/lib/utils";
import type { Project, WorkspaceItem } from "@/types/events";
import LevelSwitch from "@/components/spaces/LevelSwitch";
import { SharedCanvas } from "@/components/cloud/SharedCanvas";
import { CanvasRailSlot } from "./CanvasBar";
import { CanvasEditor } from "./CanvasEditor";
import CanvasPicker from "./CanvasPicker";
import CanvasThumbnail, { thumbnailArrived } from "./CanvasThumbnail";
import { editedAt, WorkspaceCanvases } from "./WorkspaceCanvases";

type Library = ReturnType<typeof useCanvasLibrary>;
type Location = { project: string; folder: string };
type Creation = { kind: "create" | "folder"; project: string; name: string };
const basename = (folder: string) => folder.split("/").at(-1) ?? "";
const parent = (folder: string) => folder.split("/").slice(0, -1).join("/");

/** A card's preview slot. The picture is asked for once the card nears the screen; until then, nothing. */
function CanvasPreview({ file, archived }: { file: CanvasFile & { modified: number }; archived: boolean }) {
  const slot = useRef<HTMLSpanElement>(null);
  const [seen, setSeen] = useState(() => thumbnailArrived(file, archived, file.modified));
  useEffect(() => {
    const element = slot.current;
    if (!element || seen) return;
    const watch = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    }, { rootMargin: "200px" });
    watch.observe(element);
    return () => watch.disconnect();
  }, [seen]);
  return (
    <span ref={slot} className="relative flex aspect-[1.75] w-full items-center justify-center overflow-hidden rounded-md border border-hairline bg-background">
      {seen && <CanvasThumbnail file={file} archived={archived} modified={file.modified} />}
    </span>
  );
}

function CanvasTab({ file, active, onPick, onClose, onRename }: {
  file: CanvasFile;
  active: boolean;
  onPick: () => void;
  onClose: () => void;
  onRename: (name: string) => void;
}) {
  const tr = useTranslate();
  const working = useCanvasActivity(file);
  return (
    <ItemTab
      icon={working ? <TabActivityOrb description={tr("Agent is using this design")} /> : <PenNib2Outline18 className="size-3.5" />}
      // On the top edge: the lit tab's foot runs into the sheet.
      overlay={<TabActivityBeam active={working} top />}
      label={file.name}
      hint={canvasPath(file)}
      active={active}
      onPick={onPick}
      onClose={onClose}
      rename={{ title: file.name, save: onRename, label: tr("Canvas name") }}
    />
  );
}

export function CanvasTabs({ library, alignX }: { library: Library; alignX: number }) {
  const tr = useTranslate();
  const keys = [null, ...library.tabs.map(canvasKey)];
  const current = library.active ? canvasKey(library.active) : null;
  useHotkey(
    "tab.close",
    () => {
      if (current) library.close(current);
    },
    { enabled: !!current, page: true },
  );
  const step = (by: number) => library.select(keys[(keys.indexOf(current) + by + keys.length) % keys.length]);
  useHotkey("tab.prev", () => step(-1), { page: true });
  useHotkey("tab.next", () => step(1), { page: true });
  useDigitHotkey(
    "tab.pick",
    (i) => {
      if (i === 8 || i < keys.length) library.select(keys[i === 8 ? keys.length - 1 : i]);
    },
    { page: true },
  );
  return (
    <TabStrip label={tr("Canvas tabs")} alignX={alignX}>
      <ItemTab
        fixed
        icon={<LayoutGrid className="size-3.5" />}
        label={tr("Dashboard")}
        active={!current}
        onPick={() => library.select(null)}
      />
      {library.tabs.map((tab) => {
        const key = canvasKey(tab);
        return (
          <CanvasTab
            key={key}
            file={tab}
            active={key === current}
            onPick={() => library.select(key)}
            onClose={() => library.close(key)}
            onRename={(name) => void library.rename(tab, name)}
          />
        );
      })}
    </TabStrip>
  );
}

/// How many canvases stay loaded, the one on screen included. Each is a whole editor: measured, 150 to 750MB.
const KEPT = 3;

/** The open tabs whose editors stay loaded: the last few looked at, in the order of the tabs. */
function useKeptTabs({ tabs, active }: Library) {
  const current = active && canvasKey(active);
  const [recent, setRecent] = useState<string[]>([]);
  const open = tabs.map(canvasKey);
  const next = [...(current ? [current] : []), ...recent.filter((key) => key !== current && open.includes(key))].slice(0, KEPT);
  if (next.join("\n") !== recent.join("\n")) setRecent(next);
  return tabs.filter((tab) => next.includes(canvasKey(tab)));
}

export function CanvasLibrary({
  library,
  visit = 0,
  projects,
  collapsed,
  visible,
  onShared,
  onAttach,
  onSidebarWidth,
  onPeekHover,
  onPeekNavigate,
}: {
  library: Library;
  /** Goes up on each arrival at the library, which then starts afresh. Its open canvases stay. */
  visit?: number;
  projects: Project[];
  collapsed: boolean;
  visible: boolean;
  /** Whether a workspace's canvas is on screen, whose layers then own the sidebar's shortcut. */
  onShared?: (shown: boolean) => void;
  onAttach: (onPicked?: (path: string) => void) => void;
  onSidebarWidth: (width: number) => void;
  onPeekHover?: (over: boolean) => void;
  onPeekNavigate?: () => void;
}) {
  const tr = useTranslate();
  const { scope } = library;
  const { archived } = scope;
  const [query, setQuery] = useState("");
  const [layout, setLayout] = useLocalStorage<"grid" | "list">("carbon.canvasLibrary.layout", "grid");
  const [creation, setCreation] = useState<Creation | null>(null);
  const [moving, setMoving] = useState<CanvasFile | null>(null);
  const [removing, setRemoving] = useState<Location | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  // The menu's Rename opens the field only once the menu has closed, or the menu's focus trap keeps it.
  const pendingRename = useRef<string | null>(null);
  const [destination, setDestination] = useState("");
  const [error, setError] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const workspace = useSpacesWorkspace();
  const [level, setLevel] = useLocalStorage<Level>("carbon.canvasLibrary.level", "personal");
  const shared = workspace && level === "workspace" ? workspace.server : undefined;
  const [trash, setTrash] = useState(false);
  const [opened, setOpened] = useState<{ id: string; title: string; server: string } | null>(null);
  // The app's top rail belongs to the open tabs, and a shared canvas is not one of them.
  const [sharedStart, setSharedStart] = useState<HTMLElement | null>(null);
  const [sharedEnd, setSharedEnd] = useState<HTMLElement | null>(null);
  const sharedRail = useMemo(() => ({ start: sharedStart, end: sharedEnd, sidebar: 0, onSidebar: () => {} }), [sharedStart, sharedEnd]);
  const sharedOpen = shared && !library.active && opened?.server === shared ? opened : null;
  const sharedShown = visible && !!sharedOpen;
  useEffect(() => onShared?.(sharedShown), [onShared, sharedShown]);
  const openShared = ({ id, title }: Pick<WorkspaceItem, "id" | "title">) => { if (shared) setOpened({ id, title, server: shared }); };
  const kept = useKeptTabs(library);
  const [visited, setVisited] = useState(visit);
  if (visited !== visit) {
    setVisited(visit);
    setQuery("");
    setSearchOpen(false);
    setCreation(null);
    setMoving(null);
    setRemoving(null);
    setRenaming(null);
    setTrash(false);
    setOpened(null);
    setError("");
  }
  const { style, handle } = useSidebarResize();
  const sidebarWidth = Number(style.width);
  useLayoutEffect(() => { onSidebarWidth(sidebarWidth); }, [onSidebarWidth, sidebarWidth]);
  const search = useRef<HTMLInputElement>(null);
  const scopedProjects = projects.filter((p) => !scope.project || scope.project === p.path);
  const needle = query.trim().toLowerCase();
  const items = scopedProjects
    .flatMap((project) =>
      (library.libraries[project.path]?.canvases ?? [])
        .filter((file) => file.archived === archived && (archived || needle || file.folder === scope.folder))
        .filter((file) => `${file.name} ${file.folder} ${project.name}`.toLowerCase().includes(needle))
        .map((file) => ({ ...file, project: project.path, projectLabel: projectLabel(project) })),
    )
    .sort((a, b) => b.modified - a.modified || a.name.localeCompare(b.name));
  const folders = archived
    ? []
    : scopedProjects.flatMap((project) =>
        (library.libraries[project.path]?.folders ?? [])
          .filter((folder) => (needle ? folder.toLowerCase().includes(needle) : parent(folder) === scope.folder))
          .map((folder) => ({ project: project.path, projectLabel: projectLabel(project), folder })),
      );
  const browse = (where: Location, archive = false) => {
    library.setLocation({ project: where.project, folder: where.folder, archived: archive });
    setQuery("");
    library.select(null);
    setError("");
  };
  const mutate = async (project: string, action: CanvasAction) => {
    setError("");
    library.clearRenameError();
    try {
      return await library.change(project, action);
    } catch (err) {
      setError(String(err));
      return false;
    }
  };
  const toWorkspace = async (file: CanvasFile) => {
    if (!workspace) return;
    setError("");
    library.close(canvasKey(file));
    try { await moveToWorkspace(workspace.server, { kind: "canvas", projectPath: file.project, folder: file.folder, name: file.name }); }
    catch (reason) { setError(String(reason)); }
    library.refresh();
  };
  const create = (kind: Creation["kind"]) => {
    if (shared) {
      setError("");
      library.select(null);
      void invoke<WorkspaceItem>("create_canvas", { title: tr("Untitled") }, shared).then(openShared, (reason) => setError(String(reason)));
      return;
    }
    if (kind === "create" && scope.project) {
      void mutate(scope.project, { kind, folder: scope.folder });
      return;
    }
    if (kind === "folder" && !projects.length) {
      onAttach();
      return;
    }
    setError("");
    setCreation({ kind, project: scope.project || projects[0]?.path || "", name: "" });
  };
  const attachForCreation = () => onAttach((project) =>
    setCreation((draft) => draft && { ...draft, project }),
  );
  const submit = async () => {
    if (!creation?.project) return;
    const { kind, name, project } = creation;
    const folder = project === scope.project ? scope.folder : "";
    const action: CanvasAction = kind === "folder" ? { kind, folder, name: name.trim() } : { kind, folder };
    if (await mutate(project, action)) setCreation(null);
  };
  useHotkey(
    "search",
    () => {
      library.select(null);
      setSearchOpen(true);
      requestAnimationFrame(() => search.current?.focus());
    },
    { enabled: visible, page: true },
  );
  useHotkey("session.new", () => create("create"), { enabled: visible });
  const activatePeekSearch = () => {
    onPeekNavigate?.();
    requestAnimationFrame(() => search.current?.focus());
  };
  const searchBox = (floating = false) => (
    <SidebarSearch label={tr("Search canvases")} focusOnMount={!floating} onFocus={floating ? activatePeekSearch : undefined} inputRef={floating ? undefined : search} open={searchOpen} value={query}
      onOpenChange={(open) => {
        if (open) {
          if (floating) activatePeekSearch();
          library.select(null);
        }
        setSearchOpen(open);
      }}
      onChange={(value) => {
        library.select(null);
        setQuery(value);
      }}
    />
  );
  const projectOptions = projects.map((project) => ({ value: project.path, label: projectLabel(project) }));
  const projectFilter = (
    <CanvasPicker filter label={tr("Filter by project")} value={scope.project} onAttach={() => { onPeekNavigate?.(); onAttach(); }}
      options={[{ value: "", label: tr("All projects") }, ...projectOptions]}
      onChange={(project) => { onPeekNavigate?.(); browse({ project, folder: "" }, archived); }} />
  );
  const collection =
    layout === "grid" ? "grid grid-cols-[repeat(auto-fill,minmax(min(100%,13.5rem),1fr))] gap-3" : "grid gap-1";
  const levels = workspace && <LevelSwitch level={shared ? "workspace" : "personal"} onPick={(next) => {
    onPeekNavigate?.();
    library.select(null);
    setLevel(next);
    setOpened(null);
    setTrash(false);
    setError("");
  }} />;
  const title = shared ? trash ? tr("Trash") : tr("Dashboard") : archived ? tr("Archive") : basename(scope.folder) || tr("Dashboard");
  return (
    <main aria-label={tr("Design workspace")} className="relative flex min-h-0 min-w-0 flex-1">
      {(onPeekHover || (!library.active && !collapsed)) && (
        <SidebarFrame onPeekHover={onPeekHover}>
          <aside
            aria-label={tr("Canvas library navigation")}
            style={style}
            className="relative flex min-h-0 shrink-0 flex-col"
          >
            {!collapsed && handle}
            {levels && <div className="px-2 pt-3">{levels}</div>}
            <div className="flex flex-col gap-px px-2 pt-3">
              <Button variant="ghost" size="sm" className={sidebarRow} disabled={library.busy} onClick={() => { onPeekNavigate?.(); create("create"); }}>
                <Plus />{tr("New canvas")}
                <ShortcutKeys ids={["session.new"]} className="ml-auto" />
              </Button>
              {searchBox(!!onPeekHover)}
            </div>
            {!shared && <div className="mt-4 px-2 pb-1">{projectFilter}</div>}
            <nav className={cn("flex min-h-0 flex-col gap-px overflow-y-auto px-2", shared && "mt-4")}>
              {[
                { label: tr("Dashboard"), icon: LayoutGrid, archive: false },
                shared ? { label: tr("Trash"), icon: Trash2, archive: true } : { label: tr("Archive"), icon: Archive, archive: true },
              ].map(({ label, icon: Icon, archive }) => (
                <Button key={label} variant="ghost" size="sm"
                  aria-current={(shared ? trash : archived) === archive && !library.active ? "page" : undefined}
                  onClick={() => {
                    onPeekNavigate?.();
                    if (shared) { library.select(null); setOpened(null); setTrash(archive); }
                    else browse({ project: scope.project, folder: "" }, archive);
                  }}
                  className={cn(sidebarRow, "aria-[current=page]:bg-sidebar-accent aria-[current=page]:text-sidebar-foreground")}
                >
                  <Icon />{label}
                </Button>
              ))}
            </nav>
          </aside>
        </SidebarFrame>
      )}
      {/* Laid over the page, not in its row, so the library's sidebar coming and going never resizes them. */}
      <div className={cn("absolute inset-0 overflow-hidden", !library.active && "pointer-events-none")}>
        {kept.map((file) => {
          const shown = !!library.active && canvasKey(library.active) === canvasKey(file);
          return (
            <div key={canvasKey(file)} className={cn("absolute inset-0 flex", !shown && "pointer-events-none")}>
              <CanvasEditor file={file} shown={shown}
                libraryError={!shown || creation || moving || removing ? "" : error || library.renameError} />
            </div>
          );
        })}
      </div>
      {workspace && sharedOpen && (
        <div className="absolute inset-0 z-10 flex flex-col bg-background">
          <div className="flex shrink-0 items-center gap-2 border-b border-hairline px-3 py-1.5 text-ui">
            <Button variant="ghost" size="sm" onClick={() => setOpened(null)}><ArrowLeft />{tr("Canvases")}</Button>
            <span className="truncate font-medium">{sharedOpen.title}</span>
            <span className="truncate text-xs text-muted-foreground">{workspace.name}</span>
            <span ref={setSharedStart} className="ml-1 flex" />
            <span ref={setSharedEnd} className="ml-auto flex" />
          </div>
          <div className="relative flex min-h-0 flex-1 overflow-hidden">
            <CanvasRailSlot.Provider value={sharedRail}>
              <SharedCanvas key={sharedOpen.id} server={workspace.server} id={sharedOpen.id} shown={visible} />
            </CanvasRailSlot.Provider>
          </div>
        </div>
      )}
      {/* Hidden rather than taken down, so its pictures and its scroll are there on the way back. */}
      <section className={cn("content-backdrop library-pane min-w-0 flex-1 flex-col overflow-hidden pt-8", library.active ? "hidden" : "flex")}>
          <div className="shrink-0 px-(--library-header-inset)">
            {collapsed && (
              <div className="mb-4 flex flex-wrap items-center gap-2">
                {levels}
                <div className="w-48 max-w-full">{searchBox()}</div>
                {!shared && projectFilter}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => shared ? setTrash(!trash) : browse({ project: scope.project, folder: "" }, !archived)}
                >
                  {shared ? trash ? tr("Dashboard") : tr("Trash") : archived ? tr("Dashboard") : tr("Archive")}
                </Button>
              </div>
            )}
            <header className="mb-8 flex flex-wrap items-center justify-between gap-3">
              <h1 className="truncate text-xl font-medium">{title}</h1>
              <div className="flex flex-wrap items-center gap-2">
                {!(shared ? trash : archived) && (
                  <>
                    <Button size="sm" disabled={library.busy} onClick={() => create("create")}>
                      <Plus />
                      {tr("New canvas")}
                    </Button>
                    {!shared && <Button variant="secondary" size="sm" disabled={library.busy} onClick={() => create("folder")}>
                      <FolderPlus />
                      {tr("New folder")}
                    </Button>}
                  </>
                )}
                <Segmented
                  label={tr("Library layout")}
                  value={layout}
                  onPick={setLayout}
                  options={[
                    { value: "list", label: tr("List view"), content: <List className="size-3.5" /> },
                    { value: "grid", label: tr("Grid view"), content: <LayoutGrid className="size-3.5" /> },
                  ]}
                />
              </div>
            </header>
          </div>
          <div className="min-h-0 flex-1 overflow-auto px-(--library-content-inset) pb-8">
            {shared && workspace && (
              <WorkspaceCanvases workspace={workspace} active={visible && !library.active && !sharedOpen} query={needle} trash={trash}
                layout={layout} collection={collection} projects={projects.filter((project) => serverOfPath(project.path) === LOCAL)}
                failure={error} onFailure={setError} onOpen={openShared} onMoved={library.refresh} onAttach={() => onAttach()} />
            )}
            {!shared && <>
            {library.errors.length > 0 && (
              <div role="alert" className="mb-3 text-ui text-destructive">
                {library.errors.join(" · ")}{" "}
                <Button size="xs" variant="ghost" onClick={library.refresh}>
                  {tr("Retry")}
                </Button>
              </div>
            )}
            {(error || library.renameError) && !creation && !moving && !removing && (
              <p role="alert" className="mb-3 text-ui text-destructive">
                {error || library.renameError}
              </p>
            )}
            <div className={cn(collection, folders.length > 0 && "mb-3")}>
              {folders.map((f) => (
                <article
                  key={canvasKey({ ...f, name: "" })}
                  className="relative min-w-0 rounded-lg border border-hairline bg-surface-frame/30 hover:bg-sidebar-accent/50"
                >
                  <button
                    onClick={() => browse(f)}
                    className="flex w-full cursor-pointer items-center gap-3 p-3 pr-10 text-left"
                  >
                    <Folder className="size-5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0">
                      <span className="block truncate text-ui font-medium">{basename(f.folder)}</span>
                      <span className="block truncate text-xs text-muted-foreground">{f.projectLabel}</span>
                    </span>
                  </button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        aria-label={tr("Actions for folder {{0}}", basename(f.folder))}
                        variant="ghost"
                        size="icon-xs"
                        disabled={library.busy}
                        className="absolute top-2 right-2 text-muted-foreground"
                      >
                        <Ellipsis />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="min-w-40">
                      <DropdownMenuItem className="text-ui" onSelect={() => { setError(""); setRemoving(f); }}>
                        <FolderMinus />
                        {tr("Remove folder…")}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </article>
              ))}
            </div>
            <div className={collection}>
              {items.map((file) => {
                const key = canvasKey(file);
                const editing = renaming === key;
                const title = editing ? (
                  <span className="-mx-1 block w-fit max-w-full truncate rounded-sm px-1 text-ui font-medium ring-1 ring-ring/60">
                    <TitleInput title={file.name} label={tr("Canvas name")} onDone={() => setRenaming(null)}
                      onSave={(to) => { setError(""); void library.rename(file, to); }} />
                  </span>
                ) : (
                  <span className="block truncate text-ui font-medium">{file.name}</span>
                );
                const body = (
                  <>
                    {layout === "list" && <PenNib2Outline18 className="size-4 shrink-0 text-muted-foreground" />}
                    <span className="block min-w-0 flex-1 py-2.5 pr-9 pl-3">
                      {title}
                      <span className="block truncate text-xs text-muted-foreground">
                        {file.projectLabel}
                        {file.folder && ` / ${file.folder}`} · {editedAt(file.modified)}
                      </span>
                    </span>
                    {layout === "grid" && (
                      <span aria-hidden className="w-full px-2 pb-2">
                        <CanvasPreview file={file} archived={archived} />
                      </span>
                    )}
                  </>
                );
                const shape = cn("flex w-full text-left", layout === "grid" ? "flex-col" : "items-center gap-3 px-3");
                return (
                <article
                  key={key}
                  className="group relative min-w-0 overflow-hidden rounded-lg border border-hairline bg-surface-frame/30 hover:border-foreground/20"
                >
                  {/* A field inside a button would open the canvas on every click into it. */}
                  {editing ? (
                    <div className={shape}>{body}</div>
                  ) : (
                    <button disabled={archived} onClick={() => library.open(file)}
                      className={cn(shape, "cursor-pointer disabled:cursor-default")}>
                      {body}
                    </button>
                  )}
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        aria-label={tr("Actions for {{0}}", file.name)}
                        variant="ghost"
                        size="icon-xs"
                        disabled={library.busy}
                        className="absolute top-2 right-2 text-muted-foreground"
                      >
                        <Ellipsis />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="min-w-40"
                      onCloseAutoFocus={(e) => {
                        if (!pendingRename.current) return;
                        e.preventDefault();
                        setRenaming(pendingRename.current);
                        pendingRename.current = null;
                      }}>
                      {!archived && workspace && serverOfPath(file.project) === LOCAL && (
                        <DropdownMenuItem className="text-ui" onSelect={() => void toWorkspace(file)}>
                          <CloudUpload />
                          {tr("Move to workspace")}
                        </DropdownMenuItem>
                      )}
                      {!archived && (
                        <DropdownMenuItem
                          className="text-ui"
                          onSelect={() => {
                            setError("");
                            library.clearRenameError();
                            pendingRename.current = key;
                          }}
                        >
                          <Pencil />
                          {tr("Rename")}
                        </DropdownMenuItem>
                      )}
                      {!archived && (
                        <DropdownMenuItem
                          className="text-ui"
                          onSelect={() => {
                            setError("");
                            setDestination(file.folder);
                            setMoving(file);
                          }}
                        >
                          <Folder />
                          {tr("Move to folder…")}
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem
                        className="text-ui"
                        onSelect={() =>
                          void mutate(file.project, {
                            kind: archived ? "restore" : "archive",
                            folder: file.folder,
                            name: file.name,
                          })
                        }
                      >
                        {archived ? <ArchiveRestore /> : <Archive />}
                        {archived ? tr("Restore") : tr("Archive")}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </article>
                );
              })}
            </div>
            {!items.length && !folders.length && !library.errors.length && (
              <div className="flex min-h-52 flex-col items-center justify-center gap-2 text-center text-ui text-muted-foreground">
                {archived ? <Archive className="size-6" /> : <PenNib2Outline18 className="size-6" />}
                {library.loading
                  ? tr("Loading canvases…")
                  : needle
                    ? tr("No matching canvases")
                    : archived
                      ? tr("No archived canvases")
                      : !projects.length
                        ? tr("Attach a project to create a canvas.")
                        : tr("No canvases yet")}
                {!projects.length && !library.loading && (
                  <Button size="sm" variant="secondary" onClick={() => onAttach()}>
                    {tr("Attach project")}
                  </Button>
                )}
              </div>
            )}
            </>}
          </div>
      </section>
      <Dialog
        open={visible && !!(creation || moving || removing)}
        onOpenChange={(open) => {
          if (!open && !library.busy) {
            setCreation(null);
            setMoving(null);
            setRemoving(null);
            setError("");
          }
        }}
      >
        <DialogContent {...(!removing && { "aria-describedby": undefined })}>
          <DialogTitle>
            {removing ? tr("Remove “{{0}}”?", basename(removing.folder)) : moving ? tr("Move canvas") : creation?.kind === "folder" ? tr("New folder") : tr("New canvas")}
          </DialogTitle>
          {removing && (
            <DialogDescription>
              {tr("Canvases and subfolders move up one level. Moved items get a numbered suffix if the parent already has that name.")}
            </DialogDescription>
          )}
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (removing) {
                void mutate(removing.project, { kind: "removeFolder", folder: removing.folder })
                  .then((ok) => { if (ok) setRemoving(null); });
              } else if (moving) {
                void mutate(moving.project, {
                  kind: "move",
                  name: moving.name,
                  folder: moving.folder,
                  destination,
                }).then((ok) => {
                  if (ok) setMoving(null);
                });
              } else void submit();
            }}
          >
            {creation && (
              <>
                {projectOptions.length ? (
                  <CanvasPicker label={tr("Destination project")} value={creation.project} options={projectOptions}
                    onChange={(project) => setCreation({ ...creation, project })}
                    onAttach={creation.kind === "create" ? attachForCreation : undefined} />
                ) : (
                  <Button type="button" variant="secondary" size="sm" onClick={attachForCreation}>
                    <FolderPlus />{tr("Attach project…")}
                  </Button>
                )}
                {creation.kind === "folder" && (
                  <Input
                    aria-label={tr("Folder name")}
                    placeholder={tr("Folder name")}
                    autoFocus
                    value={creation.name}
                    onChange={(e) => setCreation({ ...creation, name: e.target.value })}
                  />
                )}
              </>
            )}
            {moving && (
              <CanvasPicker label={tr("Destination folder")} value={destination} onChange={setDestination}
                options={[
                  { value: "", label: tr("Dashboard") },
                  ...(library.libraries[moving.project]?.folders ?? []).map((folder) => ({ value: folder, label: folder })),
                ]} />
            )}
            {error && (
              <p role="alert" className="text-ui text-destructive">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              {removing && (
                <Button type="button" variant="secondary" disabled={library.busy} onClick={() => { setRemoving(null); setError(""); }}>
                  {tr("Cancel")}
                </Button>
              )}
              <Button
                type="submit"
                disabled={library.busy || (!!creation && !creation.project) || (creation?.kind === "folder" && !creation.name.trim())}
              >
                {removing ? tr("Remove folder") : moving ? tr("Move") : creation?.kind === "folder" ? tr("Create folder") : tr("Create canvas")}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </main>
  );
}
