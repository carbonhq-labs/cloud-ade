import { useContext, useState, type ReactNode } from "react";
import { ChevronRight, Clock3, Cloud, FileDiff, Laptop, ListChecks, Server, Square, Unplug, X } from "lucide-react";
import { useTranslate } from "@/lib/i18n";
import { serverConnected, serverName, useServers } from "@/lib/servers";
import { LOCAL, serverOfPath } from "@/lib/transport";
import { subscriptionRemaining, resetLabel } from "@/lib/subscriptionUsage";
import { useSubscriptionUsage } from "@/hooks/useSubscriptionUsage";
import { useEnabledNativeAgents } from "@/hooks/useEnabledAgents";
import { atomServer } from "../atoms/atomServers";
import type { Atom, AtomRules } from "../atoms/types";
import type { SessionIndexItem as Thread } from "@/types/events";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SelectField } from "../ui/select-field";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuLabel, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { AGENT_NAMES } from "../settings/agentConfig";
import AgentIcon from "../AgentIcon";
import { DotsOutline18 } from "../icons/nucleo/DotsOutline18";
import { PreviewNavigation, useWorkspacePreview } from "../WorkspacePreview";
import ConversationLibrary from "../atoms/ConversationLibrary";
import { WorkspaceData } from "./data";
import { CLOUD_GROUP, groups, machineGroup, workSummary } from "./atomWork";
import { ThreadActivity } from "./ThreadActivity";
import type { Pending, useAtomPool } from "./useAtomPool";

type Pool = ReturnType<typeof useAtomPool>;
const tabs = ["Threads", "Library", "Machines", "Rules"];
const filters = ["All", "Media", "Files"] as const;
const initial: AtomRules = { machine: null, harness: null, limit: null, waitForReset: false, standing: "", instructions: "" };
const pill = "h-7 rounded-lg px-2 text-xs text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground";

