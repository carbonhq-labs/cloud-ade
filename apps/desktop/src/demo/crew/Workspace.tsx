import { ThreadIcon } from "@/components/icons/ThreadIcon";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { emit } from "@tauri-apps/api/event";
import { ListChecks, Square, Check, ChevronRight, CircleMinus, Clock3, RotateCcw, X } from "lucide-react";
import App from "@/App";
import { setSessions } from "@/lib/sessionStore";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { useDesktopWorkspace } from "@/components/workspace/DesktopWorkspace";
import { PreviewNavigation, WorkspacePreview, type PreviewHeroProps } from "@/components/WorkspacePreview";
import { ThreadActivity } from "@/components/workspace/ThreadActivity";
import { ThreadHero } from "@/components/workspace/ThreadHero";
import { WorkspaceData } from "@/components/workspace/data";
import AtomAvatar from "@/components/atoms/AtomAvatar";
import { appendMessage, atoms, backend, connections, indexOf, initialJobs, initialOwner, messages, records, registerAtom, showThread } from "./fixture";
import { ThreadControls, ThreadHeader } from "./Thread";
import { atomId, atomSession, threadId, threadSnapshot } from "./sessions";
import { Device, Machines, Routing } from "./Panels";
import type { Message } from "./messages";
import { HandoffChanges, HandoffFiles } from "./Handoff";
import { Attachment, Library, OutputBody } from "./Deliverables";
import { FlowDrawing } from "./Flow";
import { IntegrationResult } from "./Integrations";
import { lookupFor } from "./connections";
import { useOutputs } from "./useOutputs";
import { describe, isPage, type Output } from "./outputs";
import { choices, DecisionCard, decisionTitle, type Decision } from "./Actions";
import { atomSummary, threadGroup, threadGroups, defaults, handoffJob, plans, prepare, progressUpdate, requestedThreads, roster, rowStatus, schedule, totals, type Job, type Settings } from "./model";
import "./crew.css";

setSessions(structuredClone([...records.values()]));
const tools = ["All", "Library", "Machines", "Rules"] as const;
type Tab = typeof tools[number];
type Filter = { ids?: number[]; limited?: boolean; host?: Job["host"]; plan?: Job["plan"] };
type UI = ReturnType<typeof useDesktopWorkspace>;
const Preview = createContext<ReturnType<typeof usePreview> | null>(null);

const decisionResults = new Map([
  [choices.switch, { title: "Switched to Codex Work", icon: Check }],
  [choices.wait, { title: "Paused until 14:30", icon: Clock3 }],
  [choices.retry, { title: "Rerun requested", icon: RotateCcw }],
  [choices.skip, { title: "Marked inconclusive", icon: CircleMinus }],
]);

function DecisionResult({ question, answer, threads, onOpen }: {
  question: string; answer: string; threads: Job[]; onOpen: () => void;
}) {
  const { title, icon: Status } = decisionResults.get(answer) ?? { title: answer, icon: Check };
  const thread = threads.length === 1 ? threads[0].name : threads.length + " threads";
  const host = threads[0]?.host;
  const context = host && threads.every(job => job.host === host) ? thread + " · " + host : thread;
  const content = <>
    <span className="crew-result-icon" data-tone={Status === Check ? "done" : "neutral"}>
      <Status size={15} strokeWidth={2.25} aria-hidden="true"/>
    </span>
    <span className="min-w-0">
      <span className="block font-medium">{title}</span>
      <span className="crew-result-context">{threads.length ? context : question}</span>
    </span>
  </>;
  return threads.length ? <button className="crew-result" onClick={onOpen}>
    {content}<ChevronRight aria-hidden="true" size={15} className="ms-auto shrink-0 text-muted-foreground rtl:rotate-180"/>
  </button> : <div className="crew-result">{content}</div>;
}


function sendMessage(id: string, message: Message) {
  const session = records.get(id);
  if (!session) return;
  const before = session.events.length;
  appendMessage(session, message);
  for (const event of session.events.slice(before)) void emit("agent_event", event);
}

