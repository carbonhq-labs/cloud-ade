import { ThreadIcon } from "@/components/icons/ThreadIcon";
import { translate as tr, useLanguage } from "@/lib/i18n";
import { draftTitle } from "@/hooks/useDrafts";
import { useContext, useEffect, useEffectEvent, useMemo, useState, type ComponentProps, type ContextType } from "react";
import { ArrowUpRight, Cloud, FolderMinus, Laptop, Server, Send, Square, UserRoundX } from "lucide-react";
import { Navigation, QueueRow, ToolPanel, ThreadHeader, AtomStatus } from "./AtomThreads";
import { DropdownMenuItem } from "../ui/dropdown-menu";
import { groups, matchesMachine } from "./atomWork";
import { PreviewNavigation, WorkspacePreview, type PreviewHomeRowProps, type PreviewSearchProps } from "@/components/WorkspacePreview";
import { ThreadPull } from "@/components/sidebar/ThreadContent";
import { WorkspaceHomeRow } from "./WorkspaceHomeRow";
import AtomAvatar from "@/components/atoms/AtomAvatar";
import type { Atom } from "@/components/atoms/types";
import AgentIcon from "@/components/AgentIcon";
import CrewAvatar from "@/components/CrewAvatar";
import { ThreadList, iconButton } from "./ThreadList";
import { ThreadActivity } from "./ThreadActivity";
import { ThreadHero, WorkspaceIdentity } from "./ThreadHero";
import { ThreadSearch } from "./ThreadSearch";
import { ToastStack } from "./ToastStack";
import { folderNameOf, projectFor } from "@/lib/projectFolders";
import { sessionBranch } from "@/lib/pr";
import { serverName } from "@/lib/servers";
import { LOCAL, serverOfPath } from "@/lib/transport";
import { similar, useSessionDerived } from "@/lib/sessionStore";
import { SessionCard } from "./SessionCard";
import type { SessionIndexItem as Thread } from "@/types/events";
import "./threads.css";
import { WorkspaceData } from "./data";
export { WorkspaceData } from "./data";
import { questions } from "@/hooks/useQuestionComposer";

type UI = NonNullable<ContextType<typeof WorkspacePreview>>;
function useData() { return useContext(WorkspaceData)!; }

function children(items: Thread[], id: string) {
  return items.filter(t => t.parentSessionId === id && !t.archived);
}

function Machine({ sessionId, display }: ComponentProps<UI["Machine"]>) {
  const { items } = useData();
  const item = items.find(t => t.sessionId === sessionId);
  if (!item) return null;
  const server = serverOfPath(item.cwd);
  const Icon = server === LOCAL ? Laptop : server.startsWith("cloud-") ? Cloud : Server;
  if (display === "summary") return <>
    <Icon className="size-4 shrink-0 text-muted-foreground" />
    <span className="min-w-0 flex-1 truncate">{serverName(server)}</span>
  </>;
  return <Icon aria-label={serverName(server)} className="size-3 shrink-0 text-muted-foreground/55" strokeWidth={1.75} />;
}

function Badge({ sessionId, size }: ComponentProps<UI["Badge"]>) {
  const { atoms, items, status } = useData();
  const parent = items.find(t => t.sessionId === sessionId)?.parentSessionId;
  const atom = atoms.find(a => a.sessionId === sessionId) ?? atoms.find(a => a.sessionId === parent);
  return atom ? <AtomAvatar look={atom.look} size={size ?? 16} presence={status[atom.sessionId] === "in_progress" ? "working" : "idle"} railIcon /> : <CrewAvatar sessionId={sessionId} size={size} lazy />;
}

function Model({ item }: { item: Thread }) {
  const { modelLabel } = useData();
  return <span className="inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap">
    <AgentIcon harness={item.harness} server={serverOfPath(item.cwd)} className="size-3 shrink-0" />
    <span className="truncate">{modelLabel(item)}</span>
  </span>;
}

