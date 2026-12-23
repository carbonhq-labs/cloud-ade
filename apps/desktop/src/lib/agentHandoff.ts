import { invoke, type ServerId } from "@/lib/transport";
import { activeMessageEvents } from "@/lib/messageEdit";
import type { AgentEvent, ApprovalPolicy, Harness, ModelId, RecoveryItem, SessionIndexItem } from "@/types/events";

export type AgentHandoffChoice = { harness: Harness; model?: ModelId; instruction: string };
export type AgentHandoffRequest = {
  source: SessionIndexItem;
  server: ServerId;
  mode: ApprovalPolicy;
  reason: string;
  recoveryId?: string;
};

/// A short preview of the visible dialogue; the server supplies its own bounded history on the next send.
export function handoffPreview(events: AgentEvent[]) {
  return activeMessageEvents(events).flatMap(event => {
    if (event.subagent) return [];
    const payload = event.payload;
    if (payload.type !== "user_message" && payload.type !== "assistant_text") return [];
    return [{ id: event.id, role: payload.type === "user_message" ? "You" : "Agent", text: payload.text }];
  }).slice(-4).map(message => ({
    ...message,
    text: message.text.length > 500 ? `${message.text.slice(0, 500)}…` : message.text,
  }));
}

/// A durable recovery is submitted through the recovery inbox, even when the agent changes.
export async function continueAgentHandoff(
  request: AgentHandoffRequest,
  choice: AgentHandoffChoice,
  switchAgent: (source: SessionIndexItem, harness: Harness, mode: ApprovalPolicy, model?: ModelId) => Promise<SessionIndexItem | undefined>,
  send: (session: SessionIndexItem, instruction: string) => Promise<boolean>,
) {
  const { sessionId } = request.source;
  const recovery = await invoke<RecoveryItem[]>("list_work_recovery", { sessionId }, request.server);
  const canContinue = request.recoveryId
    ? recovery.some(item => item.id === request.recoveryId && item.kind === "session" && item.action === "resume")
    : recovery.length === 0;
  if (!canContinue) throw new Error("Recovery has changed. Inspect the work recovery card before continuing.");
  if (!request.recoveryId && !choice.instruction.trim()) throw new Error("Enter a continuation instruction.");

  const session = await switchAgent(request.source, choice.harness, request.mode, choice.model);
  if (!session) throw new Error("The agent could not be switched. Try again.");
  let continuationError: string | null = null;
  try {
    if (request.recoveryId) {
      const delivery = await invoke<{ state: string; detail?: string }>("recover_work", { sessionId, id: request.recoveryId, action: "resume" }, request.server);
      if (["failed", "uncertain", "canceled"].includes(delivery.state)) throw new Error(delivery.detail ?? "Inspect the recovery details before retrying.");
    } else if (!await send(session, choice.instruction)) {
      throw new Error("Could not send the continuation.");
    }
  } catch (error) {
    // The native switch has landed; repeating it must not submit another turn.
    continuationError = String(error);
  }
  return { session, continuationError };
}
