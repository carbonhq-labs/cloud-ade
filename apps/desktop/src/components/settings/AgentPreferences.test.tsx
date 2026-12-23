// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSessions } from "@/hooks/useSessions";
import { useComposerTask } from "@/hooks/useComposerTask";
import * as cloud from "@/lib/workspaceCloud";
import * as flow from "@/components/cloud/PrivateWorkflow";
import { agentKey, cloudScope, firstPrompt, gitInstructions, orgKey, readAgentPreferences, startsDraft, PR_DEFAULTS } from "@/lib/agentPreferences";
import { noteSession, qualify } from "@/lib/transport";
import { useSessionShapes } from "@/lib/sessionStore";
import HandoffRow from "@/components/composer/HandoffRow";
import { TooltipProvider } from "@/components/ui/tooltip";
import AgentPreferences from "./AgentPreferences";

const project = { path: "/app", name: "App", space: null, color: null, icon: null, lastSelected: "", folders: [], pinned: false, remote: "github.com/sam/app" };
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

const open = (setting: string) => act(async () => document.querySelector<HTMLElement>(`[data-setting="${setting}"]`)!.click());
function write(label: string, value: string) {
  const field = document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)!;
  return act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function save(setting: string, label: string, value: string) {
  await open(setting);
  await write(label, value);
  await click("Save");
}

it("saves each file from its sheet and adds every file once to the first local message", async () => {
  const shared = vi.spyOn(cloud, "sharedInstructions").mockImplementation((user, remote) =>
    user === "sam" && remote === "github.com/sam/app" ? ["Write tests.", "Use the repo’s scripts."] : []);
  const request = vi.spyOn(cloud, "request").mockResolvedValue({ state: "succeeded", status: 200, result: {} });
  vi.spyOn(cloud, "loadOverview").mockResolvedValue({} as cloud.Overview);
  await act(() => root.render(<AgentPreferences section="instructions" projects={[project]} />));
  expect([...document.querySelectorAll("[data-setting]")].map(row => row.textContent)).toEqual([
    "StudioOrganizationEmpty", "sam/appProjectEmpty", "YouEvery projectEmpty", "You in AppOnly you, only hereEmpty",
    expect.stringContaining("Use your instructions in Cloud"),
  ]);
  await save("Personal instructions", "Your instructions", "Be concise.");
  await save("Your project instructions", "Your project instructions", "Use pnpm.");
  expect(document.body.textContent).toContain("Be concise.");
  await save("Project instructions", "Project instructions", "Use the repo’s scripts.");
  expect(request).toHaveBeenCalledWith("workflows/submit", expect.objectContaining({
    workspace: "studio", action: "instructions", data: { text: "Use the repo’s scripts.", project: "app" } }));
  expect(firstPrompt("Hi", "lee", "local:/app")).toBe("Hi");
  expect(firstPrompt("/review", "sam", "local:/app", project.remote)).toBe("/review");
  expect(firstPrompt("Hi", "sam", "local:/other")).not.toContain("Use pnpm.");
  let app!: ReturnType<typeof useSessions>;
  function Composer() { app = useSessions(); return null; }
  await act(() => root.render(<Composer />));
  await act(() => app.handleSelectProject(project.path));
  await act(async () => { await app.handleSendMsg("Hello"); });
  await act(async () => { await app.handleSendMsg("Again"); });
  expect(sends[0].prompt).toBe("Hello\n\n---\nMy Carbon instructions\nWrite tests.\n\nUse the repo’s scripts.\n\nBe concise.\n\nUse pnpm.");
  expect(sends[1].prompt).toBe("Again");
  expect(shared).toHaveBeenCalledWith("sam", "github.com/sam/app");
});

