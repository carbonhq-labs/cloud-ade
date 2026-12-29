// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useComposerTask } from "@/hooks/useComposerTask";
import { lastSelected } from "@/lib/projectMachines";
import { invoke } from "@/lib/transport";
import * as cloud from "@/lib/workspaceCloud";
import type { Project } from "@/types/events";
import ProjectSelector from "./ProjectSelector";

vi.hoisted(() => vi.stubEnv("VITE_CARBON_CLOUD_URL", "http://127.0.0.1:4719"));
vi.mock("@/lib/servers", () => ({ useServers: () => [], serverName: () => "This computer" }));
vi.mock("@/lib/transport", async (original) => ({ ...await original<typeof import("@/lib/transport")>(), invoke: vi.fn() }));

const local: Project = {
  name: "Local", path: "/app", folders: [], color: null, icon: null, pinned: false, space: null, lastSelected: "", remote: null,
};

async function renderPicker(onTestFinished: (cleanup: () => Promise<void>) => void, checkout = local) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(() => root.unmount());
    localStorage.clear();
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  const repo = { name: "App", repo: "sam/app", creator: "sam", audience: "private" };
  const w = { id: "team", owner: true, plan: "plus", projects: [
    { ...repo, id: "one" }, { ...repo, id: "two", repo: "sam/site" },
    { ...repo, id: "other", creator: "other" }, { ...repo, id: "shared", audience: "workspace" },
    { ...repo, id: "archived", archived: 1 },
  ] } as unknown as cloud.Workspace;
  const overview = { hosted: { setup: true }, privateTasks: true, macLogins: true, compute: false,
    user: { id: "sam" }, workspaces: [w], plans: [{ id: "plus" }], sizes: [], versions: { github: "git", chatgpt: "sub" } } as unknown as cloud.Overview;
  vi.spyOn(cloud, "useCloudAccount").mockReturnValue({ w, overview, ready: false, plan: overview.plans[0], hasSession: true, signup: null });
  let task!: ReturnType<typeof useComposerTask>;
  function Picker() {
    const [path, setPath] = useState<string | null>(null);
    const [projects, setProjects] = useState<Project[]>([checkout]);
    task = useComposerTask({ projects, path, local: true, update: vi.fn(), error: vi.fn(), branches: null, harness: "codex" });
    return <ProjectSelector projects={projects} value={path} managed={task.destination} onSelect={setPath}
      onAttached={(_, list) => { setProjects(list); setPath(lastSelected(list)?.path ?? null); }} />;
  }
  await act(() => root.render(<TooltipProvider><Picker /></TooltipProvider>));
  const click = async (label: string) => {
    const button = [...document.querySelectorAll("button")].find(b => b.getAttribute("aria-label") === label || b.textContent.includes(label));
    expect(button, label).toBeDefined();
    await act(async () => button!.click());
    // Radix restores focus on the next tick when a popover closes.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  };
  const search = () => document.querySelector<HTMLInputElement>('[aria-label="Search projects"]')!;
  const type = (query: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search(), query);
    search().dispatchEvent(new Event("input", { bubbles: true }));
  });
  const press = (key: string) => act(() => { search().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
  const rows = () => [...document.querySelectorAll('[role="option"]')];
  return { click, rows, type, press, search, overview, current: () => task };
}

it("shows one row for a checkout and its private Cloud project across machine switches", async ({ onTestFinished }) => {
  const { click, rows, type, press, current } = await renderPicker(onTestFinished,
    { ...local, name: "desktop", remote: "github.com/Sam/App" });
  await click("Choose project");
  expect(rows()).toHaveLength(2);
  await type("sam/app");
  expect(rows().map(r => r.textContent)).toEqual(["desktop"]);
  await press("Enter");
  await click("Run on, This computer");
  await click("Cloud");
  expect(current().options.project).toBe("one");
  await click("Project, desktop");
  expect(rows().map(r => r.getAttribute("aria-selected"))).toEqual(["true", "false"]);
  await press("Enter");
  expect(current().options.project).toBe("one");
  await click("Run on, Cloud");
  await click("This computer");
  expect(current().destination.active).toBe(false);
  await click("Project, desktop");
  expect(rows()[0].getAttribute("aria-selected")).toBe("true");
});

it("keeps the local row selected when restoring a Cloud-only draft of the same repo", async ({ onTestFinished }) => {
  const { click, rows, current } = await renderPicker(onTestFinished, { ...local, remote: "github.com/sam/app" });
  await act(() => current().destination.pick("one"));
  await click("Project, Local");
  expect(rows().map(r => r.getAttribute("aria-selected"))).toEqual(["true", "false"]);
});

it("searches and selects private Cloud projects with the keyboard and keeps Cloud when attaching a new repository", async ({ onTestFinished }) => {
  const { click, rows, type, press, search, current } = await renderPicker(onTestFinished);
  await click("Choose project");
  expect(rows()).toHaveLength(3);
  await press("ArrowUp");
  expect(search().getAttribute("aria-activedescendant")).toBe(rows()[2].id);
  await press("Enter");
  expect(current().destination.projectId).toBe("two");

  await click("Project, App");
  expect(rows().map(r => r.getAttribute("aria-selected"))).toEqual(["false", "false", "true"]);
  expect(document.querySelector('button[aria-pressed="false"]')?.textContent).toContain("Don't work in a project");
  await type("sam/app");
  expect(rows()).toHaveLength(1);
  expect(document.body.textContent).not.toContain("No projects found");
  await press("Enter");
  expect(current().destination.projectId).toBe("one");
  await click("Project, App");
  await click("Don't work in a project");
  expect(current().destination.active).toBe(false);

  await act(() => current().destination.select(true));
  await click("Choose project");
  await click("Don't work in a project");
  expect(current().destination.active).toBe(false);

  await act(() => current().destination.pick("one"));
  await click("Project, App");
  await type("  docs  ");
  expect(document.body.textContent).toContain("No projects found");
  const docs = { ...local, name: "docs", path: "/docs", remote: "github.com/sam/docs", lastSelected: "today" };
  vi.mocked(invoke).mockResolvedValueOnce([{ slug: "sam/docs", path: docs.path }]).mockResolvedValueOnce([local, docs]);
  await click("New project");
  await click("GitHub repository");
  expect(document.querySelector<HTMLInputElement>('[aria-label="Search repositories"]')?.value).toBe("docs");
  await click("sam/docs");
  await click("Continue");
  await click("Create docs");
  expect(current().destination.active).toBe(true);
  expect(current().options.project).toBeUndefined();
  expect(current().privateSetup).toMatchObject({ auto: true, repo: "sam/docs", path: docs.path });
});

it("uses the hosted worker's live sizes and blocks again when its lease ends", async ({ onTestFinished }) => {
  const { overview, current } = await renderPicker(onTestFinished);
  await act(() => current().destination.pick("one"));
  expect(current().held).toMatch(/machines are unavailable/);
  overview.sizes = [{ id: "small", cpu: 1, ram: 4, weight: 1, plan: "plus", available: true }];
  await act(() => current().change({ size: undefined }));
  expect(current().held).toBeNull();
  expect(current().cloudStart!("Hi", { model: "", effort: null })?.terms.body).toMatchObject({ size: "small" });
  overview.sizes[0].available = false;
  await act(() => current().change({ size: "small" }));
  expect(current().held).toMatch(/machines are unavailable/);
});
