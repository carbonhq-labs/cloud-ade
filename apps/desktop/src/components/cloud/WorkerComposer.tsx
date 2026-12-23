import { pendingCloudSkills } from "@/hooks/useSkillSync";
import { useCloudMoves } from "@/lib/threadMoves";
import { transferScope } from "@/lib/workspaceCloud";
import { ManageLogins } from "./HostedLogins";
import ChatInput from "@/components/ChatInput";
import AgentIcon from "@/components/AgentIcon";
import { useAttachments } from "@/hooks/useAttachments";
import { useAnnotations } from "@/hooks/useAnnotations";
import { useDraft } from "@/hooks/useDraft";
import { AGENT_NAMES } from "@/lib/model";
import type { Harness } from "@/types/events";
import { useEffect, useImperativeHandle, useRef, useState } from "react";
import { ArrowUp, Atom, Cloud, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input, TextareaBase } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { invoke, LOCAL } from "@/lib/transport";
import { readLocalStorage } from "@/hooks/useLocalStorage";
import { canLaunchOnSize, organize, sizeAllowed, type Checkout, type TaskOptions } from "@/lib/taskOptions";
import { CloudSpend, type CloudUsage } from "./CloudSpend";
import { hasHostedDelivery, loadOverview, openCloudTask, request, type Machine, type Overview, type Workspace } from "@/lib/workspaceCloud";
import { PrivateProjectSetup } from "./PrivateProjectSetup";
import { useTaskWorkflow } from "./PrivateWorkflow";

type Pending = { requestId: string; project: string; needsMac?: boolean };
const endpoint = import.meta.env.VITE_CARBON_CLOUD_URL?.replace(/\/$/, "");
type Receipt = { requestId: string; action: "create" | "reply"; state: "queued" | "claimed" | "failed" | "expired" | "succeeded";
  status: number | null; taskId: string | null; workerOnline?: boolean; login?: unknown };
const storage = (overview: Overview, workspace: string, id?: string) =>
  `carbon.dispatch.${import.meta.env.VITE_CARBON_CLOUD_URL}.${overview.user.id}.${workspace}.${id ?? "new"}`;

export function hasPendingTask(overview: Overview, workspace: string) {
  return !!readLocalStorage<Pending | null>(storage(overview, workspace), null);
}

export function NewWorkerTask({ w, overview, setupOnly, atom }: { w: Workspace; overview: Overview; setupOnly?: boolean; atom?: boolean }) {
  const [open, setOpen] = useState(false);
  useEffect(() => openCloudTask.subscribe(() => setOpen(false)), []);
  const pending = readLocalStorage<Pending | null>(storage(overview, w.id, atom ? "new-atom" : undefined), null);
  const title = atom ? "New private Atom" : "New private task";
  const setup = overview.hosted && (setupOnly || !pending) && !w.projects.some(p => !p.archived);
  const available = overview.hosted?.setup && w.owner && w.plan;
  if (setupOnly && !setup) return null;
  return <Dialog open={open} onOpenChange={setOpen}>
    {setupOnly ? <Button onClick={() => setOpen(true)}>Set up private project</Button> :
      <Button variant="ghost" size="sm" className="justify-start rounded-full" onClick={() => setOpen(true)}>
        {atom ? <Atom /> : <Plus />}{pending ? atom ? "Check Atom delivery" : "Check task delivery" : title}
      </Button>}
    <DialogContent className="grid max-h-[90dvh] w-[94vw] gap-4 overflow-y-auto text-ui motion-reduce:animate-none">
      <div className="grid gap-1 pr-6 wrap-anywhere">
        <DialogTitle>{setup ? "Set up private project" : title}</DialogTitle>
        <DialogDescription>{w.name} · {overview.hosted ? overview.user.email ?? overview.user.name : "Sandbox worker. Test agent only, no real charges."}</DialogDescription>
      </div>
      {setup ? available ? open && <PrivateProjectSetup workspace={w.id} overview={overview} /> :
        <p>{w.owner ? "Private project setup is unavailable." : "Ask the workspace owner to set up a private project."}</p>
        : <WorkerComposer workspace={w.id} overview={overview} atom={atom} />}
    </DialogContent>
  </Dialog>;
}

type ComposerProps = {
  continuation?: { project: string; harness: string; source: { id: string; version: string } };
  spend?: CloudUsage;
  overview: Overview; workspace: string; machine?: Machine; disabled?: boolean; working?: boolean; atom?: boolean;
};

