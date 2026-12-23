import { beforeEach, describe, expect, it, vi } from "vitest";
import { continueAgentHandoff, handoffPreview, type AgentHandoffChoice, type AgentHandoffRequest } from "@/lib/agentHandoff";
import { invoke } from "@/lib/transport";
import type { AgentEvent, AgentEventPayload, RecoveryItem, SessionIndexItem } from "@/types/events";

vi.mock("@/lib/transport", () => ({ invoke: vi.fn() }));

const source = { sessionId: "source", harness: "claude_code", cwd: "/project", projectPath: "/project" } as SessionIndexItem;
const destination = { ...source, harness: "codex", model: "test-model" } as SessionIndexItem;
const request: AgentHandoffRequest = { source, server: "local", mode: "manual", reason: "Interrupted" };
const choice: AgentHandoffChoice = { harness: "codex", model: "test-model", instruction: "Continue the example task." };
const recovery: RecoveryItem = { id: "interruption", kind: "session", sessionId: "source", sessionExists: true,
  title: "Example", reason: "Interrupted", action: "resume", details: null };

beforeEach(() => vi.mocked(invoke).mockReset());

describe("continueAgentHandoff", () => {
  it("sends the reviewed instruction using the destination session's settings", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([]);
    const change = vi.fn().mockResolvedValue(destination);
    const send = vi.fn().mockResolvedValue(true);
    const result = await continueAgentHandoff(request, choice, change, send);
    expect(change).toHaveBeenCalledWith(source, "codex", "manual", "test-model");
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(destination, choice.instruction);
    expect(result).toEqual({ session: destination, continuationError: null });
  });

  it("uses the existing idempotent recovery instead of sending a second prompt", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([recovery]).mockResolvedValueOnce({ state: "submitted" });
    const change = vi.fn().mockResolvedValue(destination);
    const send = vi.fn();
    await continueAgentHandoff({ ...request, recoveryId: recovery.id }, choice, change, send);
    expect(invoke).toHaveBeenNthCalledWith(2, "recover_work", { sessionId: "source", id: recovery.id, action: "resume" }, "local");
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses an interruption whose delivery has become uncertain", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([{ ...recovery, action: "inspect" }]);
    const change = vi.fn();
    await expect(continueAgentHandoff({ ...request, recoveryId: recovery.id }, choice, change, vi.fn())).rejects.toThrow("Recovery has changed");
    expect(change).not.toHaveBeenCalled();
  });

  it("does not bypass a pending recovery through the login notice", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([recovery]);
    const change = vi.fn();
    await expect(continueAgentHandoff(request, choice, change, vi.fn())).rejects.toThrow("Recovery has changed");
    expect(change).not.toHaveBeenCalled();
  });

  it("retains the successful switch when the continuation cannot be submitted", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([recovery]).mockResolvedValueOnce({ state: "uncertain", detail: "Inspect delivery." });
    const change = vi.fn().mockResolvedValue(destination);
    const send = vi.fn();
    const result = await continueAgentHandoff({ ...request, recoveryId: recovery.id }, choice, change, send);
    expect(result.session).toBe(destination);
    expect(result.continuationError).toContain("Inspect delivery.");
    expect(change).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  });

  it("does not send if the destination failed to start", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([]);
    const change = vi.fn().mockRejectedValue(new Error("Agent unavailable"));
    const send = vi.fn();
    await expect(continueAgentHandoff(request, choice, change, send)).rejects.toThrow("Agent unavailable");
    expect(send).not.toHaveBeenCalled();
  });
});

describe("handoffPreview", () => {
  const event = (id: string, payload: AgentEventPayload) => ({ id, payload, subagent: null } as AgentEvent);
  const prompt = (id: string, text: string) => event(id, { type: "user_message", text } as AgentEventPayload);

  it("previews recent main-thread text without superseded messages or tool output", () => {
    const events = [prompt("old", "Obsolete request"), prompt("edited", "Current request"),
      event("output", { type: "tool_call_completed" } as AgentEventPayload),
      { ...event("child", { type: "assistant_text", text: "Child work", block: null }), subagent: { id: "child", label: null } },
      event("answer", { type: "assistant_text", text: "x".repeat(600), block: null }),
      event("edit-marker", { type: "turn_replayed", promptEventId: "old", replacementEventId: "edited" })];
    expect(handoffPreview(events)).toEqual([
      { id: "edited", role: "You", text: "Current request" },
      { id: "answer", role: "Agent", text: `${"x".repeat(500)}…` },
    ]);
  });
});
