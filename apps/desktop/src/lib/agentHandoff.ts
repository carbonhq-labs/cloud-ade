import { isAcp } from "@/lib/acpAgents";
import { honoursMode, inheritedMode } from "@/lib/permission";
import type { ServerId } from "@/lib/transport";
import type { ApprovalPolicy, ConfigOption, Harness, ModelId, SessionIndexItem } from "@/types/events";

export type HandoffReason = { kind: "login" | "interruption"; id: string };
export type AgentHandoffChoice = { harness: Harness; model?: ModelId; allowAccess: boolean };
export type AgentHandoffRequest = {
  source: SessionIndexItem;
  server: ServerId;
  mode: ApprovalPolicy;
  reason: HandoffReason;
};

/// The composer can have an unsent change. Respect the stricter of it and the saved session.
export function handoffMode(saved: ApprovalPolicy, composer: ApprovalPolicy) {
  const rank = { plan: 0, manual: 1, dontAsk: 2, auto: 3, bypassPermissions: 4 };
  return rank[saved] < rank[composer] ? saved : composer;
}

export function handoffAccess(harness: Harness, mode: ApprovalPolicy) {
  if (mode === "plan" && !honoursMode(harness, mode) && !inheritedMode(harness, mode)) {
    return { blocked: true, mode, confirmation: null };
  }
  if (isAcp(harness)) {
    return { blocked: false, mode: "manual" as const, confirmation: "Use this agent’s own permission settings." };
  }
  if (harness === "pi" && mode !== "plan" && mode !== "bypassPermissions") {
    return { blocked: false, mode: "bypassPermissions" as const, confirmation: "Allow pi to edit files and run commands without asking." };
  }
  const supported = honoursMode(harness, mode) || inheritedMode(harness, mode);
  return { blocked: false, mode: supported ? mode : "manual" as const, confirmation: null };
}

/// Apply the choice for this switch alone, without changing another composer's saved options.
export function handoffOptions(saved: Record<string, string>, options: ConfigOption[], model?: ModelId) {
  if (!model) return saved;
  const option = options.find(o => o.category === "model" && o.options.some(choice => choice.value === model));
  if (!option) throw new Error("This model is no longer available. Choose another model.");
  return { ...saved, [option.id]: model };
}