export function WorkerComposer(props: ComposerProps) {
  const { overview, workspace, machine } = props;
  if (hasHostedDelivery(overview) && !overview.workspaces.find(w => w.id === workspace)?.owner) {
    return machine?.handoff?.grant && machine.creator !== overview.user.id
      ? <TeamReply {...props} machine={machine} grant={machine.handoff.grant} /> : null;
  }
  return <OwnerComposer {...props} />;
}

function TeamReply({ overview, workspace, machine, disabled, grant, spend }: ComposerProps & { machine: Machine; grant: string }) {
  const key = storage(overview, workspace, machine.id);
  const [prompt, setPrompt] = useDraft(key);
  const [sent, setSent] = useState(false);
  const size = overview.sizes.find(s => s.id === machine.size);
  const flow = useTaskWorkflow(overview, workspace, machine.id, "reply", () => {
    setPrompt("");
    setSent(true);
  });
  const blocked = machine.state !== "running" ? "Only the owner can resume this machine." :
    !size ? "Waiting for the machine rate." : disabled ? "Waiting for the worker to update this conversation…" : "";
  function send() {
    if (blocked || flow.pending || !prompt.trim()) return;
    setSent(false);
    flow.send("teamReply", { prompt, grant });
  }
  return <div className="grid gap-3">
    {flow.notice}
    {sent && !prompt && <p role="status" className="text-muted-foreground">Delivered to the worker.</p>}
    {blocked ? <p className="text-muted-foreground">{blocked}</p> : !flow.pending &&
      <>
        <p className="text-xs text-pretty text-muted-foreground">Your replies use the owner’s Anthropic API key and {size?.weight}× workspace minutes. The owner sees every message.</p>
        <WorkerReply spend={spend} draftKey={key} machine={machine} prompt={prompt} send={send} />
      </>}
  </div>;
}

function WorkerReply({ machine, draftKey, prompt, send, working, spend }: {
  spend?: CloudUsage;
  machine: Machine; draftKey: string; prompt: string; send: (queue: boolean) => void; working?: boolean;
}) {
  const attachments = useAttachments(draftKey);
  const annotations = useAnnotations(draftKey);
  const blocked = attachments.length || annotations.length ? "Remove local attachments and annotations before sending to Cloud." :
    prompt.length > 16000 ? "Shorten your message to 16,000 characters or fewer." : null;
  const harness = Object.hasOwn(AGENT_NAMES, machine.harness) ? machine.harness as Harness : null;
  return <div className="-mx-4 -mb-4 min-w-0">
    <ChatInput sessionId={draftKey} placeholder="Send a message" busy={working} held={blocked} error={blocked}
      inlineContext={<>{working && <Button type="button" size="sm" variant="ghost" disabled={!!blocked || !prompt.trim()}
        onClick={() => send(true)}>Queue</Button>}</>}
      toolbar={<div data-composer-toolbar className="flex min-h-8 items-center gap-2">
        {harness && <><AgentIcon harness={harness} />{AGENT_NAMES[harness]}</>}
        <span className="flex items-center gap-1"><Cloud className="size-3.5" />Cloud</span>
        <span className="ml-auto" />
        <CloudSpend spend={spend} harness={machine.harness} />
      </div>}
      onSend={(_, files, marks, delivery) => {
        if (!blocked && !files.length && !marks.length) send(delivery === "queue");
        // Only a successful worker receipt consumes this draft.
        return false;
      }} />
  </div>;
}

type PrivateSettings = {
  model?: string; effort?: string; checkouts?: Checkout[]; labels: TaskOptions;
};
export type PrivateDispatch = (message: string, settings: PrivateSettings) => Promise<boolean>;
type Launch = {
  dispatch: React.RefObject<PrivateDispatch | null>;
  project: string; size?: string; harness?: string;
};

export function PrivateLaunch({ overview, workspace, ...launch }: Pick<ComposerProps, "overview" | "workspace"> & Launch) {
  return <OwnerComposer overview={overview} workspace={workspace} launch={launch} />;
}

