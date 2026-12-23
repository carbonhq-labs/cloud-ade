import { beforeEach, describe, expect, it, vi } from "vitest";
import { continueAgentHandoff, type AgentHandoffChoice, type AgentHandoffRequest } from "@/lib/agentHandoff";
import { invoke } from "@/lib/transport";
import type { RecoveryItem, SessionIndexItem } from "@/types/events";

vi.mock("@/lib/transport", () => ({ invoke: vi.fn() }));

const source = { sessionId: "source", harness: "claude_code", cwd: "/project", projectPath: "/project" } as SessionIndexItem;
const destination = { ...source, harness: "codex", model: "test-model" } as SessionIndexItem;
const request: AgentHandoffRequest = { source, server: "local", mode: "manual" };
const choice: AgentHandoffChoice = { harness: "codex", model: "test-model" };
const recovery: RecoveryItem = { id: "interruption", kind: "session", sessionId: "source", sessionExists: true,
  title: "Example", reason: "Interrupted", action: "resume", details: null };

beforeEach(() => vi.mocked(invoke).mockReset());

describe("continueAgentHandoff", () => {
  it("sends the default continuation using the destination session's settings", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([]);
    const change = vi.fn().mockResolvedValue(destination);
    const send = vi.fn().mockResolvedValue(true);
    const result = await continueAgentHandoff(request, choice, change, send);
    expect(change).toHaveBeenCalledWith(source, "codex", "manual", "test-model");
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(destination, "Continue the interrupted work. Check the current files and any completed actions before repeating them.");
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

  it("reports a failed default continuation without repeating the switch", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([]);
    const change = vi.fn().mockResolvedValue(destination);
    const send = vi.fn().mockResolvedValue(false);
    const result = await continueAgentHandoff(request, choice, change, send);
    expect(result.session).toBe(destination);
    expect(result.continuationError).toContain("Could not send the continuation.");
    expect(change).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
  });
});