function SessionPreview({ sessionId, jumpSlot }: ComponentProps<UI["SessionPreview"]>) {
  const data = useData();
  const { items, atoms, prFor, status, prefetch } = data;
  const item = items.find(t => t.sessionId === sessionId);
  const warm = useEffectEvent(() => prefetch(sessionId));
  const listed = !!item;
  useEffect(() => { if (listed) warm(); }, [sessionId, listed]);
  const atom = atoms.find(a => a.sessionId === sessionId);
  const agents = useSessionDerived(sessionId, events => {
    let number = 0;
    return events.flatMap(({payload, ts, id}) => {
      if (payload.type !== "subagent_started") return [];
      number = Number(/^Subagent (\d+)$/.exec(payload.label)?.[1]) || number + 1;
      return [{ id, number, title: payload.description || payload.prompt || payload.label, ts }];
    }).reverse();
  }, similar);
  if (!item && !atom) return null;
  const crew = children(items, sessionId).sort((a,b) => b.modified.localeCompare(a.modified));
  const seen = new Set<string>();
  const pulls = (item ? [item, ...crew] : crew).flatMap(t => {
    const mark = prFor(t.projectPath, sessionBranch(t));
    if (!mark) return [];
    return [mark, ...mark.others ?? []].flatMap(pr => {
      const key = t.projectPath + "#" + pr.number;
      if (seen.has(key)) return [];
      seen.add(key);
      return [{ ...pr, key, title: pr.title || t.title }];
    });
  });
  const server = item ? serverOfPath(item.cwd) : LOCAL;
  return <SessionCard thread={item} atom={atom} project={item ? projectFor(data, item.projectPath) : undefined}
    code={item?.branch} jumpSlot={jumpSlot} model={item && <Model item={item} />}
    machine={{ icon: <Machine sessionId={sessionId} display="icon" />, name: server === LOCAL ? "Local" : server.startsWith("cloud-") ? "Cloud" : serverName(server) }}
    agents={agents} pulls={pulls} busy={t => (status[t.sessionId] ?? t.status) === "in_progress"}>
    {crew}
  </SessionCard>;
}

function SearchMenu(props: PreviewSearchProps) {
  const data = useData();
  return <ThreadSearch {...props} managed={id => children(data.items,id)} code={t => t.branch}
    indexedProject={data.projectPath}
    files={item => item.sessionId === data.selected ? data.files : []}
    pulls={item => {
      const mark = data.prFor(item.projectPath, sessionBranch(item));
      return mark ? [mark, ...mark.others ?? []].map(pr => ({ number: pr.number, title: pr.title || item.title })) : [];
    }} />;
}

