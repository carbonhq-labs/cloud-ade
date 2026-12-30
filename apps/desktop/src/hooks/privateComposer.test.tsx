// @vitest-environment happy-dom
import { ComposerProjectSetup } from "@/components/composer/ComposerProjectSetup";
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import * as cloud from "@/lib/workspaceCloud";
import { useComposerTask } from "./useComposerTask";

it("offers a Cloud start only once Cloud is picked and everything it needs is there", async ({ onTestFinished }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(() => root.unmount());
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const w = { id: "team", owner: true, plan: "plus", projects: [
    { id: "repo", repo: "sam/app", creator: "sam", branch: "main", setupVersion: 3, audience: "private" },
  ], machines: [] } as unknown as cloud.Workspace;
  const overview = { hosted: { setup: true }, privateTasks: true, macLogins: true, compute: false,
    user: { id: "sam" }, workspaces: [w], plans: [{ id: "plus" }],
    versions: { github: "git", chatgpt: "sub", anthropic: "api" },
    sizes: [{ id: "small", weight: 1, cpu: 1, ram: 4, plan: "plus" }] } as cloud.Overview;
  vi.spyOn(cloud, "useCloudAccount").mockReturnValue({ w, overview, ready: false, plan: overview.plans[0], hasSession: true, signup: null });
  const request = vi.spyOn(cloud, "request");
  const start = () => task.cloudStart?.("Check", { model: "gpt-6-astra", effort: "high" });
  let task!: ReturnType<typeof useComposerTask>;
  function Composer({ harness }: { harness: string }) {
    task = useComposerTask({ projects: [], path: null, local: true, update: vi.fn(), error: vi.fn(), harness, branches: null });
    return null;
  }
  await act(() => root.render(<Composer harness="codex" />));
  await act(() => task.destination.select(true));
  expect(task.destination.active).toBe(true);
  expect(task.destination.cloudReady).toBe(true);
  expect(task.held).toMatch(/unavailable/);
  expect(start()).toBeNull();
  overview.sizes[0].available = true;
  overview.privateModels = true;
  await act(() => task.destination.repositories!.onChange!("sam/app", "release"));
  expect(task.held).toMatch(/needs an update/);
  expect(start()).toBeNull();
  await act(() => task.destination.repositories!.onChange!("sam/app", "main"));
  expect(task.held).toBeNull();
  overview.privateCheckouts = true;
  w.projects.push({ ...w.projects[0], id: "docs", repo: "sam/docs", branch: "trunk" });
  await act(() => root.render(<Composer harness="pi" />));
  expect(task.held).toMatch(/Settings → Models/);
  expect(start()).toBeNull();
  await act(() => root.render(<Composer harness="codex" />));
  await act(() => task.destination.repositories!.onChange!("sam/docs", "trunk"));
  await act(() => task.destination.repositories!.onChange!("sam/app", "release"));
  expect(task.destination.fixedBranch).toBe("release");
  expect(start()).toMatchObject({
    prompt: "Check", model: "gpt-6-astra", effort: "high",
    checkouts: [{ repo: "sam/app", branch: "release" }, { repo: "sam/docs", branch: "trunk" }],
    terms: { workspace: "team", project: "repo", repo: "sam/app", branch: "main", claude: null, body: { agent: "codex", size: "small",
      consent: { model: "sub", github: "git", setup: 3, weight: 1, branch: "main", copy: null } } },
  });
  overview.sizes.push({ id: "default", weight: 2, cpu: 2, ram: 8, plan: "plus", available: true });
  overview.workspaces[0].machineSize = "default";
  await act(() => root.render(<Composer harness="codex" />));
  expect(start()).toMatchObject({ terms: { body: { size: "default", consent: { weight: 2 } } } });
  await act(() => task.change({ size: "small" }));
  expect(start()).toMatchObject({ terms: { body: { size: "small", consent: { weight: 1 } } } });
  await act(() => task.change({ size: "default" }));
  overview.sizes[1].available = false;
  await act(() => root.render(<Composer harness="codex" />));
  expect(task.held).toMatch(/Choose another/);
  expect(start()).toBeNull();
  expect(host.textContent).toBe("");
  expect(request).not.toHaveBeenCalled();
});

