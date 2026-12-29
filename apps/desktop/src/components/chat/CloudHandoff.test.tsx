// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { CloudTerms } from "@/lib/cloudThreads";

const calls = vi.hoisted(() => ({ invoke: vi.fn(), transferThread: vi.fn(), reserveCloudThread: vi.fn(), startCloudThread: vi.fn() }));
vi.mock("@/lib/transport", async original => ({ ...await original<object>(), invoke: calls.invoke }));
vi.mock("@/lib/workspaceCloud", async original => ({ ...await original<object>(), transferThread: calls.transferThread }));
vi.mock("@/lib/cloudThreads", async original => ({ ...await original<object>(), reserveCloudThread: calls.reserveCloudThread, startCloudThread: calls.startCloudThread }));

const { default: CloudHandoff } = await import("./CloudHandoff");
const { handingOff, moveToCloud, offerCloudHandoff, setCloudHandoff } = await import("@/lib/cloudHandoff");

const container = document.createElement("div");
let root = createRoot(container);
const show = () => act(() => root.render(<CloudHandoff sessionId="local" />));
afterEach(() => {
  act(() => { setCloudHandoff("local", null); root.unmount(); });
  root = createRoot(container);
});

it("says how the handoff is going, and offers one action when it stops", () => {
  show();
  expect(container.textContent).toBe("");
  act(() => setCloudHandoff("local", { stage: "saving" }));
  expect(container.textContent).toBe("Cloud handoffSaving your thread…");
  act(() => setCloudHandoff("local", { stage: "starting" }));
  expect(container.querySelector('[role="status"]')!.textContent).toBe("Starting the Cloud machine…");
  expect(container.querySelector("button")).toBeNull();
  expect(handingOff("local")).toBe(true);

  const retry = vi.fn();
  act(() => setCloudHandoff("local", { stage: "failed", text: "Push its commits, then try again.", act: retry }));
  expect(container.querySelector('[role="alert"]')!.textContent).toBe("Push its commits, then try again.");
  act(() => container.querySelector("button")!.click());
  expect(retry).toHaveBeenCalledOnce();
  expect(handingOff("local")).toBe(false);

  act(() => setCloudHandoff("local", { stage: "ready", act: vi.fn() }));
  expect(container.textContent).toBe("Cloud handoffCloud machine readyOpen");
});

it("offers Cloud without starting it, and never over a handoff that runs", () => {
  const start = vi.fn();
  show();
  let withdraw: (() => void) | undefined;
  act(() => { withdraw = offerCloudHandoff("local", start); });
  expect(container.querySelector("button")!.textContent).toBe("Continue in Cloud");
  expect(start).not.toHaveBeenCalled();
  act(() => setCloudHandoff("local", { stage: "saving" }));
  act(() => withdraw!());
  expect(container.textContent).toContain("Saving your thread…");
  expect(offerCloudHandoff("local", start)).toBeUndefined();
});

it("saves the thread, then starts its machine from that copy", async () => {
  const terms = { overview: { user: { id: "sam" } }, workspace: "team", repo: "Sam/App" } as CloudTerms;
  calls.invoke.mockResolvedValue({ head: "abc" });
  calls.transferThread.mockResolvedValue({ version: "v1" });
  await moveToCloud("local", "Fix  the login\nloop", "s2", terms);
  expect(calls.invoke).toHaveBeenCalledWith("managed_capture", { sessionId: "local", pushed: true }, "local");
  expect(calls.transferThread.mock.calls[0][1]).toEqual({ method: "save", id: "local", repo: "Sam/App", checkpoint: { head: "abc" } });
  const start = { terms, prompt: "Fix the login loop", source: { id: "local", version: "v1" } };
  expect(calls.reserveCloudThread).toHaveBeenCalledWith("s2", start);
  expect(calls.startCloudThread).toHaveBeenCalledWith("s2", start);

  calls.invoke.mockRejectedValue(new Error("Push this thread’s commits, then try again."));
  await expect(moveToCloud("local", "", "s3", terms)).rejects.toThrow("Push this thread’s commits");
  expect(calls.startCloudThread).toHaveBeenCalledOnce();
});
