// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { mcpSignedIn, useMcpLogin } from "@/hooks/useMcpLogin";
import type { LoginStatus } from "@/types/events";

const backend = vi.hoisted(() => ({ started: 0, answers: {} as Record<string, LoginStatus> }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: async () => {} }));
vi.mock("@/lib/transport", async original => ({
  ...await original<typeof import("@/lib/transport")>(),
  invoke: async (cmd: string, args: { id: string }) => cmd === "start_mcp_login"
    ? { id: String(++backend.started), url: "https://example.com" }
    : backend.answers[args.id] ?? { status: "waiting" },
}));

const target = { file: "carbon", project: null } as const;
let login: ReturnType<typeof useMcpLogin>;
let root: ReturnType<typeof createRoot>;
function Probe() {
  login = useMcpLogin();
  return null;
}
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(1000); });
const start = () => act(async () => { void login.signIn("a", target, "hubspot"); });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  root = createRoot(document.createElement("div"));
  act(() => root.render(<Probe />));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("starts again after a cancel, deaf to how the first attempt ends", async () => {
  await start();
  await tick();
  expect(login.states.a).toEqual({ pending: true, error: null });
  act(() => login.cancel("a"));
  expect(login.states.a).toBeUndefined();

  await start();
  backend.answers["1"] = { status: "failed", message: "Another sign-in started" };
  await tick();
  expect(login.states.a).toEqual({ pending: true, error: null });

  const heard = vi.fn();
  const off = mcpSignedIn.subscribe(heard);
  backend.answers["2"] = { status: "complete" };
  await tick();
  expect(login.states.a).toEqual({ pending: false, error: null });
  expect(heard).toHaveBeenCalledOnce();
  off();
});