function ThreadPanel({ sessionId, status: rowStatus, grouping, onOpen, onArchive, onDetach, transcript, composer, onStart, onStop }: ComponentProps<UI["ThreadPanel"]>) {
  const data = useData();
  const { items, status, error, prFor, machineProjects } = data;
  const nameOf = (t: Thread) => projectFor(data, t.projectPath)?.name || folderNameOf(t.projectPath);
  const dock = useContext(WorkspacePreview)!.threadDock;
  const [focus, setFocus] = useState<string>();
  const open = useContext(PreviewNavigation);
  const active = dock.active(sessionId);
  const atom = data.atoms.find(a => a.sessionId === sessionId);
  const pool = atom && data.pool?.owner === sessionId ? data.pool : undefined;
  const list = children(items, sessionId).sort((a, b) => b.modified.localeCompare(a.modified));
  const current = list.find(t => t.sessionId === active);
  const busy = (t: Thread) => (status[t.sessionId] ?? t.status) === "in_progress";
  if (pool && !current && pool.tab !== "Threads") return <ToolPanel atom={atom!} pool={pool} threads={list}/>;
  if (pool) grouping = {
    pending: (group, term, project) => pool.pending.filter(job => {
      const target = job.route?.machine ?? job.machine;
      return group === (job.approval || job.failed ? "Blocked" : "Queued") &&
        (!project || job.project === project) &&
        matchesMachine(pool.machine, target === "home" ? pool.server : target) &&
        (!pool.harness || job.route?.harness === pool.harness) &&
        [job.title, job.reason, job.route?.plan, job.project].join(" ").toLowerCase().includes(term);
    }).map(job => <QueueRow key={job.id} job={job} pool={pool}/>),
    order: groups, tools: controls => <Navigation pool={pool} controls={controls}/>,
    name: t => data.work?.get(t.sessionId)?.group ?? "Finished",
    selected: pool.group, select: name => pool.show(name, pool.machine, pool.harness),
    search: t => [serverName(serverOfPath(t.cwd)), t.harness, data.modelLabel(t), pool.routes[t.sessionId]?.plan].join(" "),
    priority: { name: "Blocked", jumpLabel: tr("Jump to blocked threads") },
  };
  const threads = pool?.machine ? list.filter(t => matchesMachine(pool.machine, serverOfPath(t.cwd)) && (!pool.harness || t.harness === pool.harness)) : list;
  const mark = (t: Thread) => prFor(t.projectPath, sessionBranch(t));
  const detail = current && <>
    {pool && <ThreadHeader item={current} changes={() => open(current.sessionId, "changes")} menu={<>
      <DropdownMenuItem onSelect={() => onOpen(current.sessionId)}>{tr("Open as its own thread")}</DropdownMenuItem>
      {busy(current) && <DropdownMenuItem onSelect={() => onStop(current.sessionId)}>{tr("Stop thread")}</DropdownMenuItem>}
      <DropdownMenuItem onSelect={() => void onDetach(current.sessionId).catch(e => error(String(e)))}>{tr("Remove from Atom")}</DropdownMenuItem>
      <DropdownMenuItem disabled={busy(current)} onSelect={() => void onArchive(current.sessionId).catch(e => error(String(e)))}>{tr("Archive thread")}</DropdownMenuItem>
    </>}/>}
    <div className="relative min-h-0 flex-1">{transcript(current.sessionId)}</div>
    {composer(current, busy(current), element => {
      if (element && focus === current.sessionId) {
        element.focus();
        setFocus(undefined);
      }
    })}
  </>;
  return <ThreadList detail={detail} grouping={grouping} threads={threads} projects={machineProjects} busy={pool ? t => data.work?.get(t.sessionId)?.group === "Running" : busy} start={onStart} startLabel="Draft a thread request"
    searchText={t => {
      const pr = mark(t);
      const pulls = pr ? [pr, ...pr.others ?? []] : [];
      return [t.branch, nameOf(t), ...t.issues.map(i => i.identifier),
        ...pulls.map(p => `#${p.number} ${p.title ?? ""}`)].join(" ");
    }}
    select={t => dock.inspect(t.sessionId)} preview={id => <SessionPreview sessionId={id} />}
    meta={t => {
      const pr = mark(t);
      const projectName = nameOf(t);
      const state = data.work?.get(t.sessionId);
      return <>
        {rowStatus?.(t)}
        {state && <>
          {state.attention && <span className="inline-flex shrink-0 items-center gap-1 text-accent-command"><ThreadActivity state="waiting"/>{tr(state.attention)}</span>}
          {state.unread && <span className="text-accent-add">{tr("Unread")}</span>}
          <span className="inline-flex shrink-0 items-center gap-1"><Machine sessionId={t.sessionId}/>{serverName(serverOfPath(t.cwd))}</span>
          {!!state.queued && <span>{state.queued} {tr("queued")}</span>}
        </>}
        {projectName && <span className="shrink-0">{projectName}</span>}
        {pr && <ThreadPull pr={pr} />}
        <Model item={t} />
        {t.issues[0]?.identifier}
      </>;
    }}
    actions={t => {
      const id = t.sessionId;
      const run = (action: (id: string) => Promise<void>) => void action(id).catch(e => error(String(e)));
      return <>
        {iconButton("Open as its own thread", <ArrowUpRight />, () => onOpen(id))}
        {iconButton("Message thread", <Send className="-translate-x-px translate-y-px" />, () => {
          setFocus(id);
          dock.inspect(id);
        })}
        {busy(t) && iconButton("Stop " + t.title, <Square />, () => onStop(id))}
        {iconButton("Remove from Atom", <UserRoundX />, () => run(onDetach))}
        {iconButton("Archive thread", <FolderMinus />, () => run(onArchive), busy(t))}
      </>;
    }} />;
}

