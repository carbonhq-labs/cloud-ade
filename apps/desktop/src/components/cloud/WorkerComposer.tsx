import { translate as tr, useLanguage, displayLocale } from "@/lib/i18n";
import { pendingCloudSkills } from "@/hooks/useSkillSync";
import { useCloudMoves } from "@/lib/threadMoves";
import { transferScope } from "@/lib/workspaceCloud";
import ChatInput from "@/components/ChatInput";
import AgentIcon from "@/components/AgentIcon";
import { useAttachments } from "@/hooks/useAttachments";
import { useAnnotations } from "@/hooks/useAnnotations";
import { useDraft } from "@/hooks/useDraft";
import { AGENT_NAMES } from "@/lib/model";
import type { Harness } from "@/types/events";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ArrowUp, Atom, Cloud, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { savedSignIns } from "@/lib/cloudAccounts";
import { invoke, LOCAL } from "@/lib/transport";
import { readLocalStorage } from "@/hooks/useLocalStorage";
import { defaultSize, sizeAllowed } from "@/lib/taskOptions";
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

export function NewWorkerTask({ w, overview, setupOnly, atom }: { w: Workspace; overview: Overview; setupOnly?: boolean; atom?: boolean }) {
  useLanguage();
  const [open, setOpen] = useState(false);
  useEffect(() => openCloudTask.subscribe(() => setOpen(false)), []);
  const pending = readLocalStorage<Pending | null>(storage(overview, w.id, atom ? "new-atom" : undefined), null);
  const title = atom ? tr("New private Atom") : tr("New private task");
  const setup = overview.hosted && (setupOnly || !pending) && !w.projects.some(p => !p.archived);
  const available = overview.hosted?.setup && w.owner && w.plan;
  if (setupOnly && !setup) return null;
  return <Dialog open={open} onOpenChange={setOpen}>
    {setupOnly ? <Button onClick={() => setOpen(true)}>{tr("Set up private project")}</Button> :
      <Button variant="ghost" size="sm" className="justify-start rounded-full" onClick={() => setOpen(true)}>
        {atom ? <Atom /> : <Plus />}{pending ? atom ? tr("Check Atom delivery") : tr("Check task delivery") : title}
      </Button>}
    <DialogContent className="grid max-h-[90dvh] w-[94vw] gap-4 overflow-y-auto text-ui motion-reduce:animate-none">
      <div className="grid gap-1 pr-6 wrap-anywhere">
        <DialogTitle>{setup ? tr("Set up private project") : title}</DialogTitle>
        <DialogDescription>{w.name} · {overview.hosted ? overview.user.email ?? overview.user.name : tr("Sandbox worker. Test agent only, no real charges.")}</DialogDescription>
      </div>
      {setup ? available ? open && <PrivateProjectSetup workspace={w.id} overview={overview} /> :
        <p>{w.owner ? tr("Private project setup is unavailable.") : tr("Ask the workspace owner to set up a private project.")}</p>
        : <WorkerComposer workspace={w.id} overview={overview} atom={atom} />}
    </DialogContent>
  </Dialog>;
}

type ComposerProps = {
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
  useLanguage();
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
    {sent && !prompt && <p role="status" className="text-muted-foreground">{tr("Delivered to the worker.")}</p>}
    {blocked ? <p className="text-muted-foreground">{blocked}</p> : !flow.pending &&
      <>
        <p className="text-xs text-pretty text-muted-foreground">{tr("Your replies use the owner’s Anthropic API key and")} {size?.weight}{tr("× workspace minutes. The owner sees every message.")}</p>
        <WorkerReply spend={spend} draftKey={key} machine={machine} prompt={prompt} send={send} />
      </>}
  </div>;
}

