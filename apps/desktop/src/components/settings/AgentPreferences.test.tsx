// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSessions } from "@/hooks/useSessions";
import { useComposerTask } from "@/hooks/useComposerTask";
import * as cloud from "@/lib/workspaceCloud";
import { agentKey, cloudScope, firstPrompt, readAgentPreferences } from "@/lib/agentPreferences";
import HandoffRow from "@/components/composer/HandoffRow";
import { TooltipProvider } from "@/components/ui/tooltip";
import AgentPreferences from "./AgentPreferences";

const project = { path: "/app", name: "App", space: null, color: null, icon: null, lastSelected: "", folders: [], pinned: false, remote: null };
const sends: Record<string, unknown>[] = [];
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...await original<typeof import("@tauri-apps/api/core")>(),
  invoke: async (cmd: string, request: { cmd: string; args: Record<string, unknown> }) => {
    if (cmd === "server_invoke" && request.cmd === "list_projects") return [project];
    if (cmd === "server_invoke" && request.cmd === "send_msg") {
      sends.push(request.args);
      return { snapshot: null, issues: [] };
    }
    return [];
  },
}));

let root: ReturnType<typeof createRoot>;
const button = (name: string) => [...document.querySelectorAll("button")].find(b => b.textContent === name)!;
const click = (name: string) => act(async () => button(name).click());
function fill(id: string, value: string) {
  const field = document.getElementById(id)!;
  return act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const repo = { id: "app", creator: "sam", audience: "private", branch: "main", repo: "sam/app" };
  const w = { id: "studio", name: "Studio", plan: "plus", owner: true, projects: [
    repo, { ...repo, id: "other", repo: "other/app", creator: "other" },
    { ...repo, id: "archived", repo: "sam/old", archived: 1 }, { ...repo, id: "team", repo: "sam/team", audience: "workspace" },
  ] } as unknown as cloud.Workspace;
  const overview = { hosted: { setup: true }, privateTasks: true, macLogins: true, workflows: true, privateModels: true,
    user: { id: "sam" }, workspaces: [w], plans: [{ id: "plus" }], connections: [], versions: {}, agents: {}, sizes: [{ id: "small", weight: 1, available: true }] } as unknown as cloud.Overview;
  vi.spyOn(cloud, "useCloudAccount").mockReturnValue({ w, overview, ready: true, plan: overview.plans[0], hasSession: true, signup: null });
});

afterEach(async () => {
  await act(() => root.unmount());
  document.body.replaceChildren();
  localStorage.clear();
  sends.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("previews and saves instructions for the chosen checkout and adds them once to the first local message", async () => {
  await act(() => root.render(<AgentPreferences section="instructions" projects={[project]} />));
  await fill("personal-instructions", "Be concise.");
  await fill("project-instructions", "Use pnpm.");
  expect(document.querySelector("pre")?.textContent).toBe("Be concise.\n\nUse pnpm.");
  expect(firstPrompt("Hi", "sam", "local:/app")).toBe("Hi");
  await click("Save changes");
  expect(firstPrompt("Hi", "lee", "local:/app")).toBe("Hi");
  expect(firstPrompt("/review", "sam", "local:/app")).toBe("/review");
  expect(firstPrompt("Hi", "sam", "local:/other")).not.toContain("Use pnpm.");
  expect(firstPrompt("Hi", "sam", cloudScope("studio", "app"))).toBe("Hi");
  let app!: ReturnType<typeof useSessions>;
  function Composer() { app = useSessions(); return null; }
  await act(() => root.render(<Composer />));
  await act(() => app.handleSelectProject(project.path));
  await act(async () => { await app.handleSendMsg("Hello"); });
  await act(async () => { await app.handleSendMsg("Again"); });
  expect(sends[0].prompt).toContain("Be concise.\n\nUse pnpm.");
  expect(sends[1].prompt).toBe("Again");
});

it("uses private project instructions in the selected workspace and normalizes the Codex model", async () => {
  await act(() => root.render(<AgentPreferences section="instructions" />));
  await fill("personal-instructions", "Device only.");
  await fill("project-instructions", "Check tests.");
  await click("Save changes");
  expect(firstPrompt("Hi", "sam", cloudScope("other", "app"))).toBe("Hi");
  const error = vi.fn();
  let task!: ReturnType<typeof useComposerTask>;
  function Composer() {
    task = useComposerTask({ projects: [], path: null, branches: null, local: true, update: vi.fn(), error, harness: "codex" });
    return null;
  }
  await act(() => root.render(<Composer />));
  await act(() => task.destination.pick("app"));
  const dispatch = vi.fn(async () => true);
  task.privateLaunch!.dispatch.current = dispatch;
  await act(async () => {
    expect(await task.sendCloud("x".repeat(16000), "codex", {})).toBe(false);
    expect(await task.sendCloud("Hi", "codex", { model: "gpt6_astra" })).toBe(true);
  });
  expect(error).toHaveBeenCalledWith(expect.stringContaining("16,000"));
  expect(dispatch).toHaveBeenCalledExactlyOnceWith("Hi\n\n---\nMy Carbon instructions\nCheck tests.", expect.objectContaining({ model: "gpt-6-astra" }));
});

it("checks branch prefixes and applies signed commits to built-in actions only", async () => {
  await act(() => root.render(<AgentPreferences section="git" />));
  await fill("branch-prefix", "../wrong");
  expect(button("Save changes").disabled).toBe(true);
  await fill("branch-prefix", "team");
  await act(() => document.getElementById("signed-commits")!.click());
  await click("Save changes");
  expect(readAgentPreferences("sam").sign).toBe(true);
  const onSend = vi.fn();
  await act(() => root.render(<HandoffRow actions={[
    { id: "pr", label: "Create PR", builtin: "pr", prompt: "create a PR" },
    { id: "custom", label: "Test", builtin: null, prompt: "Test" },
  ]} onSend={onSend} />));
  await click("Create PR");
  await click("Test");
  expect(onSend.mock.calls[0][0]).toContain("Sign commits");
  expect(onSend.mock.calls[0][0]).toContain("team/");
  expect(onSend.mock.calls[1][0]).toBe("Test");
  localStorage.setItem(agentKey("sam"), "null");
  expect(firstPrompt("Hi", "sam", "local:/app")).toBe("Hi");
});

it("lists every owned private repository through the private worker and keeps review runs out of agent configuration", async () => {
  const request = vi.spyOn(cloud, "request").mockResolvedValue({
    state: "succeeded", result: { mode: "manual", history: [], enabled: true, own: false, login: "sam-gh" },
  });
  await act(() => root.render(<TooltipProvider><AgentPreferences section="reviewRepositories" /></TooltipProvider>));
  expect(request).toHaveBeenCalledExactlyOnceWith("workflows/submit", expect.objectContaining({
    action: "reviewSettings", workspace: "studio", data: { project: "app" },
  }));
  expect(document.body.textContent).toContain("sam/app");
  expect(document.body.textContent).not.toMatch(/other\/app|sam\/old|sam\/team/);
  expect(document.body.textContent).toContain("Reviews skip pull requests sam-gh authors");
  expect(document.querySelector<HTMLButtonElement>('[aria-label="GitHub status for sam/app"]')!.disabled).toBe(true);
  await act(() => root.render(<TooltipProvider><AgentPreferences section="reviewAgent" /></TooltipProvider>));
  expect(document.body.textContent).not.toContain("Review history");
  expect(document.body.textContent).toContain("Review mode");
});
