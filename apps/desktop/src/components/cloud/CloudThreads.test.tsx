// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import type { ThreadView } from "@/hooks/useThreadView";
import * as cloud from "@/lib/workspaceCloud";
import { ThreadSearch } from "../workspace/ThreadSearch";
import { cloudThreads, CloudTaskRows } from "./CloudTaskChat";

vi.mock("@/components/settings/SettingsNavigation", () => ({ useVisibleSettingsTabs: () => [] }));
vi.mock("@/components/workspace/ThreadHero", () => ({ WorkspaceLogo: () => null }));

function fixture() {
  const task = { id: "task", name: "Ship release", creator: "sam", kind: "task", audience: "private",
    project: "project", harness: "codex", state: "running", lease: { working: true },
    pull: { number: 42, status: "open" }, labels: { folders: ["Beta"], tags: ["urgent"] } } as cloud.Machine;
  const w = { id: "studio", name: "Studio", plan: "plus", owner: true,
    projects: [{ id: "project", name: "Desktop", repo: "sam/app", audience: "private" }],
    machines: [task, { ...task, id: "atom", name: "Review", kind: "atom" },
      { ...task, id: "guest", creator: "guest" }, { ...task, id: "shared", audience: "workspace" }] } as cloud.Workspace;
  const overview = { privateTasks: true, hosted: { setup: true }, delivery: true, workflows: true, lifecycle: true,
    user: { id: "sam" }, workspaces: [w] } as cloud.Overview;
  return { w, task, overview };
}

function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  onTestFinished(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  return root;
}

it("only indexes authorized tasks in the active account and omits handoff details", () => {
  const { w, overview } = fixture();
  const index = () => cloudThreads(w, overview, {});
  expect(index().map(t => t.id)).toEqual(["task", "atom"]);
  expect(cloudThreads(w, { ...overview, workspaces: [] }, {})).toEqual([]);
  w.plan = null;
  expect(index()).toEqual([]);
  w.owner = false;
  w.verifiedUntil = Date.now() / 1000 + 60;
  expect(index()).toEqual([]);
  w.machines[2].handoff = { grant: "secret", email: "private@example.org" };
  expect(index().map(t => t.id)).toEqual(["guest"]);
  expect(JSON.stringify(index())).not.toMatch(/secret|example.org|#42/);
  w.verifiedUntil = Date.now() / 1000 - 1;
  expect(index()).toEqual([]);
});

it("opens a matching Cloud result without using local thread actions", async () => {
  const { w, overview } = fixture();
  const root = mount();
  const open = vi.fn(), onOpen = vi.fn(), onClose = vi.fn();
  await act(async () => root.render(<ThreadSearch initial="All" threads={[]} atoms={[]} selected={null}
    cloud={{ threads: cloudThreads(w, overview, {}), open }} onOpen={onOpen} onClose={onClose}
    code={() => null} managed={() => []} files={() => []} pulls={() => []} onNew={vi.fn()} onFlags={vi.fn()}
    onUnread={vi.fn()} onAtom={vi.fn()} onBoard={vi.fn()} onAutomations={vi.fn()} onSettings={vi.fn()} onError={vi.fn()} />));
  const field = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  expect(document.querySelector('[role="listbox"]')?.textContent).toContain("Review");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "ship cloud desktop urgent #42");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(document.querySelectorAll('[role="option"]')).toHaveLength(1);
  expect(document.querySelector('[role="option"]')?.textContent).toContain("Ship release");
  await act(async () => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  expect(open).toHaveBeenCalledWith("task");
  expect(onClose).toHaveBeenCalledOnce();
  expect(onOpen).not.toHaveBeenCalled();
});

it("groups filtered sidebar rows and shows the active lease through ThreadActivity", async () => {
  const { w, overview } = fixture();
  const root = mount();
  vi.spyOn(cloud, "useCloudAccount").mockReturnValue({ w, overview, ready: true, hasSession: true, signup: null, plan: undefined });
  const threads: ThreadView = { filter: "Working", density: "Detailed", grouping: { groupBy: "Folders", labels: {}, folders: [] },
    setGroupBy: vi.fn(), setDensity: vi.fn(), setFilter: vi.fn(), createFolder: vi.fn() };
  const rows = () => act(async () => root.render(<CloudTaskRows w={w} selected="task" search="ship codex" threads={threads} />));
  await rows();
  expect(document.querySelector("h3")?.textContent).toBe("Beta");
  expect(document.querySelector('[aria-pressed="true"] [data-activity="working"]')).toBeTruthy();
  threads.grouping.groupBy = "Projects";
  await rows();
  expect(document.querySelector("h3")?.textContent).toBe("Desktop");
});
