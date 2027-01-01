import { useTranslate, displayLocale } from "@/lib/i18n";
import { defaultSize, sizeAllowed } from "@/lib/taskOptions";
import { useEffect, useRef, useState } from "react";
import { cloudProviders, type CloudProvider } from "@/lib/cloudAccounts";
import { machineProviders as connections } from "./Connections";
import { useSetupReview } from "./SetupReview";
import { readWorkflow, usePrivateWorkflow } from "./PrivateWorkflow";
import { cadence, describeTrigger, Endpoint, SlackSecret, TriggerFields, type Delivery, type Trigger } from "./AutomationTrigger";
import { Cloud, Plus, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { isCloudConversation, usesOwnLogin, request, type ModelProvider, useCloudAccount, type Overview, type Project, type Provider, type Workspace } from "@/lib/workspaceCloud";

type Copy = { name: string; prompt: string; initialTrigger?: Trigger };
type Target = { atom: string | null; size: string; harness: string; provider: ModelProvider };
type Run = { id?: string; started: number; finished?: number; state: string; source?: string; reason?: string; attempt?: number };
type Job = Copy & {
  id: string; runner: string; creator: string; project?: string;
  state: "Pending" | "Active" | "Paused"; due: number; interval: number; cap: number;
  setupVersion?: number; history: Run[]; trigger?: Trigger; concurrency?: "queue" | "skip";
  retries?: number; queued?: number; endpoint?: string;
} & Target;
function agentLabel(agent: string, provider: string) {
  return (cloudProviders[agent as CloudProvider]?.name ?? agent) + " · " + (connections[provider as Provider]?.label ?? provider);
}
const time = (stamp: number) => new Date(stamp * 1000).toLocaleString(displayLocale());
const simulated = (overview: Overview) => overview.local || overview.demo;
const supportsControls = (overview: Overview) => !!overview.hosted || typeof overview.automationEvents === "boolean";
export const external = (overview: Overview) => "automationEvents" in overview && overview.automationEvents === true && !overview.local && !overview.preview;
const fromEvent = (trigger?: Trigger) => !!trigger && trigger.type !== "manual" && trigger.type !== "interval";

export function SharedAutomations({ copy }: { copy?: Copy }) {
  const tr = useTranslate();
  const { w, overview, ready } = useCloudAccount();
  const [open, setOpen] = useState("");
  if (!ready || !w || !overview || overview.preview || overview.compute === false) return null;
  const key = overview.user.id + "/" + w.id;
  return <>
    <Button size="sm" variant="outline"
      onClick={() => setOpen(key)}><Cloud />{copy ? tr("Share a copy") : tr("Workspace automations")}</Button>
    <Dialog open={open === key} onOpenChange={show => { if (!show) setOpen(""); }}>
      {open === key && <Schedules key={key} w={w} overview={overview} copy={copy} />}
    </Dialog>
  </>;
}

export function Schedules({ w, overview, copy }: { w: Workspace; overview: Overview; copy?: Copy }) {
  const tr = useTranslate();
  const me = overview.user.id;
  const hosted = !!overview.hosted;
  const [creating, setCreating] = useState(!!copy);
  const [jobs, setJobs] = useState<Job[]>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState("");
  const [delivery, setDelivery] = useState<Delivery>();
  const runRequests = useRef(new Map<string, string>());
  const generation = useRef(0);
  type Result = { endpoint?: string; signingSecret?: string };
  const workflow = usePrivateWorkflow<Result>(overview, w.id, "automations", result => {
    if (result?.endpoint && result.signingSecret) setDelivery({ endpoint: result.endpoint, signingSecret: result.signingSecret, trigger: { type: "webhook" } });
    setCreating(false);
    setDeleting("");
    setRevision(n => n + 1);
  });
  const busy = saving || workflow.pending;
  const person = (id: string) => w.members.find(m => m.id === id)?.name ?? "Former member";
  useEffect(() => {
    if (busy || creating || delivery) return;
    const current = ++generation.current;
    let timer: number;
    async function refresh() {
      try {
        const list = hosted ? await readWorkflow<Job[]>(w.id, "scheduleList", {}, () => generation.current === current)
          : await request<Job[]>("scheduleList", { workspace: w.id });
        if (generation.current === current) setJobs(list);
      } catch (e) {
        if (generation.current === current) setError(String(e));
      }
      if (!hosted && generation.current === current) timer = window.setTimeout(refresh, 5000);
    }
    void refresh();
    return () => { generation.current++; clearTimeout(timer); };
  }, [busy, creating, delivery, w.id, revision, hosted]);
  async function act(action: string, values: object, trigger?: Trigger) {
    if (busy) return;
    setError("");
    if (hosted) return workflow.send("schedule" + action, values);
    setSaving(true);
    try {
      const result = await request<Result>("schedule" + action, { workspace: w.id, ...values });
      if (result?.endpoint && trigger && fromEvent(trigger)) setDelivery({ endpoint: result.endpoint, signingSecret: result.signingSecret, trigger });
      if ("id" in values && typeof values.id === "string") runRequests.current.delete(values.id);
      setRevision(n => n + 1);
      setCreating(false);
      setDeleting("");
    } catch (e) { setError(String(e)); }
    finally { setSaving(false); }
  }
  function run(id: string) {
    if (hosted) return void act("Run", { id });
    const requestId = runRequests.current.get(id) ?? crypto.randomUUID();
    runRequests.current.set(id, requestId);
    void act("Run", { id, requestId });
  }
  const locked = saving || !!delivery;
  return <DialogContent aria-describedby={undefined} dismissible={!locked} showClose={!locked}
    className="max-h-[90dvh] w-[92vw] max-w-xl grid-cols-[minmax(0,1fr)] gap-3 overflow-auto text-ui motion-reduce:animate-none">
    {delivery ? <>
      <DialogTitle>{tr("Connect")} {delivery.trigger.type === "github" ? "GitHub" : delivery.trigger.type === "slack" ? "Slack" : tr("your webhook")}</DialogTitle>
      <Endpoint {...delivery} />
      <Button className="justify-self-end" onClick={() => setDelivery(undefined)}>{tr("Done")}</Button>
    </> : <>
    <div className="grid gap-1 pe-6">
      <DialogTitle>{hosted ? creating ? tr("New automation") : tr("Automations") : creating ? tr("New workspace automation") : tr("Workspace automations")}</DialogTitle>
      {hosted ? <p className="text-muted-foreground">{tr("Run on a private Boat machine in")} {w.name}{tr(". Anthropic bills your API key separately.")}</p> :
        <p className="text-muted-foreground">{tr("Everyone in")} {w.name} {tr("can see the instructions, trigger and run history.")}
          {!supportsControls(overview) && !simulated(overview) && tr(" Runs use the runner’s connection and workspace minutes.")}</p>}
    </div>
    <fieldset disabled={busy} aria-busy={busy} className="min-w-0">
      {creating ? <Editor w={w} overview={overview} copy={copy} cancel={() => { setError(""); setCreating(false); }}
        create={(values, trigger) => void act("Create", values, trigger)} /> : <>
        <div className="flex items-center justify-between gap-2">
          <Button size="sm" onClick={() => { setError(""); setDeleting(""); setCreating(true); }}><Plus />{tr("New automation")}</Button>
          {hosted && <Button size="sm" variant="ghost" onClick={() => { setError(""); setRevision(n => n + 1); }}>{tr("Refresh")}</Button>}
        </div>
        {!jobs?.length && !error && <p className="py-6 text-center text-muted-foreground">{jobs ? tr("No workspace automations yet.") : tr("Loading…")}</p>}
        {jobs?.map(job => {
          const runner = job.runner === me;
          const project = w.projects.find(p => p.id === job.project);
          const atom = job.atom ? w.machines.find(m => m.id === job.atom) : undefined;
          const size = overview.sizes.find(s => s.id === (atom ? atom.size : job.size));
          const manage = w.owner || runner || job.creator === me;
          const action = (name: string) => void act(name, { id: job.id });
          return <section key={job.id} className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-2 border-t border-border pt-4 wrap-anywhere">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="font-medium">{job.name}</h3>
                <p className="text-muted-foreground">{describeTrigger(job.trigger, job.interval)}</p>
              </div>
              <span className="shrink-0 rounded-md bg-muted px-2 py-0.5 text-xs">{job.state}{!!job.queued && tr(" · {{0}} queued", job.queued)}</span>
            </div>
            <p className="max-h-32 select-text overflow-auto whitespace-pre-wrap">{job.prompt}</p>
            <div className="text-xs leading-5 text-muted-foreground">
              {hosted ? <p>{tr("Runs as")} {overview.user.name} · {size ? tr("{{0}}× workspace minutes", size.weight) : tr("Machine unavailable")}</p>
                : <p>{tr("Created by")} {person(job.creator)} {tr("· Runs as")} {person(job.runner)}</p>}
              <p>{job.atom ? atom?.name ?? tr("Cloud Atom") : tr("New {{0}} task · {{1}}", job.size, agentLabel(job.harness, job.provider))}</p>
              {(hosted || overview.projectSetup) && !job.atom && job.project && <p>{tr("Project:")} {project?.name || project?.repo || tr("Unavailable")}
                {job.setupVersion != null && tr(" · Scheduled setup v{{0}}", job.setupVersion)}</p>}
              <p>{tr("Up to")} {job.cap} {tr("per day (UTC)")}{job.concurrency && tr(" · {{0}} overlaps", job.concurrency === "skip" ? "Skip" : "Queue")}
                {job.retries != null && tr(" · {{0}} {{1}} before dispatch", job.retries, job.retries === 1 ? "retry" : "retries")}</p>
              {job.state === "Active" && (!job.trigger || job.trigger.type === "interval") && <p>{tr("Next run")} {time(job.due)}</p>}
            </div>
            {runner && job.state !== "Active" && <EnableSchedule w={w} job={job} overview={overview}
              enable={values => void act("Enable", { id: job.id, ...values }, job.trigger)} />}
            <div className="flex flex-wrap items-center gap-2">
              {runner && job.state === "Active" && <Button size="sm" onClick={() => run(job.id)}><Play />{tr("Run now")}</Button>}
              {manage && job.state === "Active" && <Button variant="outline" size="sm" onClick={() => action("Pause")}>{tr("Pause")}</Button>}
              {manage && (deleting === job.id ? <>
                <Button variant="ghost" size="sm" onClick={() => setDeleting("")}>{tr("Cancel")}</Button>
                <Button variant="destructive" size="sm" onClick={() => action("Delete")}>{tr("Confirm deletion")}</Button>
              </> : <Button variant="ghost" size="sm" onClick={() => setDeleting(job.id)}>{tr("Delete")}</Button>)}
            </div>
            {runner && job.endpoint && job.trigger && job.state === "Active" && <details>
              <summary className="mb-1 cursor-pointer">{tr("Endpoint and setup")}</summary>
              <Endpoint key={job.endpoint} trigger={job.trigger} endpoint={job.endpoint} />
            </details>}
            <History runs={job.history} />
          </section>;
        })}
      </>}
    </fieldset>
    {saving && <p role="status" className="text-muted-foreground">{tr("Working…")}</p>}
    {workflow.notice}
    {error && <p role="alert" className="sticky bottom-0 rounded-lg bg-background p-2 text-destructive">{error}</p>}
    </>}
  </DialogContent>;
}

function History({ runs }: { runs: Run[] }) {
  const tr = useTranslate();
  return <details>
    <summary className="cursor-pointer">{tr("Run history")} <span className="text-muted-foreground">({runs.length})</span></summary>
    {!runs.length && <p className="text-muted-foreground">{tr("No runs yet.")}</p>}
    <ol className="mt-1 max-h-48 divide-y divide-border overflow-auto text-xs">
      {runs.map((run, i) => <li key={run.id ?? i} className="grid gap-0.5 py-2">
        <div className="flex flex-wrap justify-between gap-1">
          <span className="font-medium">{run.state}{run.source && ` · ${run.source}`}{run.attempt != null && tr(" · Attempt {{0}}", run.attempt)}</span>
          <span className="tabular-nums text-muted-foreground">{time(run.started)}{run.finished != null && ` · ${run.finished - run.started}s`}</span>
        </div>
        {run.reason && <p className="select-text text-muted-foreground">{run.reason}</p>}
      </li>)}
    </ol>
  </details>;
}

function useApproval(w: Workspace, overview: Overview, target: Target, trigger: Trigger | undefined, scope: object) {
  const tr = useTranslate();
  const [accepted, setAccepted] = useState("");
  const atom = target.atom ? w.machines.find(m => m.id === target.atom && m.creator === overview.user.id && m.kind === "atom") : undefined;
  const size = overview.sizes.find(s => s.id === (target.atom ? atom?.size : target.size) && sizeAllowed(w, s));
  const provider = target.atom ? atom?.modelProvider : target.provider;
  const model = provider && overview.versions?.[provider];
  const github = overview.versions?.github;
  const consent = size && model && provider && (!overview.hosted || github) ? { size: size.id, weight: size.weight, model, ...(github && { github }) } : undefined;
  const permission = JSON.stringify([consent, target.atom, provider, atom?.harness ?? target.harness, trigger, scope]);
  if (!supportsControls(overview)) return { blocked: false, review: null, consent: undefined };
  const unavailable = fromEvent(trigger) && (!external(overview) || (!!overview.hosted && trigger?.type !== "webhook"));
  const review = unavailable ? <p role="alert">{tr("This event trigger is unavailable.")}</p>
    : overview.hosted && !github ? <p role="alert">{tr("Connect GitHub in Models first.")}</p>
    : !size ? <p role="alert">{tr("This machine or size is unavailable.")}</p>
    : !consent || !provider ? <p role="alert">{tr("Connect")} {provider ? connections[provider]?.label ?? provider : tr("a model provider")} {tr("in Settings first.")}</p>
    : <div className="grid gap-2">
      {trigger?.type === "slack" && <SlackSecret />}
      <label className="flex items-start gap-2 rounded-lg bg-muted p-2.5">
        <input className="mt-0.5 shrink-0" type="checkbox" checked={accepted === permission} required
          onChange={e => setAccepted(e.target.checked ? permission : "")} />
        <span>{tr("Allow runs on")} {atom ? `${atom.name} (${size.id})` : tr("a {{0}} machine", size.id)} {tr("with my")} {connections[provider]?.label ?? provider}
          {github && tr(" and GitHub")} {github ? tr("connections") : tr("connection")}.
          {!simulated(overview) && tr(" Runs use {{0}}’s minutes at {{1}}×.", w.name, size.weight)}
          {fromEvent(trigger) && tr(" Event text may be untrusted.")}
          {!overview.hosted && fromEvent(trigger) && atom && tr(" Anyone with access to this Atom, now or later, can read the event text.")}</span>
      </label>
    </div>;
  return { consent, review, blocked: unavailable || !consent || accepted !== permission };
}

function useScheduleSetup(w: Workspace, overview: Overview, project: Project | undefined, scope: string) {
  const tr = useTranslate();
  const setup = useSetupReview(w, overview.hosted ? undefined : project, overview.user.id, scope);
  if (!overview.hosted) return { ...setup, expectedBranch: setup.expectedSetup === 0 ? setup.repositories?.[0]?.branch : undefined };
  if (!project || project.creator !== overview.user.id || project.audience !== "private") return {};
  const expectedSetup = project.setupVersion ?? 0;
  const expectedBranch = project.branch ?? "";
  return { expectedSetup, expectedBranch, review: <p className="text-xs text-muted-foreground wrap-anywhere">
    {project.repo} · {expectedBranch || tr("Default branch")} {tr("· Setup v")}{expectedSetup}{tr(". Uses this project’s setup and environment.")}
  </p> };
}

function EnableSchedule({ w, job, overview, enable }: {
  w: Workspace; job: Job; overview: Overview; enable: (values: object) => void;
}) {
  const tr = useTranslate();
  const needsSetup = !!overview.hosted || (!job.atom && overview.projectSetup && job.project);
  const projectId = job.atom ? w.machines.find(m => m.id === job.atom)?.project : job.project;
  const project = needsSetup ? w.projects.find(p => !p.archived && p.id === projectId) : undefined;
  const { review, expectedSetup, expectedBranch } = useScheduleSetup(w, overview, project, job.id);
  const approval = useApproval(w, overview, job, job.trigger, { expectedSetup, expectedBranch, state: job.state, cap: job.cap });
  const blocked = (!!needsSetup && expectedSetup === undefined) || approval.blocked;
  return <form className="grid min-w-0 gap-2" onSubmit={event => {
    event.preventDefault();
    if (blocked) return;
    const slackSecret = new FormData(event.currentTarget).get("slackSecret");
    enable({ ...(needsSetup && { expectedSetup, expectedBranch }), ...(approval.consent && { consent: approval.consent }), ...(slackSecret && { slackSecret }) });
  }}>
    {needsSetup && (review ?? <p role="alert">{tr("This project is unavailable.")}</p>)}
    {approval.review}
    <Button size="sm" className="justify-self-start" disabled={blocked}>
      {job.state === "Pending" ? tr("Accept and use my connection") : tr("Resume")}
    </Button>
  </form>;
}

function Editor({ w, overview, copy, create, cancel }: {
  w: Workspace; overview: Overview; copy?: Copy; create: (values: object, trigger?: Trigger) => void; cancel: () => void;
}) {
  const tr = useTranslate();
  const [runner, setRunner] = useState(overview.user.id);
  const hosted = !!overview.hosted;
  const projects = w.projects.filter(p => !p.archived && (hosted ? p.creator === runner && p.audience === "private" :
    p.creator !== overview.user.id || p.creator === runner || p.audience === "workspace" || (p.audience === "specific" && p.users.includes(runner))));
  const [atom, setAtom] = useState("");
  const [project, setProject] = useState(hosted ? projects[0]?.id ?? "" : "");
  const [interval, setIntervalSeconds] = useState(86400);
  const [trigger, setTrigger] = useState<Trigger>(copy?.initialTrigger ?? { type: hosted ? "manual" : "interval" });
  const [concurrency, setConcurrency] = useState<"queue" | "skip">("skip");
  const [retries, setRetries] = useState(0);
  const [cap, setCap] = useState("1");
  const last = useRef<{ key: string; id: string } | null>(null);
  const self = runner === overview.user.id;
  const modern = supportsControls(overview);
  const [size, setSize] = useState(defaultSize(overview.sizes.filter(s => sizeAllowed(w, s)), w)?.id ?? "");
  const agents = Object.entries(overview.agents).flatMap(([agent, providers]) =>
    providers.map(provider => ({ value: agent + "/" + provider, label: agentLabel(agent, provider) })));
  const [agent, setAgent] = useState(hosted ? "claude_code/anthropic" : agents.find(a => overview.connections.includes(a.value.split("/")[1] as Provider))?.value ?? agents[0]?.value);
  const atoms = w.machines.filter(m => m.kind === "atom" && m.creator === runner && !usesOwnLogin(m) && (!hosted || isCloudConversation(m, overview)));
  const machine = atoms.find(m => m.id === atom);
  const [harness, provider] = agent.split("/");
  const target = { atom: atom || null, size: machine?.size ?? size, harness: machine?.harness ?? harness,
    provider: machine?.modelProvider ?? provider as Provider };
  const needsSetup = hosted || (!atom && overview.projectSetup && project);
  const projectId = atom ? machine?.project : project;
  const { review, expectedSetup, expectedBranch } = useScheduleSetup(w, overview, needsSetup ? projects.find(p => p.id === projectId) : undefined, runner);
  const approval = useApproval(w, overview, target, trigger, { runner, project, expectedSetup, expectedBranch, cap, interval, concurrency, retries });
  const blocked = (!!needsSetup && expectedSetup === undefined) || (self && approval.blocked) || (!!atom && !machine)
    || (fromEvent(trigger) && !external(overview)) || (!modern && trigger.type !== "interval");
  return <form className="grid grid-cols-[minmax(0,1fr)] gap-3" onSubmit={event => {
    event.preventDefault();
    if (blocked) return;
    const { name, prompt, slackSecret } = Object.fromEntries(new FormData(event.currentTarget));
    const values = { name, prompt, runner, ...target, interval, cap: Number(cap),
      ...(needsSetup && { ...(!atom && { project }), expectedSetup, expectedBranch }), ...(modern && { trigger, concurrency, retries }),
      ...(self && approval.consent && { consent: approval.consent }) };
    if (hosted) return create(values, trigger);
    const key = JSON.stringify(values);
    if (last.current?.key !== key) last.current = { key, id: crypto.randomUUID() };
    create({ ...values, requestId: last.current.id, ...(self && slackSecret && { slackSecret }) }, self ? trigger : undefined);
  }}>
    {copy && !copy.initialTrigger && <p>{tr("The local automation stays unchanged. Review the copy and choose when it runs.")}</p>}
    <div className="grid gap-2">
      <Input aria-label={tr("Name")} name="name" required maxLength={80} placeholder={tr("Name")} defaultValue={copy?.name} />
      <textarea aria-label={tr("Instructions")} name="prompt" required maxLength={12000} placeholder={tr("Instructions")} rows={3}
        defaultValue={copy?.prompt} className="resize-y rounded-lg border border-input bg-transparent p-2.5 outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50" />
    </div>
    <div className="grid gap-2 border-y border-border py-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {modern && <TriggerFields external={external(overview)} webhookOnly={hosted} trigger={trigger} change={setTrigger} />}
        {trigger.type === "interval" && <label className="grid min-w-0 gap-1 sm:col-span-2">{tr("Frequency")}
          <SelectField label={tr("Frequency")} options={cadence} onChange={setIntervalSeconds} value={interval} /></label>}
        {trigger.type === "manual" && <p className="self-end pb-2 text-muted-foreground sm:col-span-2">{tr("Only the runner can start a run.")}</p>}
        {trigger.type === "webhook" && <p className="self-end text-muted-foreground sm:col-start-2 sm:col-end-4 sm:row-start-1">{tr("The runner gets a signed endpoint after enabling.")}</p>}
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <label className="grid min-w-0 gap-1">{tr("Daily limit (UTC)")}
          <Input type="number" name="cap" required min={1} max={96} value={cap} onChange={e => setCap(e.target.value)} /></label>
        {modern && <>
          <label className="grid min-w-0 gap-1">{tr("While running")}
            <SelectField<"queue" | "skip"> label={tr("While running")} value={concurrency} onChange={setConcurrency}
              options={[{ value: "skip", label: tr("Skip new runs"), description: tr("Drop overlapping runs.") },
                { value: "queue", label: tr("Queue new runs"), description: tr("Hold up to 32 and run them one at a time.") }]} />
          </label>
          <label className="grid min-w-0 gap-1">{tr("Before dispatch")}
            <SelectField label={tr("Retries")} value={retries} onChange={setRetries} options={[0, 1, 2, 3].map(value =>
              ({ value, label: value === 0 ? tr("No retries") : value === 1 ? "1 retry" : tr("{{0}} retries", value) }))} />
          </label>
        </>}
      </div>
      {modern && (concurrency === "queue" || retries > 0) && <p className="text-xs text-muted-foreground">
        {concurrency === "queue" && tr("Queue up to 32 runs and start them one at a time. ")}
        {retries > 0 && tr("Retry only if a machine is unavailable before dispatch.")}
      </p>}
      {modern && !hosted && !external(overview) && <p className="text-xs text-muted-foreground">{tr("GitHub, Slack and webhook triggers require a private server.")}</p>}
    </div>
    <div className="grid grid-cols-2 gap-2">
      {!hosted && <label className="grid min-w-0 gap-1">{tr("Runner")}
        <SelectField label={tr("Runner")} value={runner} onChange={id => { setRunner(id); setAtom(""); setProject(""); }}
          options={w.members.map(m => ({ value: m.id, label: m.name + " · " + m.email }))} />
      </label>}
      <label className="grid min-w-0 gap-1">{tr("Run destination")}
        <SelectField label={tr("Run destination")} value={atom} onChange={id => { setAtom(id); setProject(hosted && !id ? projects[0]?.id ?? "" : ""); }} options={[
          { value: "", label: tr("New Cloud task per run") }, ...atoms.map(m => ({ value: m.id, label: m.name })),
        ]} />
      </label>
      {!atom && <>
        {!hosted && <label className="grid min-w-0 gap-1">{tr("Agent and connection")}
          <SelectField label={tr("Agent and connection")} value={agent} options={agents} onChange={setAgent} />
        </label>}
        <label className="grid min-w-0 gap-1">{tr("Machine size")}
          <SelectField label={tr("Machine size")} value={size} onChange={setSize}
            options={overview.sizes.filter(s => sizeAllowed(w, s)).map(s => ({ value: s.id, label: tr("{{0}} CPU · {{1}} GB{{2}}", s.cpu, s.ram, simulated(overview) ? "" : ` · ${s.weight}× minutes`) }))} />
        </label>
      </>}
    </div>
    {!atom && (hosted || overview.projectSetup) && <label className="grid gap-1">{tr("Project")}
      <SelectField label={tr("Project")} value={project} onChange={setProject}
        options={[...(hosted ? [] : [{ value: "", label: tr("No project") }]), ...projects.map(p => ({ value: p.id, label: p.name || p.repo }))]} />
      {!hosted && project && <span className="text-xs text-muted-foreground">{tr("Each task uses this project’s setup and the runner’s environment.")}</span>}
    </label>}
    {needsSetup && (review ?? <p role="alert">{tr("This project is unavailable.")}</p>)}
    {self ? approval.review : <p>{tr("The runner must review and accept before this automation starts.")}</p>}
    <div className="flex justify-end gap-2">
      <Button type="button" variant="ghost" onClick={cancel}>{tr("Cancel")}</Button>
      <Button disabled={blocked}>{runner === overview.user.id ? tr("Create automation") : tr("Request acceptance")}</Button>
    </div>
  </form>;
}