it("sets up the selected checkout inline, preserves the draft and never starts compute", async ({ onTestFinished }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(() => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const w = { id: "team", owner: true, plan: "plus", projects: [
    { id: "other", repo: "sam/other", creator: "sam", branch: "main", audience: "private" },
  ], machines: [] } as unknown as cloud.Workspace;
  const overview = { hosted: { setup: true }, privateTasks: true, macLogins: true, compute: false,
    user: { id: "sam" }, workspaces: [w], plans: [{ id: "plus" }], versions: { github: "git" }, sizes: [] } as unknown as cloud.Overview;
  vi.spyOn(cloud, "useCloudAccount").mockReturnValue({ w, overview, ready: false, plan: overview.plans[0], hasSession: true, signup: null });
  const navigation = vi.spyOn(cloud.openCloudSettings, "emit");
  const allowed = vi.spyOn(cloud, "canProvision").mockReturnValue(true);
  vi.spyOn(cloud, "loadOverview").mockResolvedValue(overview);
  let resolve!: (value: object) => void;
  const request = vi.spyOn(cloud, "request").mockImplementation(() => new Promise(done => { resolve = done; }));
  let task!: ReturnType<typeof useComposerTask>;
  function Composer({ remote }: { remote: string }) {
    task = useComposerTask({ projects: [{ path: "/checkout", remote, name: "app" }] as Parameters<typeof useComposerTask>[0]["projects"],
      path: "/checkout", local: true, update: vi.fn(), error: vi.fn(), harness: "codex", branches: null });
    return <><textarea />{task.privateSetup && <ComposerProjectSetup key={task.privateSetup.repo} {...task.privateSetup} />}</>;
  }
  const render = (remote = "github.com/Sam/App") => act(() => root.render(<StrictMode><Composer remote={remote} /></StrictMode>));
  await render();
  host.querySelector("textarea")!.value = "Draft text";
  await act(() => task.destination.select(true));
  expect(host.textContent).toContain("Setting up Sam/App");
  expect(task.destination.configuring?.repo).toBe("Sam/App");
  expect(task.destination.active).toBe(true);
  expect(task.project).toBeUndefined();
  expect(request).toHaveBeenCalledExactlyOnceWith("onboarding/setup", { workspace: "team" });
  await act(() => task.privateSetup!.cancel());
  await act(() => resolve({ ticket: "cancelled" }));
  expect(request).toHaveBeenCalledTimes(1);
  await render("github.com/wrong/repo/extra");
  await act(() => task.destination.select(true));
  expect(host.textContent).toContain("GitHub remote");
  expect(request).toHaveBeenCalledTimes(1);
  await act(() => task.destination.select(false));
  await render();
  await act(() => task.destination.select(true));
  allowed.mockReturnValue(false);
  await act(() => resolve({ ticket: "stale" }));
  expect(request).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain("Setup changed");
  allowed.mockReturnValue(true);
  await act(() => host.querySelector("button")!.click());
  await act(() => resolve({ ticket: "current" }));
  expect(request).toHaveBeenLastCalledWith("provision", {
    repo: "Sam/App", branch: "", initialize: "", variables: {}, useAccounts: true,
  }, "current");
  await act(() => resolve({ id: "mine" }));
  expect(host.querySelector("button")!.textContent).toBe("Refresh");
  await act(() => host.querySelector("button")!.click());
  expect(request).toHaveBeenCalledTimes(4);
  w.projects.push({ ...w.projects[0], repo: "sam/app", id: "mine", branch: "trunk" });
  await render();
  expect(task.project?.id).toBe("mine");
  expect(task.destination.fixedBranch).toBe("trunk");
  expect(task.destination.configuring).toBeUndefined();
  expect(task.destination.cloudReady).toBe(true);
  await act(() => task.destination.repositories!.connect!("sam/second"));
  expect(task.destination.configuring?.repo).toBe("sam/second");
  await act(() => resolve({ ticket: "add" }));
  await act(() => resolve({ id: "second" }));
  w.projects.push({ ...w.projects[0], repo: "sam/second", id: "second", branch: "stable" });
  await render();
  expect(task.options.checkouts).toEqual([{ repo: "sam/app", branch: "trunk" }, { repo: "sam/second", branch: "stable" }]);
  expect(task.project?.id).toBe("mine");
  expect(host.querySelector("textarea")!.value).toBe("Draft text");
  expect(navigation).not.toHaveBeenCalled();

  overview.versions = {};
  await render("github.com/sam/third");
  await act(() => task.destination.select(false));
  await act(() => task.destination.select(true));
  await act(() => host.querySelector("button")!.click());
  expect(navigation).toHaveBeenCalledExactlyOnceWith("models");
  expect(request).toHaveBeenCalledTimes(6);
});