function OwnerComposer({ overview, workspace, continuation, machine, disabled, working, atom, launch, spend }: ComposerProps & { launch?: Launch }) {
  const key = storage(overview, workspace, atom ? "new-atom" : machine?.id);
  const w = overview.workspaces.find(item => item.id === workspace);
  const projects = w?.projects.filter(p => !p.archived && (!atom || (p.audience === "private" && p.creator === overview.user.id))) ?? [];
  const sizes = overview.sizes.filter(s => w && sizeAllowed(w, s));
  const [pending, setPending] = useState(() => readLocalStorage<Pending | null>(key, null));
  const [selected, setSelected] = useState("");
  const [sizeId, setSize] = useState(sizes[0]?.id ?? "");
  const taskDraft = useState("");
  const replyDraft = useDraft(key);
  const [prompt, setPrompt] = machine ? replyDraft : taskDraft;
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const sending = useRef(false);
  const project = projects.find(p => p.id === (continuation?.project ?? launch?.project ?? machine?.project ?? (selected || projects[0]?.id)));
  const size = sizes.find(s => s.id === (machine?.size ?? (launch ? launch.size : sizeId)));
  const hosted = !!overview.hosted;
  const routes = atom ? [] : w?.modelSettings?.routes ?? [];
  const choices = [
    ...(w?.modelSettings?.allowPersonal === false ? [] : [
      ...(hosted && overview.macLogins && overview.versions.chatgpt ? [{ value: "codex", label: "Codex · ChatGPT subscription", harness: "codex" }] : []),
      ...(hosted && overview.macLogins && overview.claudeSubscriptions && overview.versions.claude_subscription ? [{ value: "claude_subscription", label: "Claude Code · Claude subscription", harness: "claude_code" }] : []),
      ...(overview.versions.anthropic ? [{ value: "claude_code", label: "Claude Code · Anthropic API key", harness: "claude_code" }] : []),
    ]),
    ...routes.map(r => ({ value: r.pin, label: r.model + " · Cloud", harness: r.harness })),
  ].filter(c => !(continuation || launch) || c.harness === (continuation ?? launch)?.harness);
  const [agent, setAgent] = useState("");
  const connection = choices.find(c => c.value === agent) ?? choices[0];
  const selectedAgent = machine ? machine.modelProvider === "claude_subscription" || machine.modelProvider?.startsWith("route:") ?
    machine.modelProvider : machine.harness ?? "claude_code" : connection?.value;
  const route = routes.find(r => r.pin === selectedAgent);
  const moves = useCloudMoves(w?.modelSettings ? transferScope(overview.user.id, workspace) : "",
    !machine && !atom && project?.audience === "private" && project.creator === overview.user.id ? project.repo : undefined, connection?.harness);
  const claude = selectedAgent === "claude_subscription";
  const subscription = selectedAgent === "codex" || claude;
  const model = route?.pin ?? (claude ? overview.versions.claude_subscription :
    subscription ? overview.versions.chatgpt : selectedAgent === "claude_code" ? overview.versions.anthropic : undefined);
  const resume = hosted && machine?.kind === "atom" && machine.state === "stopped";
  const action = machine ? "reply" : "create";

  const organization = useRef<{ requestId: string; labels: TaskOptions } | null>(null);
  const completion = useRef<((sent: boolean) => void) | null>(null);
  function finish(sent: boolean) {
    completion.current?.(sent);
    completion.current = null;
  }
  useEffect(() => () => finish(false), []);

  function clear(item: Pending, sent = false) {
    finish(sent);
    if (readLocalStorage<Pending | null>(key, null)?.requestId === item.requestId) localStorage.removeItem(key);
    setPending(null);
    setStatus("");
  }
  useEffect(() => {
    if (!pending || submitting) return;
    let live = true, timer: number;
    const check = async () => {
      try {
        const r = await request<Receipt>("desktop/receipt", { workspace, project: pending.project, requestId: pending.requestId });
        if (!live) return;
        if (r.requestId !== pending.requestId || r.action !== action) throw new Error();
        setError("");
        if (r.state === "queued" || r.state === "claimed") {
          if (r.login && action === "create") {
            if (!pending.needsMac || r.state !== "claimed") throw new Error();
            setStatus("Connecting Claude Code on your private machine…");
            await invoke("deliver_hosted_claude", { endpoint,
              owner: overview.user.id, workspace, project: pending.project, requestId: pending.requestId }, LOCAL);
            if (!live) return;
          }
          setStatus(pending.needsMac ? "Starting Claude Code. Keep this window open until the machine connects." :
            r.workerOnline === false ? "Worker offline. You can close this view and check delivery later." :
            r.state === "queued" ? "Queued for the private worker…" : hosted ? "Delivering to the agent…" : "Delivering to the test agent…");
          timer = window.setTimeout(check, r.workerOnline === false ? 5000 : 1500);
          return;
        }
        if (r.state === "failed" || r.state === "expired") {
          clear(pending);
          setError(r.status === 408 ? "Keep Carbon open on the Mac that connected Claude and try again." :
            r.status === 402 || r.status === 403 ? "Access changed. Check your plan and project." :
            r.status === 429 ? "Worker limit reached. Try again later." :
            "Delivery wasn’t confirmed. Check your tasks before sending again.");
          return;
        }
        if (r.state !== "succeeded" || !r.taskId || (machine && r.taskId !== machine.id)) throw new Error();
        const latest = await loadOverview();
        if (!live) return;
        if (latest.user.id !== overview.user.id || !latest.workspaces.find(w => w.id === workspace)?.machines.some(m => m.id === r.taskId)) throw new Error();
        if (organization.current?.requestId === pending.requestId) {
          organize(r.taskId, organization.current.labels);
          organization.current = null;
        }
        clear(pending, true);
        setPrompt("");
        if (!machine) openCloudTask.emit(r.taskId);
        else setStatus("Delivered to the worker.");
      } catch {
        if (!live) return;
        finish(false);
        setStatus("");
        setError(pending.needsMac ? "Can’t connect Claude. Check the receipt on the Mac that saved this login." :
          "Can’t confirm delivery. Check the receipt before sending again.");
      }
    };
    void check();
    return () => { live = false; clearTimeout(timer); };
  }, [pending, checking, submitting, action, key, workspace, machine?.id, overview.user.id, hosted]);

  async function send(queue: boolean, promptOverride = prompt, settings?: PrivateSettings) {
    if (pending || sending.current || disabled || !project || !size || !promptOverride.trim()) return false;
    const existing = readLocalStorage<Pending | null>(key, null);
    if (existing) { setPending(existing); return false; }
    const item = { project: project.id, requestId: crypto.randomUUID() };
    sending.current = true;
    setError("");
    if (!machine && claude) {
      setStatus("Checking Claude on this Mac…");
      const label = await invoke<string | null>("hosted_claude_label", {
        endpoint,
        owner: overview.user.id, version: model,
      }, LOCAL).catch(() => null);
      if (!label) {
        sending.current = false;
        setStatus("");
        setError("Reconnect Claude on this Mac in Models before starting a task.");
        return false;
      }
    }
    if (!machine && overview.skillSync) {
      setStatus("Checking skills…");
      await pendingCloudSkills(workspace);
    }
    setStatus("Submitting…");
    try {
      const receipt = !machine && claude ? { ...item, needsMac: true } : item;
      localStorage.setItem(key, JSON.stringify(receipt));
      if (settings) organization.current = { requestId: item.requestId, labels: settings.labels };
      setPending(receipt);
    } catch {
      sending.current = false;
      setStatus("");
      setError("Allow local storage to save a delivery receipt before sending.");
      return false;
    }
    setSubmitting(true);
    try {
      await request(`desktop/${action}`, { ...item, workspace, id: machine?.id, prompt: promptOverride, size: size.id, ...(atom && { kind: "atom" }),
        move: continuation ? { source: continuation.source, returnToDevice: !!moves.move?.returnToDevice } : moves.move,
        delivery: machine && (working || queue) ? queue ? "queue" : "steer" : undefined,
        ...((subscription || route) && { agent: selectedAgent }),
        ...(launch && overview.privateCheckouts && settings?.checkouts && { checkouts: settings.checkouts }),
        ...(route && !machine ? { model: route.model } : launch && overview.privateModels && settings?.model && { model: settings.model, effort: settings.effort }),
        consent: { model, github: overview.versions.github ?? null, weight: size.weight,
          setup: project.setupVersion ?? 0, copy: project.copyVersion ?? null, branch: project.branch ?? "" } });
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status && status >= 400 && status < 500) {
        clear(item);
        setError((e as Error).message);
      }
    } finally { sending.current = false; setSubmitting(false); }
    return true;
  }

  const plan = hosted && overview.plans.find(p => p.id === w?.plan);
  const blocked = launch && (!w?.owner || !hosted || !overview.privateTasks || !overview.macLogins ||
    project?.creator !== overview.user.id || project.audience !== "private") ? "Choose your own private Cloud project." :
    launch && !connection ? "Choose a connected agent or connect one here." :
    launch && !canLaunchOnSize(overview, size) ? "Cloud compute is unavailable." :
    machine && machine.state !== "running" && !resume ? `Machine ${machine.state}.` :
    !project || !model || (hosted && !overview.versions.github) ? hosted
      ? "Check your project and connections in Projects & setup." : "Waiting for a sandbox project and test connection." :
    hosted && (!plan || !sizes.length || (machine && !size)) ? "No machine is available for this plan." :
    disabled ? "Waiting for the worker to update this conversation…" : "";
  useImperativeHandle(launch?.dispatch, () => (message, settings) => {
    if (blocked || pending || sending.current || completion.current) return Promise.resolve(false);
    return new Promise<boolean>(resolve => {
      completion.current = resolve;
      void send(false, message, settings).then(started => { if (!started) finish(false); }, () => finish(false));
    });
  });
  if (launch && !canLaunchOnSize(overview, size) && !pending && !error && !status) return null;
  return <div className={launch ? "mb-2 px-2 text-xs text-muted-foreground" : "grid gap-3"}>
    {!continuation && !pending && !blocked && moves.list.length > 0 && <SelectField size="sm" label="Continue a thread" value={moves.selected || "new"}
      onChange={moves.select} options={[{ value:"new", label:"New Thread" }, ...moves.list.map(item => ({
        value:item.id, label:"Continue from device · " + new Date(item.date*1000).toLocaleString(),
      }))]} />}
    {status && <p role="status" className="text-muted-foreground">{status}</p>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {pending ? error && <div className="flex gap-2">
      <Button type="button" size="sm" onClick={() => setChecking(value => !value)}>Check receipt</Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => clear(pending)}>Dismiss receipt</Button>
    </div> : blocked ? <div className="flex flex-wrap items-center gap-2">
      <p role="status">{blocked}</p>
      {launch && (!connection || !overview.versions.github) && <ManageLogins overview={overview} workspace={workspace} />}
    </div> :
      launch ? <><div className="flex items-center gap-2">
        {choices.length > 1 && routes.length ? <SelectField size="sm" label="Cloud model" value={selectedAgent ?? null} onChange={setAgent} options={choices} /> : connection?.label} · {size?.weight}× minutes.</div><p>
        {" "}{!overview.privateModels && "Model selection unavailable. Uses the agent’s default model. "}{claude && "Keep Carbon open during setup. "}
        {route ? "Uses the connected model shown above." : subscription ? "Only run trusted projects. Machine code can read your login." : "Anthropic bills API usage separately."}</p></> :
      <div className="grid min-w-0 grid-cols-1 gap-3">
        {!machine && <div className="flex flex-wrap items-center gap-2">
          {hosted && overview.macLogins && <SelectField label="Agent" value={selectedAgent ?? null} onChange={setAgent} options={choices} />}
          {!continuation && <SelectField label="Project" value={project?.id ?? ""} onChange={setSelected}
            options={projects.map(p => ({ value: p.id, label: p.name || p.repo || p.id }))} />}
          <SelectField label="Machine size" value={size?.id ?? null} placeholder="Choose a size" onChange={setSize}
            options={sizes.map(s => ({ value: s.id, label: `${s.cpu} CPU / ${s.ram} GB · ${s.weight}×` }))} />
        </div>}
        {plan && size && <p className="text-xs text-pretty wrap-anywhere text-muted-foreground">
          Private Boat machine · Each minute uses {size.weight} {size.weight === 1 ? "minute" : "minutes"} from {w?.name}’s {plan.name} allowance.
          {" "}{route ? "Uses your connected plans and keys." : claude ? "Claude Code uses your subscription. Keep this window open during setup. Only run trusted projects. Code on this machine can read your login."
            : subscription ? "Codex uses your ChatGPT subscription. Only run trusted projects. Code on this machine can read your login."
            : "Anthropic bills model usage separately to the account behind your API key."}
        </p>}
        {atom && <p>Give your Atom a name. Send its first message after creation, then return to the same conversation later.</p>}
        {resume && <p>Sending a message restarts this Atom and uses workspace minutes.</p>}
        {machine ? <WorkerReply spend={spend} draftKey={key} machine={machine} prompt={prompt} working={working} send={send} /> :
          <form className="grid gap-2 rounded-2xl border border-border bg-card p-3 shadow-sm"
            onSubmit={event => { event.preventDefault(); void send(false); }}>
            {atom ? <Input aria-label="Atom name" placeholder="Atom name" autoFocus required maxLength={80} value={prompt} onChange={e => setPrompt(e.target.value)} /> :
              <TextareaBase aria-label="Task" rows={3} autoFocus required maxLength={16000} value={prompt}
                placeholder="Describe the task…" className="min-w-0 resize-none px-1 outline-none"
                onChange={e => { setPrompt(e.target.value); setStatus(""); }} onKeyDown={e => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void send(false);
                  }
                }} />}
            <Button className="justify-self-end" size="sm" disabled={!size || !prompt.trim()}>{atom ? "Create private Atom" : "Start task"}<ArrowUp /></Button>
          </form>}
      </div>}
  </div>;
}
