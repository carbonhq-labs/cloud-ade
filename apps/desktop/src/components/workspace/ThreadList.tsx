import { useTranslate } from "@/lib/i18n";
import { useRef, useState, type ReactNode } from "react";
import { ArrowUp, Check, ListFilter, Search, SlidersHorizontal, ChevronRight, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { RowAge } from "@/components/sidebar/ThreadContent";
import { projectOf } from "@/lib/projectFolders";
import type { Project, SessionIndexItem as Thread } from "@/types/events";
import { ThreadActivity } from "./ThreadActivity";
import { OwnerAvatar } from "./SessionCard";

export const iconButton = (label: string, icon: ReactNode, onClick: () => void, disabled = false) =>
  <Tooltip><TooltipTrigger asChild>
    <Button size="icon-xs" variant="ghost" aria-label={label} disabled={disabled} className="rounded-full text-muted-foreground hover:text-foreground"
      onClick={onClick}>{icon}</Button>
  </TooltipTrigger><TooltipContent side="bottom">{label}</TooltipContent></Tooltip>;

export type ThreadGrouping = {
  tools: (controls: ReactNode) => ReactNode;
  order: readonly string[];
  name: (thread: Thread) => string;
  search: (thread: Thread) => string;
  selected: string;
  select: (name: string) => void;
  pending?: (group: string, term: string, project: string) => ReactNode[];
  priority?: { name: string; jumpLabel: string };
};

export function ThreadList({ detail, grouping, threads, projects, busy, stopped, locked, searchText, select, start, startLabel, preview, meta, actions }: {
  detail?: ReactNode;
  grouping?: ThreadGrouping;
  threads: Thread[];
  projects: Project[];
  busy: (thread: Thread) => boolean;
  stopped?: (thread: Thread) => boolean;
  locked?: (thread: Thread) => boolean;
  searchText: (thread: Thread) => string;
  select: (thread: Thread) => void;
  start: () => void;
  startLabel?: string;
  preview: (id: string) => ReactNode;
  meta: (thread: Thread) => ReactNode;
  actions: (thread: Thread) => ReactNode;
}) {
  const tr = useTranslate();
  const [localFilter, setLocalFilter] = useState("All");
  const filter = grouping?.selected ?? localFilter;
  const scroll = useRef<HTMLDivElement>(null);
  const priorityHeader = useRef<HTMLButtonElement>(null);
  const [pastPriority, setPastPriority] = useState(false);
  const [project, setProject] = useState("");
  const [query, setQuery] = useState<string>();
  const [compact, setCompact] = useState(false);
  const [folded, setFolded] = useState<string[]>([]);
  if (detail) return <>{detail}</>;
  const term = query?.trim().toLowerCase();
  const matches = threads.filter(t => (!project || projectOf(projects, t.projectPath)?.path === project) &&
    (!term || [t.title, searchText(t), grouping?.search(t)]
      .join(" ").toLowerCase().includes(term)));
  const groupOf = grouping?.name ?? ((t: Thread) => busy(t) ? "Working" : stopped?.(t) ? "Stopped" : "Ready");
  const groups = (grouping?.order ?? ["Working", "Ready", "Stopped"]).map(name => ({
    name, items: matches.filter(t => groupOf(t) === name), pending: grouping?.pending?.(name, term ?? "", project) ?? [],
  })).filter(group => group.items.length || group.pending.length);
  const total = matches.length + groups.reduce((sum, group) => sum + group.pending.length, 0);
  const selected = groups.some(g => g.name === filter) ? filter : "All";
  const priority = grouping?.priority?.name === groups[0]?.name ? groups[0] : undefined;
  const jump = () => {
    if (!priority) return;
    setFolded(old => old.filter(name => name !== priority.name));
    scroll.current?.scrollTo(0, 0);
    priorityHeader.current?.focus({ preventScroll: true });
    setPastPriority(false);
  };
  function choose(name: string) {
    if (!grouping) return setLocalFilter(name);
    grouping.select(name);
    setFolded(old => old.filter(item => item !== name));
    scroll.current?.scrollTo(0, 0);
    setPastPriority(false);
  }
  function row(thread: Thread) {
    const { sessionId: id, title } = thread;
    return <div key={id} className="managed-row group/managed relative flex items-center rounded-md transition-colors duration-100 hover:bg-foreground/5 focus-within:bg-foreground/5">
      <Tooltip>
        <TooltipTrigger asChild>
          <button className={`flex min-w-0 flex-1 flex-col justify-center gap-0.5 rounded-md px-2 text-left ${compact ? "h-8" : "h-11"}`}
            onClick={() => select(thread)}>
            <span className="flex h-5 w-full items-center gap-2">
              <OwnerAvatar sessionId={id} />
              <span className="managed-title thread-fade min-w-0 flex-1 text-ui leading-5">{title}</span>
              <span className="w-14 shrink-0 text-right text-xs group-hover/managed:hidden group-focus-within/managed:hidden">
                {busy(thread) ? <ThreadActivity sessionId={id} label={tr("Working")} /> : <RowAge iso={thread.modified} />}
              </span>
            </span>
            {!compact && <span className="thread-fade flex h-4 w-full items-center gap-1.5 pl-6 text-xs leading-4">
              {meta(thread)}
            </span>}
          </button>
        </TooltipTrigger>
        <TooltipContent side="left" align="start" sideOffset={8} collisionPadding={6}
          className="max-w-none rounded-2xl border-0 bg-transparent p-0 shadow-none">
          {preview(id)}
        </TooltipContent>
      </Tooltip>
      {!locked?.(thread) && <div role="group" aria-label={title} className="hidden shrink-0 items-center pr-2 group-hover/managed:flex group-focus-within/managed:flex [&_svg]:size-4! [&_svg]:stroke-[1.75]">
        {actions(thread)}
      </div>}
    </div>;
  }
  const controls = <>
    {iconButton("Search threads", <Search />, () => setQuery(query === undefined ? "" : undefined))}
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button size="icon-xs" variant="ghost" aria-label={tr("Filter by project")}
        className={project ? "bg-muted" : "text-muted-foreground"}><ListFilter /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => setProject("")}>{tr("All projects")}{!project && <Check className="ml-auto" />}</DropdownMenuItem>
        {projects.map(p => <DropdownMenuItem key={p.path} onSelect={() => setProject(p.path)}>
          {p.name}{project === p.path && <Check className="ml-auto" />}</DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
    {iconButton(compact ? "Show details" : "Compact rows", <SlidersHorizontal />, () => setCompact(!compact))}
    {iconButton(startLabel ?? "Start thread", <Plus />, start)}
  </>;
  return <div className="managed-list flex min-h-0 flex-1 flex-col px-2">
    {grouping?.tools(controls)}
    <div className={grouping ? "flex shrink-0 flex-wrap items-center py-2" : "flex min-h-11 flex-wrap items-center gap-1 py-1"}>
      <div className="mr-auto flex flex-wrap gap-1">
        {[{ name: "All", count: total }, ...groups.map(g => ({ name: g.name, count: g.items.length + g.pending.length }))].map(({ name, count }) =>
          <Button key={name} size="sm" variant="ghost" aria-pressed={selected === name} onClick={() => choose(name)}
            className="h-7 gap-1 rounded-lg px-2 text-xs text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground">
            {tr(name)}<span className="opacity-60">{count}</span>
          </Button>)}
      </div>
      {!grouping && controls}
    </div>
    {query !== undefined && <Input autoFocus className="mb-2 h-8 rounded-full" value={query} placeholder={tr("Search threads…")}
      onKeyDown={e => { if (e.key === "Escape") setQuery(undefined); }} onChange={e => setQuery(e.target.value)} />}
    {pastPriority && priority && selected === "All" &&
      <Button size="xs" variant="secondary" className="mb-1 shrink-0 self-center" onClick={jump} aria-label={grouping?.priority?.jumpLabel}>
        <ArrowUp/>{priority.items.length + priority.pending.length} {tr(priority.name).toLowerCase()}
      </Button>}
    <div ref={scroll} className="min-h-0 overflow-auto" onScroll={priority ? e => {
      const list = e.currentTarget;
      setPastPriority(list.scrollTop > (priorityHeader.current?.clientHeight ?? 0));
    } : undefined}>
      {groups.filter(g => selected === "All" || g.name === selected).map(({ name, items, pending }) =>
        <section key={name} className="mb-2 flex flex-col gap-0.5">
          <button ref={priority?.name === name ? priorityHeader : undefined} aria-expanded={!folded.includes(name)} onClick={() => setFolded(folded.includes(name)
            ? folded.filter(f => f !== name) : [...folded, name])}
            className="flex h-8 w-full items-center gap-2 rounded-full bg-foreground/4 px-2 text-left text-ui">
            <ChevronRight className={folded.includes(name) ? "size-3" : "size-3 rotate-90"} />
            {tr(name)}<span className="text-muted-foreground">{items.length + pending.length}</span>
          </button>
          {!folded.includes(name) && <>{pending}{items.map(row)}</>}
        </section>)}
      {!total && <div className="mt-10 text-center text-ui text-muted-foreground">
        {threads.length || term || project ? tr("No matching threads") : <Button variant="outline" size="sm" onClick={start}><Plus />{startLabel ?? tr("Start a thread")}</Button>}
      </div>}
    </div>
  </div>;
}