function usePreview() {
  const [members, setMembers] = useState(roster);
  const [owner, select] = useState(initialOwner);
  const [pool, setPool] = useState(() => initialJobs.map(j =>
    j.state === "Finished" && j.owner !== initialOwner && j.owner !== "Reviewie" ? { ...j, unread: true } : j));
  const [group, setGroup] = useState("All");
  const [listVersion, resetList] = useState(0);
  const [moving, move] = useState<Job>();
  const [changesHost, setChangesHost] = useState<HTMLDivElement | null>(null);
  const [tab, changeTab] = useState<Tab>(connections ? "Library" : "All");
  const [filter, setFilter] = useState<Filter>({});
  const [decision, choose] = useState<Decision>("limit");
  const [minimized, minimize] = useState(false);
  const [allRules, setRules] = useState<Record<string, Settings>>(() => Object.fromEntries(roster.map(a => [a.name, defaults()])));
  const [offline, disconnect] = useState(false);
  const [reset, setReset] = useState(false);
  const navigation = useRef<React.ContextType<typeof PreviewNavigation>>(() => {});
  const started = useRef(false);
  const parent = atomId(owner);
  const collection = useOutputs(owner, initialOwner === "HandoffSDK" && !showThread && !connections);
  const { pages, preview, tabs: { active: output, open: openOutputs } } = collection;
  const ui = useDesktopWorkspace(atoms, [...records.values()].map(indexOf));
  const dock = ui.threadDock;
  const jobs = pool.filter(j => j.owner === owner);
  const settings = allRules[owner];
  const n = totals(jobs);
  const activeThread = jobs.find(j => threadId(j) === dock.active(parent));
  const open = (j: Job) => navigation.current(threadId(j));
  const openTab = (next: Tab, view: Filter = {}, selected = "All") => {
    setGroup(selected);
    resetList(v => v + 1);
    preview();
    dock.list(parent);
    changeTab(next);
    setFilter(view);
    navigation.current(parent, "threads");
  };
  const openOutput = (id: Output) => {
    preview(id);
    navigation.current(parent, "threads");
  };
  const append = (text: string, data: Omit<Message, "text"> = {}, target = owner) =>
    sendMessage(atomId(target), { text, ...data });

  const previous = useRef(pool);
  useLayoutEffect(() => {
    const changed = pool.filter(j => !previous.current.includes(j));
    previous.current = pool;
    if (!changed.length) return;
    for (const j of changed) {
      const session = threadSnapshot(j);
      const old = records.get(session.sessionId);
      if (old) {
        session.pinned = old.pinned;
        session.archived = old.archived;
        session.aside = old.aside;
        session.hidden = old.hidden;
        if (old.events.length > session.events.length) session.events = old.events;
      }
      records.set(session.sessionId, session);
      void emit(old ? "session_changed" : "session_created", indexOf(session));
      if (old && old.status !== session.status) {
        void emit("session_status", { sessionId: session.sessionId, status: session.status, modified: session.modified });
      }
    }
    const ids = new Set(changed.map(threadId));
    setSessions(old => [...old.filter(s => !ids.has(s.sessionId)), ...Array.from(ids, id => structuredClone(records.get(id)!))]);
  }, [pool]);

  const available = jobs.filter(j => j.state === "Running" && (!offline || j.host !== "Build server"));
  const resumeStandalone = (next: Job[], disconnected: boolean) => next.map((j): Job =>
    !j.owner && j.state === "Queued" && !j.hold && !(disconnected && j.host === "Build server") ? { ...j, state: "Running" } : j);
  const scheduleAll = (next: Job[], disconnected: boolean) =>
    members.reduce((result, a) => schedule(result, a.name, allRules[a.name], disconnected), resumeStandalone(next, disconnected));
  const apply = (next: Job[], rules = settings) => {
    const scheduled = schedule(next.map(j => j.owner === owner ? prepare(j, rules, reset) : j), owner, rules, offline);
    setPool(scheduled);
    return scheduled.filter(j => j.owner === owner);
  };
  const configure = (patch: Partial<Settings>) => {
    const rules = { ...settings, ...patch };
    setRules({ ...allRules, [owner]: rules });
    if (patch.limit) apply(pool, rules);
  };
  const advance = () => {
    const batch = available;
    if (!batch.length && !n.waiting.length) return;
    if (!batch.length) {
      setReset(true);
      const released = pool.map((j): Job => j.hold === "reset" || j.hold === "limit" ? { ...j, state: "Queued", hold: undefined } : j);
      setPool(scheduleAll(released, offline));
      append("Codex Personal reset. Waiting threads can resume as machines and slots become available.");
      return;
    }
    const modified = new Date().toISOString();
    const next = pool.map((j): Job => batch.includes(j) ? { ...j, state: "Finished", result: "Passed", modified, unread: j !== activeThread } : j);
    append(progressUpdate(apply(next)));
  };
  const answer = (action: keyof typeof choices) => {
    const billing = action === "switch" || action === "wait";
    const affected = billing ? n.limited : n.question ? [n.question] : [];
    apply(pool.map(j => {
      if (!affected.includes(j)) return j;
      if (action === "wait") return { ...j, hold: "reset", state: "Queued" };
      if (action === "skip") return { ...j, hold: undefined, state: "Finished", result: "Inconclusive" };
      return { ...j, hold: undefined, state: "Queued", plan: billing ? plans[1] : j.plan };
    }));
    append(decisionTitle(billing ? affected.length : 0), {
      answer: choices[action], ids: affected.map(j => j.id),
    });
    choose(billing ? "question" : "limit");
    if (filter.limited && billing) setFilter({});
  };

  const updateJob = (updated: Job) => apply(pool.map(j => j.id === updated.id ? updated : j));
  const transfer = (j: Job, target: string) => {
    const next = pool.map(t => t.id === j.id ? { ...t, owner: target } : t);
    setPool(scheduleAll(next, offline));
    if (j.owner) append("Handed off “" + j.name + "” to " + (target || "Threads") + ".", {}, j.owner);
    if (target) {
      append("I’m taking over on " + j.host + ".", { ids: [j.id] }, target);
      navigation.current(atomId(target));
      navigation.current(atomId(target), "threads");
      changeTab("All");
      setGroup("All");
      setFilter({});
      preview(undefined, target);
      dock.list(atomId(target));
    }
    move(undefined);
  };
  const send = (text: string) => {
    append(text, { mine: true });
    const lookup = /\b(connections|integrations)\b/i.test(text) ? undefined : lookupFor(text);
    if (lookup) {
      append("Here’s what the sample connections returned.", { lookup, replay: true });
      return;
    }
    const attachments = collection.generate(text, owner === "HandoffSDK" ? undefined : progressUpdate(jobs));
    if (attachments.length) {
      const page = attachments.find(isPage);
      const result = attachments.includes("access") ? "Only GitHub was available. The other three searches didn’t run." : "Here’s the offline example.";
      append(page ? "I opened the Page beside our conversation." : result, { attachments, replay: true });
      if (page) openOutput(page);
      return;
    }
    if (/^(status|progress|how (is|are|many)|what('s| is) (left|running|blocked)|any updates?)\b/i.test(text)) {
      append(progressUpdate(jobs));
      return;
    }
    const id = Math.max(...pool.map(j => j.id)) + 1;
    const batch = requestedThreads(text, owner, settings, id, offline, reset);
    const added = apply([...pool, ...batch]).filter(j => j.id >= id);
    const { running, queued, limited } = totals(added);
    const ids = added.map(j => j.id);
    if (added.length === 1) {
      const first = added[0];
      append(first.hold === "limit" ? "Personal reached its limit. I need your approval to switch plans." :
        first.hold === "reset" ? "I’ll start when Personal resets at 14:30." :
        running ? "I started a thread on " + first.host + "." : "I queued a thread on " + first.host + ".", { ids });
    } else {
      const status = [running && running + " running", queued && queued + " queued", limited.length && limited.length + " blocked"];
      append(status.filter(Boolean).join(", ") + ".", { ids });
    }
  };
  const actionLabel = available.length ? "Finish " + available.length + " running" : n.waiting.length ? "Advance to 14:30" : "";

  useLayoutEffect(() => {
    backend.send = (id, prompt) => {
      if (id === parent) return send(prompt);
      sendMessage(id, { text: prompt, mine: true });
      sendMessage(id, { text: "I saved your follow-up in this preview." });
    };
    backend.update = (id, patch) => setPool(old => old.map(j => threadId(j) === id ? { ...j, ...patch } : j));
    backend.create = (name, look) => {
      const member = { name, look, role: "Ready", brief: "" };
      const session = registerAtom(member);
      atoms.push({ ...atomSession(member), folder: session.cwd });
      setMembers([...members, member]);
      setRules({ ...allRules, [name]: defaults() });
      void emit("session_created", indexOf(session));
      void emit("atoms_changed", null);
    };
  });

  const library = Array.from(new Set([...messages].filter(([key]) => key.startsWith(parent + "-"))
    .flatMap<Output>(([, message]) => message.files ? ["diagram", "guide", "changes"] : message.attachments ?? []).reverse()));
  const threadDock: UI["threadDock"] = {
    ...dock,
    list(id) {
      preview(undefined, atoms.find(a => a.sessionId === id)?.name);
      changeTab("All");
      setGroup("All");
      setFilter({});
      dock.list(id);
    },
    inspect(id) {
      const target = dock.inspect(id);
      if (target) {
        preview(undefined, atoms.find(a => a.sessionId === target)?.name);
        setPool(old => old.map(j => j.unread && threadId(j) === id ? { ...j, unread: false } : j));
      }
      return target;
    },
    tabs(id) {
      const native = dock.tabs(id);
      if (id !== parent) return native;
      return [...native.map(t => ({
        ...t, active: !output && t.active,
        pick: () => { preview(); if (t.key === "threads") changeTab("All"); t.pick(); },
      })), ...openOutputs.map(key => {
        const { name, icon: Glyph } = describe(key, pages);
        return { key: "output:" + key, label: name, icon: <Glyph size={14}/>, active: output === key,
          pick: () => preview(key), close: () => collection.close(key) };
      })];
    },
  };
  const value: UI = {
    ...ui, Hero, ThreadPanel, AtomMessage, AtomStatus, threadDock,
    onAssign: item => {
      const job = pool.find(j => threadId(j) === item.sessionId);
      return job && !job.owner ? () => move(job) : undefined;
    },
    openSurface: target => {
      if (target.sessionId !== parent) return false;
      openOutput(target.kind);
      return true;
    },
  };
  return { value, ui, owner, select, parent, navigation, started, jobs, pool, members, allRules, moving, move, transfer,
    changesHost, setChangesHost, settings, configure, collection, output, openOutputs, openOutput, open, openTab, tab,
    group, setGroup, listVersion, filter, setFilter, offline, disconnect, reset, scheduleAll, setPool, actionLabel, advance, activeThread, updateJob,
    decision, choose, minimized, minimize, answer, n, append, library };
}

function Hero(props: PreviewHeroProps) {
  const { navigation, started, select, pool, setPool, setFilter, setGroup, minimize } = useContext(Preview)!;
  const navigate = useContext(PreviewNavigation);
  useLayoutEffect(() => { navigation.current = navigate; }, [navigate, navigation]);
  useEffect(() => {
    if (!props.atoms.length || started.current) return;
    started.current = true;
    const id = atomId(initialOwner);
    if (showThread) navigate(threadId(handoffJob));
    else {
      navigate(id);
      if (innerWidth >= 960) navigate(id, "threads");
    }
  }, [props.atoms, navigate, started]);
  useLayoutEffect(() => {
    const selected = atoms.find(a => a.sessionId === props.selected);
    if (selected) {
      select(selected.name);
      setGroup("All");
      setPool(old => old.some(j => j.owner === selected.name && j.unread)
        ? old.map(j => j.owner === selected.name && j.unread ? { ...j, unread: false } : j) : old);
      setFilter({});
      minimize(false);
    }
  }, [props.selected, select, setPool, setGroup, setFilter, minimize]);
  return <ThreadHero {...props} summary={atom => {
    const jobs = pool.filter(j => j.owner === atom.name);
    if (!jobs.length) return;
    const { presence, detail, decisions, unread } = atomSummary(jobs);
    const badge = decisions ? <span className="shrink-0 text-xs text-accent-command">{decisions} {decisions === 1 ? "needs" : "need"} you</span>
      : unread ? <span className="shrink-0 text-xs text-accent-add">Unread</span> : undefined;
    return { presence, detail, badge };
  }}/>;
}

function AtomStatus({ sessionId }: { sessionId: string }) {
  const { parent, n, jobs, decision, choose, minimized, minimize, answer, open, openTab } = useContext(Preview)!;
  if (parent !== sessionId) return null;
  if (!jobs.length) return <div className="crew-footer"/>;
  const show = (name: string) => openTab("All", {}, name);
  return <div className="crew-footer">
    {!!n.decisions && !minimized && <DecisionCard jobs={jobs} selected={decision} change={choose} open={open}
      viewLimited={() => openTab("All", { limited: true })} answer={answer} minimize={() => minimize(true)}/>}
    <div className="atom-status">
      {!!n.decisions && minimized && <button className="atom-approval" onClick={() => minimize(false)}>
        <span>{n.decisions}</span> Needs you</button>}
      {!!n.count("Needs you") && <button onClick={() => show("Blocked")}><ThreadActivity state="waiting"/>{n.count("Needs you")} blocked</button>}
      {!!n.running && <button onClick={() => show("Running")}><ThreadActivity state="background"/>{n.running} running</button>}
      {!!n.queued && <button onClick={() => show("Queued")}><Clock3 size={12}/>{n.queued} queued</button>}
      {!!n.finished && <button onClick={() => show("Finished")}><ListChecks size={14}/>{n.finished} finished</button>}
      {!!n.count("Stopped") && <button onClick={() => show("Stopped")}><Square size={12}/>{n.count("Stopped")} stopped</button>}
    </div>
  </div>;
}

function AtomMessage({ messageId, children }: { messageId: string; children: ReactNode }) {
  const { jobs, open, openTab, collection, append, openOutput, parent } = useContext(Preview)!;
  const message = messages.get(messageId);
  if (!message || !messageId.startsWith(parent + "-")) return children;
  const { text, ids, answer, files, attachments, lookup, replay } = message;
  const linked = ids ? jobs.filter(j => ids.includes(j.id)) : [];
  const openLinked = () => linked.length === 1 ? open(linked[0]) : openTab("All", { ids });
  const { pages } = collection;
  return <>
    {answer ? <DecisionResult question={text} answer={answer} threads={linked} onOpen={openLinked}/> : children}
    {!!linked.length && !answer && <button className="thread-reference mt-1" onClick={openLinked}>
      <ThreadIcon className="size-3 shrink-0"/><span>{linked.length === 1 ? linked[0].name : linked.length + " threads"}</span>
    </button>}
    {lookup && <IntegrationResult lookup={lookup} live={replay} save={page => {
      const id = `page-${Object.keys(pages).length}` as const;
      collection.edit(id, page);
      append("Saved in this preview.", { attachments: [id] });
      openOutput(id);
    }}/>}
    {files && <HandoffFiles open={openOutput}/>}
    {attachments?.map(id => <Attachment key={id} id={id} pages={pages} open={openOutput}
      parent={parent} revision={collection.revision} replay={replay}/>)}
  </>;
}

function ThreadPanel(props: ComponentProps<UI["ThreadPanel"]>) {
  const p = useContext(Preview)!;
  const data = useContext(WorkspaceData)!;
  const { ui, owner, jobs, pool, activeThread, collection, openOutput, tab, openTab, settings, configure, updateJob,
    filter, setFilter, output, openOutputs, changesHost, setChangesHost, offline, reset, disconnect, setPool, scheduleAll,
    library, actionLabel, advance } = p;
  const { pages } = collection;
  const filtered = jobs.filter(j => (!filter.ids || filter.ids.includes(j.id)) && (!filter.host || j.host === filter.host)
    && (!filter.plan || j.plan === filter.plan) && (!filter.limited || j.hold === "limit"));
  const visible = new Map(filtered.map(job => [threadId(job), job]));
  const navigation = (controls?: ReactNode) => <>
    <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-1 border-b border-hairline py-1">
      <div role="group" aria-label="Thread tools" className="flex flex-wrap gap-1">
        {tools.map(name => <Button key={name} variant="ghost" size="sm" className="crew-filter"
          aria-pressed={tab === name} onClick={() => openTab(name)}>
          {name === "All" ? "Threads" : name}
        </Button>)}
      </div>
      {controls && <div className="ml-auto flex items-center gap-0.5">{controls}</div>}
    </div>
    {tab === "All" && Object.keys(filter).length > 0 && <Button variant="secondary" size="xs"
      className="mt-2 self-start" onClick={() => setFilter({})}>
      {filter.host || filter.plan || (filter.limited ? "At limit" : "Linked threads")}<X/>
    </Button>}
  </>;
  const native = <WorkspaceData value={activeThread ? data : { ...data, items: data.items.filter(t => t.parentSessionId !== props.sessionId || visible.has(t.sessionId)) }}>
    <ui.ThreadPanel key={owner + p.listVersion} {...props} grouping={{
      tools: navigation, order: threadGroups, selected: p.group, select: p.setGroup,
      priority: { name: "Blocked", jumpLabel: "Jump to blocked threads" },
      name: item => threadGroup(visible.get(item.sessionId)?.state ?? "Stopped"),
      search: item => {
        const job = visible.get(item.sessionId);
        return job ? [job.host, job.plan, job.model, rowStatus(job, offline), job.pr && "#" + job.pr].join(" ") : "";
      },
    }} status={({ sessionId }) => {
      const job = visible.get(sessionId);
      const label = job && rowStatus(job, offline);
      if (!job) return null;
      return <>
        {job.unread && <span className="text-accent-add">Unread</span>}
        {label && <span className="inline-flex shrink-0 items-center gap-1">
          {job.state === "Needs you" && <ThreadActivity sessionId={sessionId} state="waiting" label={label}/>}{label}
        </span>}
        <span className="inline-flex shrink-0 items-center gap-1"><Device host={job.host}/>{job.host}</span>
      </>;
    }} composer={(item, busy, focus) => props.composer(item, busy, focus,
      activeThread && <ThreadControls item={activeThread} update={updateJob}/>)}/>
  </WorkspaceData>;
  const auxiliary = !output && !activeThread && tab !== "All";
  return <div className={`crew-pane flex min-h-0 flex-1 flex-col ${auxiliary ? "managed-list text-ui" : ""}`}>
    {output === "changes" && <div ref={setChangesHost} className="@container/diff flex min-h-0 flex-1" role="region" aria-label="Thread changes"/>}
    {output === "changes" && changesHost && <HandoffChanges host={changesHost}/>}
    {openOutputs.map(id => id !== "changes" && <div key={owner + id} className={output === id ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
      <OutputBody id={id} pages={pages} edit={patch => { if (isPage(id)) collection.edit(id, patch); }}
        nodes={collection.nodes} change={collection.change}/>
    </div>)}
    {!output && (activeThread ? <>
      <ThreadHeader item={activeThread} offline={offline && activeThread.host === "Build server"}
        changes={activeThread.id === handoffJob.id ? () => openOutput("changes") : undefined}
        update={updateJob} reassign={() => p.move(activeThread)} answer={() => {
          p.choose(activeThread.hold === "limit" ? "limit" : "question");
          p.minimize(false);
        }}/>
      {native}
    </> : <>
      {tab !== "All" && <div className="flex shrink-0 flex-col px-2">{navigation()}</div>}
      {tab === "Library" ? <Library key={owner} ids={library} pages={pages} open={openOutput}
        nodes={collection.nodes}/> : tab === "All" ? native :
        <div key={tab} className="crew-body">
          {tab === "Machines" ? <Machines jobs={jobs} reset={reset} offline={offline} toggle={() => {
            disconnect(!offline);
            if (offline) setPool(scheduleAll(pool, false));
          }} filter={(host, plan) => openTab("All", { host, plan })}/> :
            <><h3>New threads</h3><Routing settings={settings} update={configure}/>
              <p className="sub">Automatic picks a compatible machine and plan. Changes apply to new work. Running threads keep their checkout.</p>
              <h3>Instructions for {owner}</h3>
              <textarea aria-label="Atom instructions" className="text-ui" value={settings.standing} rows={3} onChange={e => configure({ standing: e.target.value })}/>
              <h3>Thread instructions</h3>
              <textarea aria-label="Thread instructions" className="text-ui" value={settings.rules} rows={5} onChange={e => configure({ rules: e.target.value })}/>
            </>}
        </div>}
      {tab === "All" && actionLabel && <div className="border-t border-hairline p-2 text-right">
        <Button size="sm" variant="secondary" onClick={advance}>{actionLabel}</Button>
      </div>}
    </>)}
  </div>;
}

export default function Workspace() {
  const p = usePreview();
  const { moving, move, members, transfer, pool, allRules } = p;
  return <Preview value={p}><WorkspacePreview value={p.value}>
    <App/>
    <div id="flow-thumbnail" hidden><FlowDrawing nodes={p.collection.nodes}/></div>
    <TooltipProvider>
    <Dialog open={!!moving} onOpenChange={open => { if (!open) move(undefined); }}>
      {moving && <DialogContent>
        <DialogHeader><DialogTitle>Assign thread</DialogTitle><DialogDescription>{moving.name}</DialogDescription></DialogHeader>
        <div>
          <p className="sub mb-2">Keep the checkout, plan and thread history on {moving.host}.</p>
          {members.filter(a => a.name !== moving.owner).map(a => <button key={a.name} className="crew-line disabled:opacity-50"
            disabled={moving.state === "Running" && pool.filter(j => j.owner === a.name && j.state === "Running").length >= allRules[a.name].limit}
            onClick={() => transfer(moving, a.name)}>
            <AtomAvatar look={a.look} size={25} presence="idle"/>Add to {a.name}<ChevronRight size={14} className="ml-auto"/></button>)}
          {moving.owner && <Button variant="outline" onClick={() => transfer(moving, "")}>Remove from Atom</Button>}
        </div>
      </DialogContent>}
    </Dialog>
    </TooltipProvider>
  </WorkspacePreview></Preview>;
}