it("shows shared files read-only to members who may not change them", async () => {
  const { w, overview } = cloud.useCloudAccount(true);
  vi.spyOn(cloud, "useCloudAccount").mockReturnValue({ w: { ...w!, owner: false, admin: false,
    instructions: "Write tests.", projects: w!.projects.map(p => ({ ...p, creator: "lee" })) }, overview, ready: true, hasSession: true, signup: null, plan: undefined });
  await act(() => root.render(<AgentPreferences section="instructions" projects={[project]} />));
  expect(document.querySelector('[data-setting="Organization instructions"]')?.textContent).toContain("Write tests.");
  await open("Organization instructions");
  expect(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Organization instructions"]')!.readOnly).toBe(true);
  expect(document.body.textContent).toContain("Only the owner and admins can change these.");
  expect([...document.querySelectorAll("button")].some(b => b.textContent === "Save")).toBe(false);
  expect(cloud.linkedProject(w!, "github.com/SAM/app")?.id).toBe("app");
  expect(cloud.linkedProject(w!, "gitlab.com/sam/app")).toBeUndefined();
});

it("keeps workspace and project files out of Cloud prompts, which the server adds", async () => {
  vi.spyOn(cloud, "sharedInstructions").mockReturnValue(["Write tests.", "Use pnpm."]);
  await act(() => root.render(<AgentPreferences section="instructions" />));
  await save("Personal instructions", "Your instructions", "Device only.");
  await save("Your project instructions", "Your project instructions", "Check tests.");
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

it("keeps first messages clean until Git settings are chosen, then follows the workspace's defaults", async () => {
  expect(firstPrompt("Hi", "sam", "local:/app", null, "s1")).toBe("Hi");
  localStorage.setItem(orgKey("sam"), JSON.stringify({ pull: "draft", ci: false, human: false, conflict: false }));
  const prompt = firstPrompt("Hi", "sam", "local:/app", null, "0193f2a4-7b1c");
  expect(prompt).toContain("Open pull requests as drafts");
  expect(prompt).toContain("[Open in Carbon](https://carbonhq.sh/open/session/0193f2a4-7b1c)");
  expect(prompt).not.toContain("carbon pr watch");
  localStorage.setItem(agentKey("sam"), JSON.stringify({ git: true, author: "carbon", pr: { human: true, openLink: false } }));
  const own = firstPrompt("Hi", "sam", "local:/app", null, "s1");
  expect(own).toContain("Author commits as Carbon <agent@carbonhq.sh>");
  expect(own).toContain("carbon pr watch");
  expect(own).not.toContain("Open in Carbon");
  expect(firstPrompt("Hi", "sam", cloudScope("studio", "app"))).toBe("Hi");
  // An older save's "default" pick carries no choice.
  localStorage.removeItem(orgKey("sam"));
  localStorage.setItem(agentKey("sam"), JSON.stringify({ author: "default", pull: "default" }));
  expect(firstPrompt("Hi", "sam", "local:/app")).toBe("Hi");
  expect(gitInstructions(readAgentPreferences("sam"))).toBe("");
  localStorage.setItem(agentKey("sam"), JSON.stringify({ author: "coauthor" }));
  expect(gitInstructions(readAgentPreferences("sam"), { commitOnly: true })).toContain("Co-authored-by: Carbon");
});

it("saves the defaults as shown and says threads don’t follow them until then", async () => {
  await act(() => root.render(<AgentPreferences section="git" />));
  expect(document.body.textContent).toContain("Threads don’t follow these yet");
  await click("Save changes");
  expect(readAgentPreferences("sam").git).toBe(true);
  expect(document.body.textContent).not.toContain("Threads don’t follow these yet");
  expect(button("Save changes").disabled).toBe(true);
});

it("gives another server's thread the Git settings alone, and a Cloud one nothing without the opt-in", () => {
  vi.spyOn(cloud, "sharedInstructions").mockReturnValue(["Write tests."]);
  const prefs = { git: true, author: "carbon-coauthor", prefix: "team", personal: "Be concise.", cloud: false };
  localStorage.setItem(agentKey("sam"), JSON.stringify(prefs));
  const prompt = firstPrompt("Hi", "sam", "server:box:/app", null, "s1");
  expect(prompt).toContain("team/");
  expect(prompt).toContain("only co-author trailer");
  expect(prompt).toContain("carbon pr watch");
  expect(prompt).not.toMatch(/Be concise|Write tests/);
  expect(firstPrompt("Hi", "sam", "cloud:/home/user/app")).toBe("Hi");
});

it("sends each machine's first message with only the instructions it may have", async () => {
  vi.spyOn(cloud, "sharedInstructions").mockReturnValue(["Write tests."]);
  const prefs = { git: true, prefix: "team", personal: "Be concise.", cloud: false };
  const save = (patch = {}) => localStorage.setItem(agentKey("sam"), JSON.stringify({ ...prefs, ...patch }));
  save();
  let app!: ReturnType<typeof useSessions>;
  let shapes!: ReturnType<typeof useSessionShapes>;
  function Composer() { app = useSessions(); shapes = useSessionShapes(); return null; }
  await act(() => root.render(<Composer />));
  const first = async (id: string, server: string) => {
    const pick = { harness: "claude_code", modelId: null, effort: null, fast: false, permissionMode: "auto",
      projectPath: qualify("/app", server), branch: null, useWorktree: false } as never;
    await act(async () => { await app.handleSendMsg("Draw", [], null, { id, isNew: true, pick }); });
    return sends.at(-1)!.prompt as string;
  };
  const remote = await first("remote-1", "box");
  expect(remote).toContain("team/");
  expect(remote).not.toMatch(/Be concise|Write tests/);
  expect(shapes.find(s => s.sessionId === "remote-1")!.title).toBe("Draw");
  expect(await first("cloud-1", "cloud-a")).toBe("Draw");
  save({ cloud: true });
  const allowed = await first("cloud-2", "cloud-a");
  expect(allowed).toMatch(/Be concise[^]*team\//);
  expect(allowed).not.toContain("Write tests");
});

it("keeps Git settings out of a Cloud machine's Commit button without the opt-in", async () => {
  localStorage.setItem(agentKey("sam"), JSON.stringify({ git: true, sign: true, email: "sam@work.com" }));
  noteSession("on-cloud", "cloud-a");
  const onSend = vi.fn();
  const row = (id: string) => act(() => root.render(<HandoffRow sessionId={id} onSend={onSend} actions={[
    { id: "commit", label: "Commit", builtin: "commit", prompt: "commit your changes" }]} />));
  await row("on-cloud");
  await click("Commit");
  expect(onSend).toHaveBeenLastCalledWith("commit your changes");
  await row("here");
  await click("Commit");
  expect(onSend.mock.lastCall![0]).toContain("sam@work.com");
});

it("sends the Git settings with a canvas's first message and not its second", async () => {
  localStorage.setItem(agentKey("sam"), JSON.stringify({ git: true, prefix: "team" }));
  let app!: ReturnType<typeof useSessions>;
  function Composer() { app = useSessions(); return null; }
  await act(() => root.render(<Composer />));
  const pick = { harness: "claude_code", modelId: null, effort: null, fast: false, permissionMode: "auto",
    projectPath: "/app", branch: null, useWorktree: false } as never;
  await act(async () => { await app.handleSendMsg("Draw", [], null, { id: "canvas-1", isNew: true, pick }); });
  await act(async () => { await app.handleSendMsg("More", [], null, { id: "canvas-1", isNew: false, pick }); });
  expect(sends[0].prompt).toContain("team/");
  expect(sends[1].prompt).toBe("More");
});

it("starts a Cloud pull request as a draft until the reader or their workspace picked ready", () => {
  const own = (saved: object) => {
    localStorage.setItem(agentKey("sam"), JSON.stringify(saved));
    return readAgentPreferences("sam");
  };
  expect(startsDraft(own({}), null)).toBe(true);
  expect(startsDraft(own({ git: true, prefix: "team", pr: { ci: false } }), null)).toBe(true);
  expect(startsDraft(own({ author: "me", pull: "default" }), null)).toBe(true);
  expect(startsDraft(own({ git: true, pr: { pull: "ready" } }), null)).toBe(false);
  expect(startsDraft(own({}), PR_DEFAULTS)).toBe(false);
  expect(startsDraft(own({}), { ...PR_DEFAULTS, pull: "draft" })).toBe(true);
  expect(startsDraft(own({ git: true, pr: { pull: "ready" } }), { ...PR_DEFAULTS, pull: "draft" })).toBe(false);
});

it("saves Org defaults to the workspace through the hosted worker and shows them inherited on the You tab", async () => {
  const w = cloud.useCloudAccount(true).w!;
  Object.assign(w, { admin: true, git: { pull: "ready", openLink: true, human: true, ci: true, conflict: true, conflictMaxDays: 3, bots: false, botList: [], saved: true } });
  const request = vi.spyOn(cloud, "request").mockResolvedValue(undefined);
  const queued = vi.spyOn(flow, "readWorkflow").mockResolvedValue({});
  vi.spyOn(cloud, "loadOverview").mockResolvedValue(undefined as never);
  await act(() => root.render(<AgentPreferences section="git" />));
  expect(document.body.textContent).toContain("Commit author");
  expect(document.querySelector('[data-setting="Human feedback"]')!.textContent).toContain("ReactOrg");
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(t => t.textContent === "Org")!.click());
  expect(document.body.textContent).not.toContain("Commit author");
  await fill("conflict-max-age", "7");
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Add bot"]')!.click());
  const name = document.querySelector<HTMLInputElement>('[aria-label="Bot name"]')!;
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "CodeRabbitAI[bot]");
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Add");
  await click("Save changes");
  expect(request).not.toHaveBeenCalledWith("gitDefaults", expect.anything());
  expect(queued).toHaveBeenCalledExactlyOnceWith("studio", "gitDefaults", { settings: expect.objectContaining({
    conflictMaxDays: 7, botList: ["coderabbitai"] }) }, expect.any(Function));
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
  for (const text of ["Generate pull request guides", "PR filters", "Ignore paths", "Custom instructions"]) {
    expect(document.body.textContent).toContain(text);
  }
});
