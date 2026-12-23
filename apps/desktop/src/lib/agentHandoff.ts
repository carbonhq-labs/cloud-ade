import { invoke, type ServerId } from "@/lib/transport";
import type { ApprovalPolicy, Harness, ModelId, RecoveryItem, SessionIndexItem } from "@/types/events";

export type AgentHandoffChoice = { harness: Harness; model?: ModelId };
export type AgentHandoffRequest = {
  source: SessionIndexItem;
  server: ServerId;
  mode: ApprovalPolicy;
  recoveryId?: string;
};

export const HANDOFF_PROMPT = "Continue the interrupted work. Check the current files and any completed actions before repeating them.";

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

  const session = await switchAgent(request.source, choice.harness, request.mode, choice.model);
  if (!session) throw new Error("The agent could not be switched. Try again.");
  let continuationError: string | null = null;
  try {
    if (request.recoveryId) {
      const delivery = await invoke<{ state: string; detail?: string }>("recover_work", { sessionId, id: request.recoveryId, action: "resume" }, request.server);
      if (["failed", "uncertain", "canceled"].includes(delivery.state)) throw new Error(delivery.detail ?? "Inspect the recovery details before retrying.");
    } else if (!await send(session, HANDOFF_PROMPT)) {
      throw new Error("Could not send the continuation.");
    }
  } catch (error) {
    // The native switch has landed; repeating it must not submit another turn.
    continuationError = String(error);
  }
  return { session, continuationError };
}
