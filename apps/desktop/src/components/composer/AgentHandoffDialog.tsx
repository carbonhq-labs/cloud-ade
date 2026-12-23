import { useEffect, useRef, useState } from "react";
import { ArrowRight } from "lucide-react";
import AgentIcon from "@/components/AgentIcon";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SelectField } from "@/components/ui/select-field";
import { useAgentAvailability } from "@/hooks/useAgentAvailability";
import { useEnabledAgents } from "@/hooks/useEnabledAgents";
import { acpLabel, isAcp } from "@/lib/acpAgents";
import type { AgentHandoffChoice } from "@/lib/agentHandoff";
import { invoke, type ServerId } from "@/lib/transport";
import type { Harness, Model, ModelId, SessionIndexItem } from "@/types/events";

export default function AgentHandoffDialog({ session, server, onClose, onContinue }: {
  session: SessionIndexItem;
  server: ServerId;
  onClose: () => void;
  onContinue: (choice: AgentHandoffChoice) => Promise<void>;
}) {
  const enabled = useEnabledAgents(server);
  const availability = useAgentAvailability(server);
  const [destination, setDestination] = useState<Harness | null>(null);
  const [model, setModel] = useState<ModelId>("");
  const [modelList, setModelList] = useState<{ harness: Harness; models: Model[]; error?: string } | null>(null);
  const [modelAttempt, setModelAttempt] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);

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
  const canContinue = !!selected && !loading && !models?.error;
  const sourceLabel = label(session.harness);

  const choose = (harness: Harness) => {
    setDestination(harness);
    setModel("");
    setModelList(null);
    setFailure(null);
  };

  const submit = async () => {
    if (inFlight.current || !selected || !canContinue) return;
    inFlight.current = true;
    setSending(true);
    setFailure(null);
    try {
      await onContinue({ harness: selected.value, model: model || undefined });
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

      <div className="flex min-w-0 items-center gap-2 rounded-lg bg-muted/40 px-3 py-2 text-ui font-medium">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="sr-only">From</span>
          <AgentIcon harness={session.harness} server={server} brand className="size-3.5 shrink-0" />
          <span className="truncate" title={sourceLabel}>{sourceLabel}</span>
        </div>
        <ArrowRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5">
          <span className="sr-only">To</span>
          {selected ? <>
            <AgentIcon harness={selected.value} server={server} brand className="size-3.5 shrink-0" />
            <span className="truncate" title={selected.label}>{selected.label}</span>
          </> : <span className="truncate text-muted-foreground">Choose an agent</span>}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 text-ui">
        <div className="min-w-0 space-y-1.5 only:col-span-2">
          <p className="font-medium">Destination agent</p>
          <SelectField label="Destination agent" value={destination} disabled={sending} options={alternatives} onChange={choose}
            className="w-full [&>.truncate]:flex-1" renderIcon={harness => <AgentIcon harness={harness} server={server} brand className="size-3.5" />} />
          {!alternatives.some(option => !option.disabled) && <p className="text-muted-foreground">No other enabled agent is available on this machine.</p>}
        </div>
        {selected && <div className="min-w-0 space-y-1.5">
          <p className="font-medium">Model</p>
          {isAcp(selected.value) ? <p className="text-muted-foreground">Uses this agent's configured model.</p> : <SelectField
            label="Destination model" value={model} options={[{ value: "", label: "Use saved model" }, ...(models?.models ?? []).map(item => ({ value: item.id, label: item.label }))]}
            onChange={setModel} disabled={sending || loading || !!models?.error} className="w-full" />}
          {loading && <p role="status" className="text-muted-foreground">Loading models…</p>}
          {models?.error && <div role="alert" className="text-destructive">
            <p className="break-words">{models.error}</p>
            <Button type="button" size="sm" variant="ghost" onClick={() => { setModelList(null); setModelAttempt(value => value + 1); }}>Retry models</Button>
          </div>}
        </div>}
      </div>

      {failure && <p role="alert" className="break-words text-ui text-destructive">{failure}</p>}
      <div className="flex items-center justify-between gap-2">
        <Button type="button" variant="ghost" disabled={sending} onClick={onClose}>Cancel</Button>
        <Button type="button" disabled={!canContinue || sending} onClick={submit}>
          {sending ? "Continuing…" : "Switch and continue"}
        </Button>
      </div>
    </DialogContent>
  </Dialog>;
}