export function QueueRow({ job, pool }: { job: Pending; pool: Pool }) {
  const tr = useTranslate();
  const destination = job.route?.machine;
  const host = destination === "home" ? serverName(pool.server ?? LOCAL) : pool.machines.find(m => m.id === destination)?.name;
  const [saving, setSaving] = useState(false);
  const decide = (action: Parameters<Pool["decide"]>[1], machine?: string) => {
    setSaving(true);
    void pool.decide(job, action, machine).finally(() => setSaving(false));
  };
  return <div className="flex items-start gap-2 rounded-lg px-2 py-2 text-ui hover:bg-foreground/5">
    <Clock3 className="mt-0.5 size-4 shrink-0 text-muted-foreground"/>
    <div className="min-w-0 flex-1">
      <div className="truncate">{job.title}</div>
      <div className="text-xs break-words text-muted-foreground">{job.reason}</div>
      {job.route && <div className="text-xs text-muted-foreground">{host} · {AGENT_NAMES[job.route.harness] ?? job.route.harness} · {job.route.plan}</div>}
      {job.approval && <div className="mt-2 flex flex-wrap gap-1">
        <Button size="sm" disabled={saving} onClick={() => decide("approve")}>{tr("Allow once")}</Button>
        <Button size="sm" disabled={saving} variant="outline" onClick={() => decide("wait")}>{tr("Wait for subscription")}</Button>
      </div>}
    </div>
    {!job.submitted && !job.failed && (!!pool.machines.length || !!job.machine) && <DropdownMenu>
      <DropdownMenuTrigger asChild><Button disabled={saving} size="icon-xs" variant="ghost" aria-label={tr("Change machine")}><DotsOutline18/></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>{tr("Machine")}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={job.machine ?? "auto"} onValueChange={id => decide("reroute", id === "auto" ? undefined : id)}>
          <DropdownMenuRadioItem value="auto">{tr("Automatic · Cloud first")}</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="home">{serverName(pool.server ?? LOCAL)}</DropdownMenuRadioItem>
          {pool.machines.map(m => <DropdownMenuRadioItem key={m.id} value={m.id}>{m.name}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>}
    {!job.submitted && <Button size="icon-xs" variant="ghost" disabled={saving} aria-label={tr("Cancel request")} onClick={() => decide("cancel")}><X/></Button>}
  </div>;
}

export function AtomStatus({ sessionId }: { sessionId: string }) {
  const tr = useTranslate();
  const { work, items, pool } = useContext(WorkspaceData)!;
  const ui = useWorkspacePreview();
  const open = useContext(PreviewNavigation);
  if (!work || !pool || pool.owner !== sessionId) return null;
  const { counts } = workSummary(sessionId, items, work);
  const approvals = pool.pending.filter(j => j.approval || j.failed);
  counts.Queued += pool.pending.length - approvals.length;
  counts.Blocked += approvals.length;
  const icons = {
    Blocked: <ThreadActivity state="waiting"/>, Queued: <Clock3 size={12}/>, Running: <ThreadActivity state="background"/>,
    Finished: <ListChecks size={14}/>, Stopped: <Square size={12}/>, Offline: <Unplug size={12}/>,
  };
  return <div className="atom-thread-progress">
    {approvals[0] && <div className="mx-auto mb-2 w-[calc(100%-32px)] max-w-3xl rounded-xl border border-hairline bg-card">
      <QueueRow pool={pool} job={approvals[0]}/>
    </div>}
    {groups.some(g => counts[g]) && <div className="atom-status flex-wrap">
      {groups.filter(g => counts[g]).map(g => <button key={g} onClick={() => {
        pool.show(g);
        ui?.threadDock.list(sessionId);
        open(sessionId, "threads");
      }}>{icons[g]}{counts[g]} {tr(g).toLocaleLowerCase()}</button>)}
    </div>}
  </div>;
}

export function Navigation({ pool, controls }: { pool: Pool; controls?: ReactNode }) {
  const tr = useTranslate();
  return <>
    <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-1 border-b border-hairline py-1">
      <div role="group" aria-label={tr("Thread tools")} className="flex flex-wrap gap-1">
        {tabs.map(name => <Button key={name} variant="ghost" size="sm" className={pill} aria-pressed={pool.tab === name}
          onClick={() => pool.show("All", "", "", name)}>{tr(name)}</Button>)}
      </div>
      {controls && <div className="ml-auto flex items-center gap-0.5">{controls}</div>}
    </div>
    {pool.error && <p role="alert" className="p-2 text-xs text-destructive">{pool.error}</p>}
    {pool.machine && <Button variant="secondary" size="xs" className="mt-2 self-start" onClick={() => pool.show()}>
      {pool.machine === CLOUD_GROUP ? tr("Cloud") : serverName(pool.machine)} {pool.harness}<X/></Button>}
  </>;
}

function Rules({ atom, pool }: { atom: Atom; pool: Pool }) {
  const tr = useTranslate();
  const { act } = useContext(WorkspaceData)!;
  const saved = pool.draft?.saved ?? atom.rules ?? initial;
  const draft = pool.draft?.value ?? saved;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const agents = useEnabledNativeAgents();
  const update = (patch: Partial<AtomRules>) => pool.editRules(saved, { ...draft, ...patch });
  async function save() {
    if (!act) return;
    setBusy(true);
    setError("");
    try {
      await act("atom_save_rules", { id: atom.id, rules: draft, expected: saved }, atomServer(atom));
      pool.editRules(saved);
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  const field = (label: string, value: string, choices: { value: string; label: string }[], change: (value: string) => void) =>
    <div className="flex flex-wrap items-center justify-between gap-2 py-2">
      <span>{tr(label)}</span>
      <SelectField size="sm" label={tr(label)} value={value} onChange={change} options={choices}/>
    </div>;
  return <fieldset disabled={busy} className="atom-thread-tools min-w-0">
    <h3>{tr("New threads")}</h3>
    {field("Machine", draft.machine ?? "auto", [
      { value: "auto", label: tr("Automatic · Cloud first") }, { value: "home", label: serverName(atomServer(atom)) },
      ...pool.machines.map(m => ({ value: m.id, label: m.name })),
    ], machine => update({ machine: machine === "auto" ? null : machine }))}
    {field("Subscription", draft.harness ?? "auto", [
      { value: "auto", label: tr("Automatic") }, ...agents.map(value => ({ value, label: AGENT_NAMES[value] ?? value })),
    ], value => update({ harness: value === "auto" ? null : agents.find(a => a === value) ?? null }))}
    {field("Concurrent threads", String(draft.limit ?? 8), [1,2,4,6,8,12,16,24,32,64].map(n => ({ value: String(n), label: String(n) })),
      value => update({ limit: Number(value) }))}
    {field("When subscriptions run out", draft.waitForReset ? "wait" : "ask", [
      { value: "ask", label: tr("Ask before paid API use") }, { value: "wait", label: tr("Wait for reset") },
    ], value => update({ waitForReset: value === "wait" }))}
    <h3><label htmlFor="atom-standing">{tr("Instructions for {{0}}", atom.name)}</label></h3>
    <textarea id="atom-standing" rows={3} value={draft.standing} onChange={e => update({ standing: e.target.value })}/>
    <h3><label htmlFor="atom-instructions">{tr("Thread instructions")}</label></h3>
    <textarea id="atom-instructions" rows={5} value={draft.instructions} onChange={e => update({ instructions: e.target.value })}/>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <div className="mt-2 flex justify-end gap-1">
      {pool.draft && <Button variant="ghost" size="sm" onClick={() => { pool.editRules(saved); setError(""); }}>{tr("Discard changes")}</Button>}
      <Button size="sm" onClick={() => void save()}
      disabled={busy || !!atom.moving || JSON.stringify(saved) === JSON.stringify(draft)}>{tr("Save rules")}</Button></div>
  </fieldset>;
}

function Usage({ server, pool }: { server: string; pool: Pool }) {
  const tr = useTranslate();
  const { rows, loading, now, error } = useSubscriptionUsage(server);
  if (!rows.length) return <p className="px-2 py-1 text-xs text-muted-foreground">{serverName(server)} · {loading ? tr("Loading…") : tr("Usage unavailable")}</p>;
  return <>{rows.map(row => {
    const left = error ? null : subscriptionRemaining(row, now);
    const reset = row.windows.find(w => w.remainingPercent === left)?.resetsAt;
    return <button className="atom-machine-row" key={row.harness} onClick={() => pool.show("All", server, row.harness)}>
      <AgentIcon harness={row.harness} className="size-4"/>
      <span className="min-w-0 flex-1 truncate">{row.label} {row.plan && "· " + row.plan}
        <small>{serverName(server)}{reset && " · " + resetLabel(reset, now)}</small></span>
      {left === null ? <small>{tr("Usage unavailable")}</small> : <span className="w-24 text-right text-xs">
        {Math.round(left)}% {tr("left")}<progress className="mt-1 block h-1 w-full" max={100} value={left}/>
      </span>}<ChevronRight size={13}/>
    </button>;
  })}</>;
}

function Machines({ pool, threads, atom }: { pool: Pool; threads: Thread[]; atom: Atom }) {
  const tr = useTranslate();
  const servers = useServers();
  const { work } = useContext(WorkspaceData)!;
  const ids = [...new Set([atomServer(atom), LOCAL, ...servers.filter(s => s.on).map(s => s.id), ...threads.map(t => serverOfPath(t.cwd))])];
  const connected = ids.filter(serverConnected);
  const online = new Set(connected.map(machineGroup));
  const machines = new Set(ids.map(machineGroup));
  return <div className="atom-thread-tools">
    <h3>{tr("Machines")}</h3>
    {[...machines].map(id => {
      const Icon = id === LOCAL ? Laptop : id === CLOUD_GROUP ? Cloud : Server;
      const rows = threads.filter(t => machineGroup(serverOfPath(t.cwd)) === id);
      return <button key={id} className="atom-machine-row" onClick={() => pool.show("All", id)}>
        <Icon size={15}/><span className="grow">{id === CLOUD_GROUP ? tr("Cloud") : serverName(id)}
          <small>{online.has(id) ? tr("Connected") : tr("Offline")}</small></span>
        <small>{rows.filter(t => work?.get(t.sessionId)?.group === "Running").length} {tr("running")} · {rows.length} {tr("total")}</small><ChevronRight size={13}/>
      </button>;
    })}
    <h3>{tr("Subscriptions")}</h3>
    {connected.map(id => <Usage key={id} server={id} pool={pool}/>)}
  </div>;
}

function Library({ atom }: { atom: Atom }) {
  const tr = useTranslate();
  const [query, search] = useState("");
  const [kind, choose] = useState<typeof filters[number]>("All");
  return <div className="atom-thread-tools">
    <Input type="search" className="h-8" aria-label={tr("Search library")} placeholder={tr("Search library")} value={query} onChange={e => search(e.target.value)}/>
    <div className="my-2 flex gap-1">{filters.map(name => <Button key={name} size="sm" className={pill} variant="ghost" aria-pressed={name === kind} onClick={() => choose(name)}>{tr(name)}</Button>)}</div>
    <ConversationLibrary atom={atom} filter={query.trim().toLocaleLowerCase()} alphabetical={false} kind={kind}/>
  </div>;
}

export function ToolPanel({ atom, pool, threads }: { atom: Atom; pool: Pool; threads: Thread[] }) {
  return <div className="managed-list flex min-h-0 flex-1 flex-col px-2 text-ui">
    <Navigation pool={pool}/>
    {pool.tab === "Machines" ? <Machines atom={atom} pool={pool} threads={threads}/> :
      pool.tab === "Rules" ? <Rules key={atom.id} atom={atom} pool={pool}/> : <Library key={atom.sessionId} atom={atom}/>}
  </div>;
}

export function ThreadHeader({ item, menu, changes }: { item: Thread; menu: ReactNode; changes: () => void }) {
  const tr = useTranslate();
  const { modelLabel, pool, work } = useContext(WorkspaceData)!;
  const route = pool?.routes[item.sessionId];
  const row = work?.get(item.sessionId);
  return <div className="managed-header flex items-center gap-2 border-b border-hairline px-3 py-2">
    <ThreadActivity sessionId={item.sessionId} state={row?.requests ? "waiting" : row?.group === "Running" ? "working" : "idle"}/>
    <span className="min-w-0 flex-1 truncate text-ui">{item.title}</span>
    <Button size="icon-sm" variant="ghost" aria-label={tr("Changes")} onClick={changes}><FileDiff/></Button>
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button size="icon-sm" variant="ghost" aria-label={tr("Thread menu")}><DotsOutline18/></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <div className="grid gap-1 border-b border-hairline px-2 py-2 text-ui">
          <div>{serverName(serverOfPath(item.cwd))} · {modelLabel(item)}</div>
          {route && <div className="text-xs text-muted-foreground">{route.plan}</div>}
          {item.branch && <div className="truncate text-xs text-muted-foreground">{item.branch}</div>}
        </div>
        {menu}
      </DropdownMenuContent>
    </DropdownMenu>
  </div>;
}