function Notices({ cards }: ComponentProps<UI["Notices"]>) {
  const { items, drafts, prFor } = useData();
  return <ToastStack design="Stack" cards={cards.map(card => {
    const { kind, sessionId } = card.notice;
    const draft = drafts.find(d => d.id === sessionId);
    if (draft) return { ...card, context: draftTitle(draft) };
    const thread = items.find(t => t.sessionId === sessionId);
    if (!thread) return card;
    const pr = kind === "pr" && prFor(thread.projectPath, sessionBranch(thread));
    const project = folderNameOf(thread.projectPath);
    const ambiguous = items.some(t => !t.archived && t.title === thread.title && t.projectPath !== thread.projectPath);
    const source = pr ? `${project ?? ""}#${pr.number}` : ambiguous && project;
    return { ...card, context: source && !thread.title.includes(source) ? thread.title + " · " + source : thread.title };
  })} />;
}

const subscribe = () => () => {};
export function useDesktopWorkspace(atoms: Atom[] | undefined, items: Thread[]) {
  useLanguage();
  const [tabs,setTabs] = useState<Record<string, { ids: string[]; selected?: string; listClosed?: boolean }>>({});
  return useMemo((): UI => {
    const isAtom = (id: string) => !!atoms?.some(a => a.sessionId === id);
    const assigned = new Set(atoms?.flatMap(a => a.assigned ?? []));
    const isManaged = (t: Thread) => !t.archived && (!!t.parentSessionId ? isAtom(t.parentSessionId) : assigned.has(t.sessionId));
    const select = (owner: string, selected?: string) => setTabs(prev => {
      const ids = prev[owner]?.ids ?? [];
      return { ...prev, [owner]: { ids: selected && !ids.includes(selected) ? [...ids,selected] : ids, selected, listClosed: !!selected && prev[owner]?.listClosed } };
    });
    const active = (owner: string) => items.find(t => t.parentSessionId === owner && !t.archived && t.sessionId === tabs[owner]?.selected)?.sessionId;
    return {
      demo: false, question: questions, Hero: ThreadHero, Search: SearchMenu, Activity: ThreadActivity, SessionPreview, Machine, Badge, HomeRow,
      Settings: WorkspaceIdentity, Notices, ThreadPanel, AtomStatus, isAtom, isManaged, atomSession: id => atoms?.find(a => a.id === id)?.sessionId,
      pullTab: () => undefined,
      threadDock: {
        subscribe, version: () => tabs, active, list: select,
        inspect(id) {
          const t = items.find(t => t.sessionId === id);
          if (!t || !isManaged(t)) return;
          select(t.parentSessionId!,id);
          return t.parentSessionId!;
        },
        tabs(owner) {
          const state = tabs[owner];
          const current = active(owner);
          const list = children(items, owner);
          const open = (state?.ids ?? []).flatMap(id => list.filter(t => t.sessionId === id));
          const childTabs = open.map(({ sessionId: id, title }) => ({
            key: "thread:" + id, label: title, icon: <Machine sessionId={id} display="icon" />, active: current === id,
            pick: () => select(owner, id),
            close: () => setTabs(prev => {
              const ids = open.filter(t => t.sessionId !== id).map(t => t.sessionId);
              const selected = current === id ? (state.listClosed ? ids.at(-1) : undefined) : current;
              return { ...prev, [owner]: { ids, selected, listClosed: !!selected && state.listClosed } };
            }),
          }));
          if (state?.listClosed && current) return childTabs;
          return [{ key: "threads", label: tr("Threads"), icon: <ThreadIcon className="size-3.5 shrink-0"/>, active: !current,
            pick: () => select(owner), close: () => {
              if (!open.length) return;
              setTabs(prev => ({ ...prev, [owner]: { ...state, selected: current ?? open[0].sessionId, listClosed: true } }));
            } }, ...childTabs];
        },
      },
    };
  }, [atoms,items,tabs]);
}

function HomeRow(props: PreviewHomeRowProps) {
  const { session } = props;
  return <WorkspaceHomeRow {...props} project={projectFor(useData(), session.projectPath)}
    machine={serverName(serverOfPath(session.cwd))} machineIcon={<Machine sessionId={session.sessionId} display="icon" />} />;
}
