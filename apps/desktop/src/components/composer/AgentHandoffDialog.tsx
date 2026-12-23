import { useEffect, useRef, useState } from "react";
import { ArrowRight, FolderOpen, MessageSquareText } from "lucide-react";
import AgentIcon from "@/components/AgentIcon";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SelectField } from "@/components/ui/select-field";
import { useAgentAvailability } from "@/hooks/useAgentAvailability";
import { useEnabledAgents } from "@/hooks/useEnabledAgents";
import { acpLabel, isAcp } from "@/lib/acpAgents";
import { handoffPreview, type AgentHandoffChoice } from "@/lib/agentHandoff";
import { similar, useSessionDerived } from "@/lib/sessionStore";
import { displayPath, invoke, type ServerId } from "@/lib/transport";
import type { Harness, Model, ModelId, SessionIndexItem } from "@/types/events";

const CONTINUE_PROMPT = "Continue the interrupted work. Check the current files and any completed actions before repeating them.";

export default function AgentHandoffDialog({ session, server, reason, recovery, onClose, onContinue }: {
  session: SessionIndexItem;
  server: ServerId;
  reason: string;
  recovery: boolean;
  onClose: () => void;
  onContinue: (choice: AgentHandoffChoice) => Promise<void>;
}) {
  const enabled = useEnabledAgents(server);
  const availability = useAgentAvailability(server);
  const [destination, setDestination] = useState<Harness | null>(null);
  const [model, setModel] = useState<ModelId>("");
  const [modelList, setModelList] = useState<{ harness: Harness; models: Model[]; error?: string } | null>(null);
  const [modelAttempt, setModelAttempt] = useState(0);
  const [review, setReview] = useState(false);
  const [instruction, setInstruction] = useState(CONTINUE_PROMPT);
  const [failure, setFailure] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  const preview = useSessionDerived(session.sessionId, handoffPreview, similar);

  useEffect(() => {
    if (!destination || isAcp(destination)) return;
    let current = true;
    invoke<Model[]>("list_models", { harness: destination }, server).then(
      models => { if (current) setModelList({ harness: destination, models }); },
      error => { if (current) setModelList({ harness: destination, models: [], error: String(error) }); },
    );
    return () => { current = false; };
  }, [destination, server, modelAttempt]);

  const label = (harness: Harness) => availability?.find(agent => agent.harness === harness)?.label
    ?? (harness === "claude_code" ? "Claude Code" : harness === "codex" ? "Codex" : isAcp(harness) ? acpLabel(harness, server) : harness);
  const alternatives = enabled.filter(harness => harness !== session.harness).map(harness => {
    const agent = availability?.find(item => item.harness === harness);
    return { value: harness, label: label(harness), disabled: agent?.available === false, description: agent?.available === false ? agent.reason : undefined };
  });
  const selected = alternatives.find(option => option.value === destination && !option.disabled);
  const models = destination && modelList?.harness === destination ? modelList : null;
  const loading = !!destination && !isAcp(destination) && !models;
  const canReview = !!selected && !loading && !models?.error;
  const modelLabel = models?.models.find(item => item.id === model)?.label ?? "Saved model";

  const choose = (harness: Harness) => {
    setDestination(harness);
    setModel("");
    setModelList(null);
    setFailure(null);
  };

  const submit = async () => {
    if (inFlight.current || !selected || !canReview || (!recovery && !instruction.trim())) return;
    inFlight.current = true;
    setSending(true);
    setFailure(null);
    try {
      await onContinue({ harness: selected.value, model: model || undefined, instruction: instruction.trim() });
      onClose();
    } catch (error) {
      setFailure(String(error));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  return <Dialog open onOpenChange={open => { if (!open && !inFlight.current) onClose(); }}>
    <DialogContent className="w-[calc(100vw-2rem)] max-w-lg max-h-[85vh] overflow-y-auto" dismissible={!sending} showClose={!sending}>
      <DialogHeader>
        <DialogTitle>Continue with another agent</DialogTitle>
        <DialogDescription>Switch agents in this conversation and continue the task.</DialogDescription>
      </DialogHeader>

      <div className="flex items-center gap-2 rounded-lg bg-muted/40 p-3 text-ui">
        <div className="min-w-0 flex-1">
          <div className="text-xs text-muted-foreground">From</div>
          <div className="flex items-center gap-1.5 truncate font-medium"><AgentIcon harness={session.harness} server={server} brand className="size-3.5" />{label(session.harness)}</div>
        </div>
        <ArrowRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div className="text-xs text-muted-foreground">To</div>
          <div className="flex items-center gap-1.5 truncate font-medium">{selected ? <><AgentIcon harness={selected.value} server={server} brand className="size-3.5" />{selected.label}</> : <span className="text-muted-foreground">Choose an agent</span>}</div>
          {review && selected && <p className="truncate text-xs text-muted-foreground">{isAcp(selected.value) ? "Configured model" : modelLabel}</p>}
        </div>
      </div>

      {!review ? <div className="space-y-3 text-ui">
        <div className="space-y-1.5">
          <p className="font-medium">Destination agent</p>
          <SelectField label="Destination agent" value={destination} options={alternatives} onChange={choose}
            className="w-full" renderIcon={harness => <AgentIcon harness={harness} server={server} brand className="size-3.5" />} />
          {!alternatives.some(option => !option.disabled) && <p className="text-muted-foreground">No other enabled agent is available on this machine.</p>}
        </div>
        {selected && <div className="space-y-1.5">
          <p className="font-medium">Model</p>
          {isAcp(selected.value) ? <p className="text-muted-foreground">Uses this agent's configured model.</p> : <SelectField
            label="Destination model" value={model} options={[{ value: "", label: "Use saved model" }, ...(models?.models ?? []).map(item => ({ value: item.id, label: item.label }))]}
            onChange={setModel} disabled={loading || !!models?.error} className="w-full" />}
          {loading && <p role="status" className="text-muted-foreground">Loading models…</p>}
          {models?.error && <div role="alert" className="text-destructive">
            <p>{models.error}</p>
            <Button type="button" size="sm" variant="ghost" onClick={() => { setModelList(null); setModelAttempt(value => value + 1); }}>Retry models</Button>
          </div>}
        </div>}
      </div> : <div className="space-y-3 text-ui">
        <div className="space-y-1">
          <p className="font-medium">Context carried forward</p>
          <p className="text-muted-foreground">{reason}</p>
          <div className="flex items-start gap-2 rounded-lg border border-border/60 px-3 py-2">
            <FolderOpen aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0"><p className="font-medium">Working directory</p><p className="break-all text-muted-foreground">{displayPath(session.cwd)}</p><p className="text-xs text-muted-foreground">Current files stay in place, including local changes.</p></div>
          </div>
          <div className="flex items-start gap-2 rounded-lg border border-border/60 px-3 py-2">
            <MessageSquareText aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1"><p className="font-medium">Conversation history</p><p className="text-muted-foreground">Recent user and agent messages accompany the next turn. Tool output and attachments stay in the conversation.</p>
              {preview.length > 0 && <details className="mt-2">
                <summary className="cursor-pointer text-muted-foreground">Preview recent messages</summary>
                <div className="mt-2 max-h-40 space-y-2 overflow-y-auto rounded-md bg-muted/40 p-2">
                  {preview.map(message => <div key={message.id}><p className="text-xs font-medium">{message.role}</p><p className="whitespace-pre-wrap break-words text-muted-foreground">{message.text}</p></div>)}
                </div>
              </details>}
            </div>
          </div>
        </div>
        {recovery ? <p className="text-muted-foreground">Carbon will send its recovery prompt after switching agents.</p> : <label className="block space-y-1.5">
          <span className="font-medium">Next instruction</span>
          <textarea value={instruction} onChange={event => setInstruction(event.target.value)} rows={3} disabled={sending}
            className="block w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-ui focus-visible:outline-ring" />
        </label>}
      </div>}

      {failure && <p role="alert" className="break-words text-ui text-destructive">{failure}</p>}
      <div className="flex items-center justify-between gap-2">
        <Button type="button" variant="ghost" disabled={sending} onClick={() => review ? (setReview(false), setFailure(null)) : onClose()}>{review ? "Back" : "Cancel"}</Button>
        <Button type="button" disabled={!canReview || sending || (review && !recovery && !instruction.trim())}
          onClick={() => review ? void submit() : setReview(true)}>{sending ? "Continuing…" : review ? "Switch and continue" : "Review context"}</Button>
      </div>
    </DialogContent>
  </Dialog>;
}
