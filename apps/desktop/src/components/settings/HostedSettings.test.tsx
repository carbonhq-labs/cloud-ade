// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useThreadView } from "@/hooks/useThreadView";
import { useComposerPrefs } from "@/hooks/useComposerPrefs";
import { invoke } from "@/lib/transport";
import { canProvision, loadOverview, request, useCloudAccount, type Overview } from "@/lib/workspaceCloud";
import ModelsSettings from "./ModelsSettings";
import ProjectsSettings from "./ProjectsSettings";
import ThreadsSettings from "./ThreadsSettings";

vi.mock("@/lib/transport", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/transport")>(), invoke: vi.fn(),
}));
vi.mock("@/lib/workspaceCloud", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/workspaceCloud")>(), canProvision: vi.fn(), useCloudAccount: vi.fn(),
  nativeMac: true, request: vi.fn(), loadOverview: vi.fn(),
}));

let root: ReturnType<typeof createRoot>;
let overview: Overview;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const project = { repo: "sam/app", branch: "main", id: "app", audience: "private", creator: "sam" };
  overview = {
    user: { id: "sam" }, hosted: { setup: true }, privateTasks: true, privateModels: true, macLogins: true,
    versions: { github: "git", chatgpt: "sub", anthropic: "api" },
    workspaces: [{ id: "one", name: "Studio", plan: "plus", owner: true, projects: [
      project, { ...project, id: "web", repo: "sam/web" }, { ...project, repo: "other/app", creator: "other" },
      { ...project, repo: "sam/shared", audience: "workspace" }, { ...project, repo: "sam/old", archived: 1 },
    ] }],
  } as unknown as Overview;
  vi.mocked(useCloudAccount).mockReturnValue({ overview, w: overview.workspaces[0], hasSession: true, ready: false, plan: undefined, signup: null });
  vi.mocked(canProvision).mockReturnValue(true);
  vi.mocked(loadOverview).mockResolvedValue(overview);
  vi.mocked(request).mockResolvedValue({ ticket: "ticket" });
});
afterEach(async () => {
  await act(() => root.unmount());
  document.body.replaceChildren();
  localStorage.clear();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

function button(label: string) {
  return Array.from(document.querySelectorAll("button")).find(b => b.textContent === label)!;
}

it("filters private projects by owner and search, then provisions a second repository with the saved account", async () => {
  await act(() => root.render(<ProjectsSettings />));
  expect(document.body.textContent).toContain("sam/web");
  expect(document.body.textContent).not.toMatch(/other\/app|sam\/shared|sam\/old/);
  const input = document.querySelector("input")!;
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "APP");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(document.body.textContent).toContain("sam/app");
  expect(document.body.textContent).not.toContain("sam/web");
  await act(() => button("New project").click());
  const repo = document.querySelector<HTMLInputElement>('[name="repo"]')!;
  repo.value = "sam/extra";
  await act(() => button("Create private project").click());
  expect(canProvision).toHaveBeenLastCalledWith(overview, "one", "sam/extra");
  expect(request).toHaveBeenLastCalledWith("provision", { repo: "sam/extra", useAccounts: true, branch: "", initialize: "", variables: {} }, "ticket");
  expect(document.body.textContent).toContain("sam/extra added");
});

it("stops if access changes while obtaining a setup ticket", async () => {
  vi.mocked(canProvision).mockReturnValueOnce(true).mockReturnValueOnce(false);
  await act(() => root.render(<ProjectsSettings projectSetup={{ projects: true, repo: "sam/extra", localPath: "/tmp/example" }} />));
  await act(() => button("Create private project").click());
  expect(request).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).toContain("Setup changed");
});

function ComposerReader() {
  const [prefs] = useComposerPrefs();
  return <output>{prefs.harness}</output>;
}

it("shows saved subscriptions and API keys and updates new composer defaults immediately", async () => {
  vi.mocked(invoke).mockResolvedValue([
    { id: "gpt6_astra", label: "Astra", efforts: ["high"] },
    { id: "unsupported", label: "Unavailable", efforts: [] },
  ]);
  await act(() => root.render(<><ModelsSettings /><ComposerReader /></>));
  expect(document.body.textContent).toContain("ChatGPT subscription");
  expect(document.body.textContent).toContain("Anthropic API key");
  const picker = document.querySelector<HTMLElement>('[aria-label="Default agent"]')!;
  await act(() => { picker.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
  const codex = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(el => el.textContent === "Codex")!;
  await act(() => codex.click());
  expect(document.querySelector("output")?.textContent).toBe("codex");
  expect(document.body.textContent).toContain("Astra");
  expect(document.body.textContent).not.toContain("Unavailable");
});

function SidebarReader() {
  return <output>{useThreadView().grouping.idleDays}</output>;
}

it("keeps unavailable title, archive and subagent controls disabled while composer controls still work", async () => {
  await act(() => root.render(<><ThreadsSettings /><SidebarReader /></>));
  for (const label of ["Regenerate the title when", "Archive idle threads", "Concurrent subagents", "Nested subagent depth"]) {
    expect(document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)?.disabled).toBe(true);
  }
  expect(document.querySelector<HTMLButtonElement>('[aria-label="Enter"]')?.disabled).toBe(false);
  expect(document.body.textContent).toContain("Quick actions");
  expect(document.querySelector("output")?.textContent).toBe("3");
  const picker = document.querySelector<HTMLElement>('[aria-label="Set aside idle threads"]')!;
  await act(() => { picker.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
  const week = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(el => el.textContent === "After 7 days")!;
  await act(() => week.click());
  expect(document.querySelector("output")?.textContent).toBe("7");
  expect(localStorage.getItem("carbon.threads.idleDays")).toBe("7");
  expect(request).not.toHaveBeenCalled();
});

it("shows new attachments, merges exact GitHub matches and keeps unrelated names distinct", async () => {
  const local = { path: "/work/app", name: "app", remote: "github.com/Sam/app", lastSelected: new Date().toISOString(),
    folders: [] as string[], color: null, icon: null, pinned: false, space: null };
  const actions = { onUpdate: vi.fn(), onAttached: vi.fn(), onRemove: vi.fn(), deleted: [], onRestore: vi.fn() };
  const show = (projects: typeof local[]) => act(async () => root.render(<ProjectsSettings projects={projects} actions={actions} />));
  await show([]);
  expect(document.querySelectorAll(".project-row:not(.project-deleted)")).toHaveLength(2);
  await show([local, { ...local, path: "/other/app", remote: "github.com/elsewhere/app" },
    { ...local, path: "/work/notes", name: "notes", remote: "" }]);
  const rows = [...document.querySelectorAll(".project-row:not(.project-deleted)")];
  expect(rows).toHaveLength(4);
  expect(rows.filter(row => row.textContent?.includes("sam/app"))).toHaveLength(1);
  expect(rows[0].textContent).toContain("just now");
  expect(document.body.textContent).toContain("elsewhere/app");
  expect(document.body.textContent).toContain("notesNo repositories");
  expect(document.body.textContent).toContain("Deleted 1");
  expect(document.querySelector(".project-deleted")?.textContent).toContain("old");
});
