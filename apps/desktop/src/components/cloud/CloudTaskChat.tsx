import { translate, useTranslate } from "@/lib/i18n";
import { Fragment, useState } from "react";
import { Atom, Cloud, Pin, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { organization } from "@/lib/taskOptions";
import {
  canPublish, hasHostedDelivery, hasTaskAccess, isCloudConversation, loadOverview,
  openCloudTask, request, useCloudAccount, type Workspace, type Machine, type Overview,
} from "@/lib/workspaceCloud";
import { ThreadActivity } from "@/components/workspace/ThreadActivity";
import { ThreadContent } from "@/components/sidebar/ThreadContent";
import { isOwnStart, isOwnThread } from "@/lib/cloudThreads";
import { matchesThread, type ThreadView } from "@/hooks/useThreadView";
import { AGENT_NAMES } from "@/lib/model";
import type { Harness } from "@/types/events";
import { MachineControls, machineActivity } from "./MachineControls";
import { CloudCrew } from "./CloudCrew";
import { CloudArtifacts } from "./CloudArtifacts";
import { CloudActivity } from "./CloudActivity";
import { TaskDelivery } from "./TaskDelivery";
import { HostedTaskControls } from "./HostedTaskControls";
import { Access, Conversation } from "./Workspace";

/// Cloud conversations that are not threads of the reader's own: a teammate's,
/// and Atoms. Their ids stay out of the session list, whose actions they cannot take.
export function cloudThreads(w: Workspace, overview: Overview | undefined, labels: ThreadView["grouping"]["labels"]) {
  if (!overview?.workspaces.includes(w) || !hasTaskAccess(w, overview)) return [];
  const projects = new Map(w.projects.map(p => [p.id, p]));
  return w.machines.filter(m => isCloudConversation(m, overview, w) && !isOwnThread(m, overview, w) && !isOwnStart(m, overview, w)).map(m => {
    const project = m.project ? projects.get(m.project) : undefined;
    const projectName = project?.name || project?.repo?.split("/").pop() || w.name;
    const local = labels[m.id];
    const pinned = !!local?.pinned;
    const folders = [...local?.folders ?? [], ...m.labels?.folders ?? []];
    const pull = m.pull && (m.creator === overview.user.id || !hasHostedDelivery(overview)) ? { number: m.pull.number, status: m.pull.status } : undefined;
    const harness = Object.hasOwn(AGENT_NAMES, m.harness) ? m.harness as Harness : undefined;
    const lease = m.state === "running" ? m.lease : undefined;
    const activity = lease?.waiting ? "waiting" : lease?.working ? "working" : undefined;
    const state = m.state !== "running" ? m.state : lease?.job ? "Job" : null;
    const keywords = ["Carbon Cloud", w.name, projectName, project?.repo, m.kind, harness && AGENT_NAMES[harness],
      pinned && "pinned", m.unread && "unread", activity, state, pull && `PR #${pull.number} ${pull.status}`,
      ...folders, ...local?.tags ?? [], ...m.labels?.tags ?? []].filter(Boolean).join(" ");
    return { id: m.id, kind: m.kind, name: m.name, project: m.project, projectName, harness, pinned,
      folder: folders[0], unread: m.unread, activity, state, pull, keywords };
  }).sort((a, b) => Number(b.pinned) - Number(a.pinned));
}

type Thread = ReturnType<typeof cloudThreads>[number];

function cloudGroups(tasks: Thread[], grouping?: ThreadView["grouping"]) {
  const groups = new Map<string, { heading?: string; tasks: Thread[] }>();
  const project = grouping?.groupBy === "Projects";
  const folder = grouping?.groupBy === "Folders";
  for (const task of tasks) {
    const key = project ? task.project ?? "" : folder ? task.folder ?? "" : "";
    const heading = project ? task.projectName : folder ? task.folder || translate("No folder") : undefined;
    const group: { heading?: string; tasks: Thread[] } = groups.get(key) ?? { heading, tasks: [] };
    group.tasks.push(task);
    groups.set(key, group);
  }
  return groups;
}

export function CloudTaskRows({ w, search, selected, threads }: {
  w: Workspace; search: string; selected: string; threads?: ThreadView;
}) {
  const tr = useTranslate();
  const { overview } = useCloudAccount("tasks");
  const labels = threads?.grouping.labels ?? organization();
  const filter = threads?.filter ?? "All";
  const detailed = threads?.density === "Detailed";
  const terms = search.trim().toLowerCase().split(/\s+/);
  const tasks = cloudThreads(w, overview, labels).filter(m =>
    (filter === "Unread" ? !!m.unread : matchesThread(filter, m,
      m.activity === "working" ? "in_progress" : "idle", m.activity === "waiting")) &&
    terms.every(term => (m.name + " " + m.keywords).toLowerCase().includes(term)));
  if (!tasks.length) return null;
  return <section aria-label={tr("Cloud tasks")} className="grid min-w-0 grid-cols-1 gap-px text-ui">
    {Array.from(cloudGroups(tasks, threads?.grouping), ([key, group]) => <Fragment key={key}>
      {group.heading && <h3 className="flex min-h-6 items-center truncate pr-0.5 pl-2 text-ui text-muted-foreground/70">
        <span className="truncate">{group.heading}</span>
      </h3>}
      {group.tasks.map(m => {
        const { pinned } = m;
        const waiting = m.activity === "waiting";
        const title = <>
          {m.kind === "atom" && <Atom aria-label={tr("Private Atom")} className="size-3.5 shrink-0" />}
          <span className={cn("min-w-0 flex-1 truncate", detailed && "thread-fade text-sm leading-5")}>{m.name}</span>
        </>;
        const pull = m.pull && <span className="shrink-0 text-xs text-muted-foreground">#{m.pull.number} · {m.pull.status}</span>;
        const status = m.activity ? <ThreadActivity state={waiting ? "waiting" : "working"} label={waiting ? tr("Waiting") : tr("Working")} />
          : m.state && <span className="shrink-0 text-xs text-muted-foreground">{m.state}</span>;
        return <button key={m.id} type="button"
          className={cn("relative flex w-full min-w-0 shrink-0 cursor-pointer items-center rounded-md text-left text-sidebar-foreground/80 hover:bg-sidebar-accent/50 focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:outline-none aria-pressed:bg-sidebar-accent aria-pressed:text-sidebar-accent-foreground",
            detailed ? "min-h-13 py-1.5 pr-2" : "min-h-7 pr-0.5")}
          aria-pressed={m.id === selected} onClick={() => openCloudTask.emit(m.id)}>
          <span className="flex w-2 shrink-0 items-center self-stretch">
            {(waiting || !!m.unread) && <span role="img" aria-label={waiting ? tr("Waiting for you") : tr("{{0}} unread updates", m.unread)}
              className={cn("h-1.5 w-0.5 rounded-[1px]", waiting ? "bg-accent-command" : "bg-accent-add")} />}
          </span>
          {detailed ? <ThreadContent name={m.projectName}
            harness={m.harness} machine="Carbon Cloud"
            pinned={pinned} title={title} status={status} pull={pull} />
            : <span className="flex min-w-0 flex-1 items-center gap-1.5">
              {pinned && <Pin className="size-3 shrink-0 text-muted-foreground" aria-label={tr("Pinned")} />}
              {title}{pull}{status}
            </span>}
        </button>;
      })}
    </Fragment>)}
  </section>;
}

export function CloudTaskChat({ w, m, overview, close }: { w: Workspace; m: Machine; overview: Overview; close: () => void }) {
  const tr = useTranslate();
  const user = overview.user.id;
  const project = w.projects.find(p => p.id === m.project);
  const delivery = canPublish(overview) && m.kind === "task" && m.creator === user && m.audience === "private" && project?.repo
    ? <TaskDelivery workspace={w.id} id={m.id} repo={project.repo} running={m.state === "running"} /> : null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sharing, setSharing] = useState(false);
  const hosted = hasHostedDelivery(overview);
  if (hosted && !isCloudConversation(m, overview, w)) return null;
  if (overview.privateTasks) return <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col px-5 py-4 text-ui">
    <Conversation key={`${user}:${w.id}:${m.id}:${m.creator === user ? "" : m.handoff?.grant}`} full workspace={w.id} m={m} overview={overview} close={close}
      access={hosted && m.kind === "task" ? <HostedTaskControls w={w} overview={overview} m={m} /> :
        <span className="text-xs text-muted-foreground">{overview.hosted ? m.kind === "atom" ? tr("Private Atom · Boat") : tr("Private · Boat") : tr("Private · Sandbox")}</span>} />
  </div>;
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await action(); }
    catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  const act = (action: string, data?: object) => run(async () => {
    await request(action, { workspace: w.id, id: m.id, ...data });
    setSharing(false);
    await loadOverview();
  });
  return <fieldset disabled={busy} className="mx-auto flex min-h-0 min-w-0 [&_button]:rounded-full! w-full max-w-3xl flex-1 flex-col gap-3 px-5 py-4 text-ui">
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {sharing ? <Access w={w} item={m} close={() => setSharing(false)} save={(audience, users) =>
      act("share", { audience: audience === "specific" && !users.length ? "private" : audience, users })} /> :
      m.state === "running" ? <Conversation key={m.id} full workspace={w.id} m={m} overview={overview} close={close} access={<>
        {delivery}
        {user === m.creator && <Button variant="outline" size="sm" onClick={() => setSharing(true)}><Users />{tr("Access")}</Button>}
        <Button size="sm" variant="outline" onClick={() => act("stop")}>{tr("Stop machine")}</Button>
      </>} /> : <div className="m-auto grid justify-items-center gap-3"><Cloud /><h2>{m.name}</h2>
        <p className="text-muted-foreground">{m.needsKey ? tr("Waiting for the owner’s model connection.") : (tr("Machine") + " ") + m.state}</p>
        {overview.lifecycle && machineActivity(m) && <p className="text-muted-foreground">{machineActivity(m)}</p>}
        {delivery}
        {m.state === "stopped" && <>
          <CloudActivity w={w} overview={overview} m={m} />
          <CloudArtifacts w={w} overview={overview} m={m} />
          <CloudCrew workspace={w.id} m={m} overview={overview} />
          <MachineControls workspace={w.id} m={m} overview={overview} />
        </>}
        {m.state === "stopped" && !m.needsKey && <Button onClick={() => act("resume")}>{tr("Resume machine")}</Button>}
        <Button variant="ghost" onClick={close}>{tr("Back to tasks")}</Button></div>}
  </fieldset>;
}
