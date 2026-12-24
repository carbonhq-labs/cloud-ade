// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@/lib/transport";
import { transferThread } from "@/lib/workspaceCloud";
import ImportSettings from "./ImportSettings";
import DevicesSettings from "./DevicesSettings";
import { groupSessions, startImport } from "@/lib/sessionImports";
import { syncThreads } from "@/lib/threadMoves";

vi.mock("@/lib/transport", () => ({ invoke: vi.fn(), LOCAL: "local" }));
vi.mock("@/lib/servers", () => ({useLocalServer: () => ({id:"local",status:"connected",on:true}),useServers: () => []}));
vi.mock("@/lib/workspaceCloud", () => ({
  localOnlyBuild: false,
  useCloudAccount: () => ({ overview:{user:{id:"me"}}, w:{id:"studio",plan:"plus",modelSettings:{routes:[{model:"model",pin:"route"}]}} }),
  transferScope: () => "scope", currentTransferScope: () => "scope", transferThread: vi.fn(),
}));
const button = (text: string) => [...document.querySelectorAll("button")].find(b => b.textContent?.startsWith(text))!;
const click = (el: HTMLElement) => act(async () => el.click());
let root: ReturnType<typeof createRoot>;
let allowed = false;
const project = { path:"/test",remote:"github.com/studio/editor",name:"Editor" };
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  allowed = false;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  vi.mocked(invoke).mockImplementation(async (cmd, input) => {
    const {allow} = (input ?? {}) as {allow?: boolean};
    switch(cmd) {
      case "session_import_access":
        if (allow !== undefined) allowed=allow;
        return allowed ? "2026-01-02T00:00:00Z" : null;
      case "session_sources":
        return [0,10].map(days => ({ id:String(days), cwd:"/test", repo:"studio/editor", date:Date.now()-days*86400000 }));
      case "list_projects": return [project];
      case "read_source_session": return JSON.stringify({type:"user",message:{role:"user",content:"Hello"}});
      case "local_machine_name": return "Test computer";
      case "list_session_index_items": return [{sessionId:"thread",projectPath:project.path,modified:new Date().toISOString(),status:"completed"}];
      case "managed_capture": return {title:"Ready"};
    }
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});
it("requires consent, preselects only recent sessions and imports after mapping",async () => {
  await act(async () => root.render(<ImportSettings />));
  expect(button("Claude Code").disabled).toBe(true);
  expect(invoke).toHaveBeenCalledTimes(1);
  await click(button("Allow"));
  await click(button("Claude Code"));
  const group = document.querySelector<HTMLInputElement>('input[aria-label="studio/editor"]')!;
  expect(group.indeterminate).toBe(true);
  expect(document.body.textContent).toContain("1 selected");
  await click(button("Next"));
  expect(document.body.textContent).toContain("Map projects");
  expect(transferThread).not.toHaveBeenCalled();
  vi.mocked(transferThread).mockResolvedValue({summary:"Brief"});
  await click([...document.querySelectorAll("button")].find(b => b.textContent === "Import")!);
  expect(transferThread).toHaveBeenCalledExactlyOnceWith("scope",expect.objectContaining({id:"0",method:"import",pin:"route"}), "2026-01-02T00:00:00Z");
  expect(invoke).toHaveBeenCalledWith("import_thread",expect.objectContaining({project:"/test",title:"Brief"}),"local");
  expect(document.body.textContent).toContain("1 of 1 session imported");
  await click(button("Close"));
  await click(button("Revoke"));
  expect(button("Codex").disabled).toBe(true);
});
it("only syncs opted-in private project threads and restores into a separate worktree",async () => {
  await act(async () => root.render(<DevicesSettings />));
  expect(document.body.textContent).toContain("Connected, this");
  const sync = () => syncThreads("scope",["studio/editor"],() => true);
  await sync();
  expect(transferThread).not.toHaveBeenCalled();
  await click(document.querySelector('[aria-label="Cloud checkpoints"]')!);
  await sync();
  expect(transferThread).toHaveBeenCalledWith("scope",expect.objectContaining({method:"save",repo:"studio/editor",id:"thread"}));
  await click(document.querySelector('[aria-label="Let Carbon move threads"]')!);
  vi.mocked(transferThread).mockResolvedValueOnce([{id:"cloud",version:"abc",repo:"studio/editor",from:"cloud"}])
    .mockResolvedValueOnce({repo:"studio/editor",checkpoint:{title:"Review"}});
  await sync();
  expect(invoke).toHaveBeenCalledWith("managed_restore",{cwd:"/test",checkpoint:{title:"From Cloud · Review"},inPlace:false},"local");
});

it("stops a batch when session access is revoked during an upload", async () => {
  allowed = true;
  const rows = ["first", "second"].map(id => ({
    id, cwd: "/test", repo: null, version: null, date: Date.now(), deleted: false,
  }));
  vi.mocked(transferThread).mockImplementation(async () => {
    allowed = false;
    return { summary: "First" };
  });
  await startImport("scope", "codex", groupSessions(rows, []), { "/test": "/test" }, "pin", "model");
  expect(transferThread).toHaveBeenCalledTimes(1);
  expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "read_source_session")).toHaveLength(1);
});