function WorkerReply({ machine, draftKey, prompt, send, working, spend }: {
  spend?: CloudUsage;
  machine: Machine; draftKey: string; prompt: string; send: (queue: boolean) => void; working?: boolean;
}) {
  useLanguage();
  const attachments = useAttachments(draftKey);
  const annotations = useAnnotations(draftKey);
  const blocked = attachments.length || annotations.length ? "Remove local attachments and annotations before sending to Cloud." :
    prompt.length > 16000 ? "Shorten your message to 16,000 characters or fewer." : null;
  const harness = Object.hasOwn(AGENT_NAMES, machine.harness) ? machine.harness as Harness : null;
  return <div className="-mx-4 -mb-4 min-w-0">
    <ChatInput sessionId={draftKey} placeholder={tr("Send a message")} busy={working} held={blocked} error={blocked}
      inlineContext={<>{working && <Button type="button" size="sm" variant="ghost" disabled={!!blocked || !prompt.trim()}
        onClick={() => send(true)}>{tr("Queue")}</Button>}</>}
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

function OwnerComposer({ overview, workspace, machine, disabled, working, atom, spend }: ComposerProps) {
  useLanguage();
  const key = storage(overview, workspace, atom ? "new-atom" : machine?.id);
  const w = overview.workspaces.find(item => item.id === workspace);
  const projects = w?.projects.filter(p => !p.archived && (!atom || (p.audience === "private" && p.creator === overview.user.id))) ?? [];
  const sizes = overview.sizes.filter(s => w && sizeAllowed(w, s));
  const [pending, setPending] = useState(() => readLocalStorage<Pending | null>(key, null));
  const [selected, setSelected] = useState("");
  const [sizeId, setSize] = useState((w && defaultSize(sizes, w)?.id) ?? "");
  const taskDraft = useState("");
  const replyDraft = useDraft(key);
  const [prompt, setPrompt] = machine ? replyDraft : taskDraft;
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const sending = useRef(false);
  const project = projects.find(p => p.id === (machine?.project ?? (selected || projects[0]?.id)));
  const size = sizes.find(s => s.id === (machine?.size ?? sizeId));
  const hosted = !!overview.hosted;
  const routes = atom ? [] : w?.modelSettings?.routes ?? [];
  const signIns = hosted ? savedSignIns(overview) : [];
  const choices = [
    ...(w?.modelSettings?.allowPersonal === false ? [] : [
      ...signIns.map(s => ({ value: s.agent as string, label: s.label, harness: s.harness as string })),
      ...(overview.versions.anthropic ? [{ value: "claude_code", label: tr("Claude Code · Anthropic API key"), harness: "claude_code" }] : []),
    ]),
    ...routes.map(r => ({ value: r.pin, label: r.model + " · Cloud", harness: r.harness })),
  ];
  const [agent, setAgent] = useState("");
  const connection = choices.find(c => c.value === agent) ?? choices[0];
  const running = machine && signIns.find(s => s.harness === machine.harness && s.connection === machine.modelProvider);
  const selectedAgent = !machine ? connection?.value : running?.agent ??
    (machine.modelProvider?.startsWith("route:") ? machine.modelProvider : machine.harness ?? "claude_code");
  const route = routes.find(r => r.pin === selectedAgent);
  const moves = useCloudMoves(w?.modelSettings ? transferScope(overview.user.id, workspace) : "",
    !machine && !atom && project?.audience === "private" && project.creator === overview.user.id ? project.repo : undefined, connection?.harness);
  const claude = selectedAgent === "claude_subscription";
  const signIn = signIns.find(s => s.agent === selectedAgent);
  // A machine made on a sign-in that is gone never falls back to a key, which bills somewhere else.
  const onKey = selectedAgent === "claude_code" && (machine?.modelProvider ?? "anthropic") === "anthropic";
  const model = route?.pin ?? signIn?.version ?? (onKey ? overview.versions.anthropic : undefined);
  const resume = hosted && machine?.kind === "atom" && machine.state === "stopped";
  const action = machine ? "reply" : "create";

  function clear(item: Pending) {
    if (readLocalStorage<Pending | null>(key, null)?.requestId === item.requestId) localStorage.removeItem(key);
    setPending(null);
    setStatus("");
  }
  const machineId = machine?.id;
  const settle = useEffectEvent((item: Pending, delivered: boolean) => {
    clear(item);
    if (delivered) setPrompt("");
  });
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
            setStatus(tr("Connecting Claude Code on your private machine…"));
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
          settle(pending, false);
          setError(r.status === 408 ? tr("Keep Carbon open on the Mac that connected Claude and try again.") :
            r.status === 402 || r.status === 403 ? tr("Access changed. Check your plan and project.") :
            r.status === 429 ? tr("Worker limit reached. Try again later.") :
            tr("Delivery wasn’t confirmed. Check your tasks before sending again."));
          return;
        }
        if (r.state !== "succeeded" || !r.taskId || (machineId && r.taskId !== machineId)) throw new Error();
        const latest = await loadOverview();
        if (!live) return;
        if (latest.user.id !== overview.user.id || !latest.workspaces.find(w => w.id === workspace)?.machines.some(m => m.id === r.taskId)) throw new Error();
        settle(pending, true);
        if (!machineId) openCloudTask.emit(r.taskId);
        else setStatus(tr("Delivered to the worker."));
      } catch {
        if (!live) return;
        setStatus("");
        setError(pending.needsMac ? tr("Can’t connect Claude. Check the receipt on the Mac that saved this login.") :
          tr("Can’t confirm delivery. Check the receipt before sending again."));
      }
    };
    void check();
    return () => { live = false; clearTimeout(timer); };
  }, [pending, checking, submitting, action, key, workspace, machineId, overview.user.id, hosted]);

  async function send(queue: boolean) {
    if (pending || sending.current || disabled || !project || !size || !prompt.trim()) return false;
    const existing = readLocalStorage<Pending | null>(key, null);
    if (existing) { setPending(existing); return false; }
    const item = { project: project.id, requestId: crypto.randomUUID() };
    sending.current = true;
    setError("");
    if (!machine && claude) {
      setStatus(tr("Checking Claude on this Mac…"));
      const label = await invoke<string | null>("hosted_claude_label", {
        endpoint,
        owner: overview.user.id, version: model,
      }, LOCAL).catch(() => null);
      if (!label) {
        sending.current = false;
        setStatus("");
        setError(tr("Reconnect Claude on this Mac in Models before starting a task."));
        return false;
      }
    }
    if (!machine && overview.skillSync) {
      setStatus(tr("Checking skills…"));
      await pendingCloudSkills(workspace);
    }
    setStatus(tr("Submitting…"));
    try {
      const receipt = !machine && claude ? { ...item, needsMac: true } : item;
      localStorage.setItem(key, JSON.stringify(receipt));
      setPending(receipt);
    } catch {
      sending.current = false;
      setStatus("");
      setError(tr("Allow local storage to save a delivery receipt before sending."));
      return false;
    }
    setSubmitting(true);
    try {
      await request(`desktop/${action}`, { ...item, workspace, id: machine?.id, prompt: prompt, size: size.id, ...(atom && { kind: "atom" }),
        move: moves.move,
        delivery: machine && (working || queue) ? queue ? "queue" : "steer" : undefined,
        ...((signIn || route) && { agent: selectedAgent }),
        ...(route && !machine && { model: route.model }),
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
  const blocked = machine && machine.state !== "running" && !resume ? `Machine ${machine.state}.` :
    !project || !model || (hosted && !overview.versions.github) ? hosted
      ? "Check your project and connections in Projects & setup." : "Waiting for a sandbox project and test connection." :
    hosted && (!plan || !sizes.length || (machine && !size)) ? "No machine is available for this plan." :
    disabled ? "Waiting for the worker to update this conversation…" : "";
  return <div className="grid gap-3">
    {!pending && !blocked && moves.list.length > 0 && <SelectField size="sm" label={tr("Continue a thread")} value={moves.selected || "new"}
      onChange={moves.select} options={[{ value:"new", label:tr("New Thread") }, ...moves.list.map(item => ({
        value:item.id, label:"Continue from device · " + new Date(item.date*1000).toLocaleString(displayLocale()),
      }))]} />}
    {status && <p role="status" className="text-muted-foreground">{status}</p>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {pending ? error && <div className="flex gap-2">
      <Button type="button" size="sm" onClick={() => setChecking(value => !value)}>{tr("Check receipt")}</Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => clear(pending)}>{tr("Dismiss receipt")}</Button>
    </div> : blocked ? <p role="status">{blocked}</p> :
      <div className="grid min-w-0 grid-cols-1 gap-3">
        {!machine && <div className="flex flex-wrap items-center gap-2">
          {hosted && overview.macLogins && <SelectField label={tr("Agent")} value={selectedAgent ?? null} onChange={setAgent} options={choices} />}
          <SelectField label={tr("Project")} value={project?.id ?? ""} onChange={setSelected}
            options={projects.map(p => ({ value: p.id, label: p.name || p.repo || p.id }))} />
          <SelectField label={tr("Machine size")} value={size?.id ?? null} placeholder={tr("Choose a size")} onChange={setSize}
            options={sizes.map(s => ({ value: s.id, label: tr("{{0}} CPU / {{1}} GB · {{2}}×", s.cpu, s.ram, s.weight) }))} />
        </div>}
        {plan && size && <p className="text-xs text-pretty wrap-anywhere text-muted-foreground">
          {tr("Private Boat machine · Each minute uses")} {size.weight} {size.weight === 1 ? tr("minute") : tr("minutes")} {tr("from")} {w?.name}’s {plan.name} {tr("allowance.")}
          {" "}{route ? tr("Uses your connected plans and keys.") : claude ? tr("Claude Code uses your subscription. Keep this window open during setup. Only run trusted projects. Code on this machine can read your login.")
            : signIn && signIn.agent !== "codex" ? tr("Uses the sign-in you saved for Cloud. Only run trusted projects.")
            : signIn ? tr("Codex uses your ChatGPT subscription. Only run trusted projects. Code on this machine can read your login.")
            : tr("Anthropic bills model usage separately to the account behind your API key.")}
        </p>}
        {atom && <p>{tr("Give your Atom a name. Send its first message after creation, then return to the same conversation later.")}</p>}
        {resume && <p>{tr("Sending a message restarts this Atom and uses workspace minutes.")}</p>}
        {machine ? <WorkerReply spend={spend} draftKey={key} machine={machine} prompt={prompt} working={working} send={send} /> :
          <form className="grid gap-2 rounded-2xl border border-border bg-card p-3 shadow-sm"
            onSubmit={event => { event.preventDefault(); void send(false); }}>
            {atom ? <Input aria-label={tr("Atom name")} placeholder={tr("Atom name")} autoFocus required maxLength={80} value={prompt} onChange={e => setPrompt(e.target.value)} /> :
              <textarea aria-label={tr("Task")} rows={3} autoFocus required maxLength={16000} value={prompt}
                placeholder={tr("Describe the task…")} className="min-w-0 resize-none px-1 outline-none"
                onChange={e => { setPrompt(e.target.value); setStatus(""); }} onKeyDown={e => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void send(false);
                  }
                }} />}
            <Button className="justify-self-end" size="sm" disabled={!size || !prompt.trim()}>{atom ? tr("Create private Atom") : tr("Start task")}<ArrowUp /></Button>
          </form>}
      </div>}
  </div>;
}
