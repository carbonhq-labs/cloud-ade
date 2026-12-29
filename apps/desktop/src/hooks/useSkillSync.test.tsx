// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { pendingSkillSync, useSkillSync, useSkillSyncStatus } from "./useSkillSync";

const backend = vi.hoisted(() => ({
  servers: [
    { id: "personal", url: "wss://my-server", name: "Desktop", status: "disconnected" },
    { id: "cloud-123", url: "cloud://123", name: "Boat", status: "connected" },
  ],
  invoke: vi.fn(),
  request: vi.fn(),
}));
vi.mock("@/lib/servers", () => ({ useServers: () => backend.servers, remoteServers: () => backend.servers }));
vi.mock("@/lib/transport", () => ({ invoke: backend.invoke, LOCAL: "local" }));
vi.mock("@/lib/workspaceCloud", () => ({
  request: backend.request,
  useCloudAccount: () => ({ overview: { skillSync: true, user: { id: "me" }, workspaces: [{ id: "private", plan: "plus" }] } }),
}));

it("syncs on reconnect, excludes standalone Boat and pauses the member library when switched off", async ({ onTestFinished }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(window, { __TAURI_INTERNALS__: {} });
  const root = createRoot(document.createElement("div"));
  onTestFinished(async () => {
    await act(() => root.unmount());
    Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
    vi.unstubAllGlobals();
    localStorage.clear();
  });
  const key = "personal/.agents/skills/write";
  const versions = { [key]: "abc" };
  backend.request.mockImplementation(async path => path === "skills" ? { versions, blocked: [] } : { ticket: "ticket" });
  backend.invoke.mockImplementation(async (_, { request }, id) => {
    if (request.op === "read") return { version: "abc", data: "example" };
    return { versions: id === "local" ? versions : {}, blocked: [] };
  });
  let toggle: (value: boolean) => void;
  function App() {
    useSkillSync();
    toggle = useSkillSyncStatus().setEnabled;
    return null;
  }
  async function render() {
    await act(() => root.render(<App />));
    await act(() => pendingSkillSync());
  }
  await render();
  expect(backend.invoke.mock.calls.map(call => call[2])).toEqual(["local"]);
  backend.servers[0].status = "connected";
  await render();
  expect(backend.invoke).toHaveBeenCalledWith("skill_sync", { request: { op: "applyMany", changes: [
    { key, previous: null, value: { version: "abc", data: "example" } },
  ], partial: true } }, "personal");
  expect(backend.invoke.mock.calls.some(call => call[2] === "cloud-123")).toBe(false);
  backend.invoke.mockClear();
  await act(() => toggle(false));
  await act(() => pendingSkillSync());
  expect(backend.invoke).not.toHaveBeenCalled();
  expect(backend.request).toHaveBeenLastCalledWith("skills", {
    models: { op: "skills", owner: "me", workspace: "private", request: { op: "pause" } },
  }, "ticket");
  expect(localStorage.getItem("carbon.syncSkills")).toBe("false");
});
