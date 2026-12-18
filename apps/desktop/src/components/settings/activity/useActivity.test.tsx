// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useActivitySync } from "./useActivity";
import { hour } from "./data";

const { account, invoke, request } = vi.hoisted(() => ({
  account: {
    overview: { activityReport: true, user: { id: "me" } },
    w: { id: "one", plan: "plus", projects: [{ id: "p", repo: "studio/app" }], members: [{ id: "me" }] },
  },
  invoke: vi.fn(),
  request: vi.fn(),
}));
vi.mock("@/lib/transport", () => ({ invoke, LOCAL: "local" }));
vi.mock("@/lib/workspaceCloud", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/workspaceCloud")>(),
  nativeMac: true, useCloudAccount: () => account, request,
}));

function Sync() {
  useActivitySync();
  return null;
}

it("syncs automatically, discards a stale workspace and retries with the same device without exposing local names", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const at = Date.now();
  const bucket = Math.floor(at / hour);
  let resolve!: (pulls: unknown[]) => void;
  const pulls = new Promise<unknown[]>(done => { resolve = done; });
  invoke.mockImplementation(action => action === "activity_pulls" ? pulls : Promise.resolve({
    projects: [{ path: "/secret/app", name: "app", remote: "github.com/studio/app" }, { path: "/private", name: "Private" }],
    sessions: [
      { project: 0, branch: "topic", turns: [[at, 0]], feedback: [[at, "Conflicts"]] },
      { project: 1, branch: null, turns: [[at, 0]], feedback: [] },
    ],
  }));
  try {
    await act(async () => root.render(<Sync />));
    expect(invoke).toHaveBeenCalledWith("activity_pulls", { repo: "studio/app" }, "local");
    account.w = { ...account.w, id: "two" };
    await act(async () => root.render(<Sync />));
    await act(async () => resolve([{ headRefName: "topic", number: 42, createdAt: new Date(at - hour).toISOString() }]));
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith("syncActivity", {
      workspace: "two", device: expect.any(String),
      groups: [
        { project: "p", hours: [[bucket, 1, 0, 0, 0, 1]], pulls: [[42, at]] },
        { project: null, hours: [[bucket, 1, 0, 0, 0, 0]], pulls: [] },
      ],
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(600000); });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1]).toEqual(request.mock.calls[0]);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
