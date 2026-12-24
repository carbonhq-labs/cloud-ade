// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { getSession, setSessions } from "@/lib/sessionStore";
import { noteSession, qualify } from "@/lib/transport";
import type { AgentEvent, SessionIndexItem } from "@/types/events";
import { useSessions } from "./useSessions";

vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...await original<typeof import("@tauri-apps/api/core")>(),
  invoke: (cmd: string, args: Request) => bridge(cmd, args),
}));

type Request = { server: string; cmd: string; args: Record<string, unknown> };
const bridge = vi.fn<(cmd: string, args: Request) => Promise<unknown>>();

async function setup(onTestFinished: import("vitest").TestContext["onTestFinished"]) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  onTestFinished(async () => {
    await act(async () => root.unmount());
    setSessions([]);
    vi.unstubAllGlobals();
  });
  const sessionId = crypto.randomUUID();
  const ts = new Date().toISOString();
  const item: SessionIndexItem = {
    sessionId, harness: "claude_code", model: "opus", permissionMode: "manual", fast: false,
    title: "hello", titleLocked: false, created: ts, modified: ts, effort: null, branch: null,
    worktreeName: null, worktreeRemoved: false, parentSessionId: null, forkFrom: null, threadId: null,
    pinned: false, hidden: false, aside: false, continueOff: false,
    cwd: "/project", projectPath: "/project", archived: false, status: "idle", issues: [],
  };
  const cwd = qualify(item.cwd, "remote");
  noteSession(sessionId, "remote");
  const events: AgentEvent[] = [{
    sessionId, harness: item.harness, id: "hello", seq: 0, ts, turnId: null, subagent: null,
    payload: { type: "assistant_text", text: "hello", block: null },
  }];
  setSessions([{ ...item, cwd, projectPath: cwd, events, olderBefore: null }]);
  const calls: Request[] = [];
  let finish!: () => void;
  bridge.mockImplementation(async (cmd, request) => {
    if (cmd !== "server_invoke") return [];
    calls.push(request);
    if (request.cmd === "switch_session_agent") {
      await new Promise<void>(resolve => { finish = resolve; });
      return { ...item, harness: "codex", model: "gpt56_sol", threadId: "new" };
    }
    return [];
  });
  let app!: ReturnType<typeof useSessions>;
  function Composer() {
    app = useSessions();
    return null;
  }
  await act(async () => root.render(<Composer />));
  await act(async () => { await app.handleSelectSessionIndexItem(sessionId); });
  return { current: () => app, item, sessionId, events, calls, cwd, finish: () => finish() };
}

it("switches on the conversation's machine immediately and keeps the loaded transcript", async ({ onTestFinished }) => {
  const { current, item, sessionId, events, calls, cwd, finish } = await setup(onTestFinished);
  await act(async () => current().setHarness("codex"));
  expect(current().switchingAgents[sessionId]).toBe("codex");
  expect(calls.filter(c => c.cmd === "switch_session_agent")).toMatchObject([{
    server: "remote", args: { sessionId, pick: { from: "claude_code", harness: "codex" } },
  }]);
  await act(async () => finish());
  expect(current().switchingAgents[sessionId]).toBeUndefined();
  expect(current().harness).toBe("codex");
  expect(current().modelId).toBe("gpt56_sol");
  expect(current().selectedSession).toMatchObject({ sessionId, cwd, harness: "codex", threadId: "new" });
  bridge.mockImplementation(async (cmd, request) => {
    if (cmd !== "server_invoke" || request.cmd !== "switch_session_agent") return [];
    return { ...item, ...(request.args.pick as object) };
  });
  await act(async () => current().setPermissionMode("auto"));
  await act(async () => current().setHarness("pi"));
  expect(current().permissionMode).toBe("bypassPermissions");
  await act(async () => current().setHarness("claude_code"));
  expect(current().permissionMode).toBe("auto");
  await act(async () => current().setPermissionMode("plan"));
  await act(async () => current().setHarness("codex"));
  expect(current().permissionMode).toBe("manual");
  expect(getSession(sessionId)?.events).toBe(events);
  expect(calls.some(c => c.cmd === "send_msg")).toBe(false);
});

it("hands off on the source server with the failure and permission mode in one request", async ({ onTestFinished }) => {
  const { current, events } = await setup(onTestFinished);
  const item = current().selectedSession!;
  const calls: Request[] = [];
  bridge.mockImplementation(async (cmd, request) => {
    if (cmd !== "server_invoke") return [];
    calls.push(request);
    if (request.cmd === "handoff_session_agent") return { ...item, ...(request.args.pick as object) };
    return [];
  });
  const reason = { kind: "login", id: "failure" } as const;
  const handoff = { reason, allowAccess: false };
  await expect(current().switchAgent(item, "pi", "manual", handoff)).rejects.toThrow("permissions");
  await expect(current().switchAgent(item, "fx", "plan", handoff)).rejects.toThrow("permissions");
  expect(calls).toHaveLength(0);
  await act(async () => { await current().switchAgent(item, "pi", "plan", handoff); });
  expect(calls.filter(c => c.cmd !== "list_models")).toMatchObject([{
    server: "remote", cmd: "handoff_session_agent", args: { sessionId: item.sessionId,
      continuation: { ...reason, mode: "plan", allowAccess: false },
      pick: { from: "claude_code", harness: "pi", permissionMode: "plan" } },
  }]);
  expect(getSession(item.sessionId)?.events).toBe(events);
});

it("does not fall back to a separate switch or send on an older server", async ({ onTestFinished }) => {
  const { current } = await setup(onTestFinished);
  const item = current().selectedSession!;
  const commands: string[] = [];
  bridge.mockImplementation(async (cmd, request) => {
    if (cmd !== "server_invoke") return [];
    commands.push(request.cmd);
    if (request.cmd === "handoff_session_agent") throw new Error("unknown command");
    return [];
  });
  await act(async () => {
    await expect(current().switchAgent(item, "codex", "plan", {
      reason: { kind: "interruption", id: "restart" }, allowAccess: false,
    })).rejects.toThrow("Update Carbon");
  });
  expect(commands).toEqual(["list_models", "handoff_session_agent"]);
  expect(current().switchingAgents[item.sessionId]).toBeUndefined();
});
