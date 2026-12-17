// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import * as cloud from "@/lib/workspaceCloud";
import ReviewRepositories from "./ReviewRepositories";

const byLabel = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
const text = () => document.body.textContent ?? "";
const press = (el: HTMLElement) => act(async () => el.click());
async function choose(label: string, value: string) {
  await act(async () => { byLabel(label).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    .find(o => o.firstElementChild?.firstElementChild?.textContent === value);
  await act(async () => option!.click());
}
async function menu(trigger: string, item: string) {
  const button = [...document.querySelectorAll<HTMLElement>(".review-bulk button")].find(b => b.textContent === trigger)!;
  await act(async () => { button.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(i => i.textContent === item)!.click());
}

let root: ReturnType<typeof createRoot>;
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fixture() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const user = { id: "owner", name: "Alex", email: "alex@example.test" };
  const projects = ["studio/web", "studio/api"].map((repo, i) => ({ id: "p" + i, repo, creator: user.id, setupVersion: 1 }));
  const w = { id: "studio", name: "Studio", plan: "plus", projects } as cloud.Workspace;
  const overview = { user, agents: { codex: ["openai"] }, connections: ["github", "openai"], projectSetup: true,
    sizes: [{ id: "default", cpu: 2, ram: 8, weight: 2 }], compute: true, local: false, demo: false, plans: [], workspaces: [w],
    providers: [], versions: {} } as unknown as cloud.Overview;
  const settings: Record<string, Record<string, unknown>> = {
    p0: { enabled: true, mode: "always", threshold: "medium", cap: 3, history: [], findings: [] },
    p1: { enabled: false, mode: "off", history: [], findings: [] },
  };
  const person = { own: false, login: "alex-gh" };
  const request = vi.spyOn(cloud, "request").mockImplementation(async (_, data) => {
    const { project, own, options, enabled } = data as Record<string, never>;
    if (!project) return Object.assign(person, { own });
    if (options) Object.assign(settings[project], options);
    if (enabled === false) Object.assign(settings[project], { enabled: false, mode: "off" });
    return { ...structuredClone(settings[project]), ...person };
  });
  const render = () => act(async () => root.render(<TooltipProvider><ReviewRepositories w={w} overview={overview} /></TooltipProvider>));
  return { render, request, settings };
}

it("shows enabled repositories, saves row switches in place and finds the rest under All", async () => {
  const { render, request } = fixture();
  await render();
  expect(text()).toContain("studio/web");
  expect(text()).not.toContain("studio/api");
  expect(text()).toContain("Studio pays for the automatic reviews it enables");
  await press(byLabel("GitHub status for studio/web"));
  expect(request).toHaveBeenLastCalledWith("reviewSettings", { workspace: "studio", project: "p0", options: { status: true } });
  expect(byLabel("GitHub status for studio/web").getAttribute("aria-checked")).toBe("true");
  await press(byLabel("Fork PRs for studio/web"));
  expect(request).toHaveBeenLastCalledWith("reviewSettings", { workspace: "studio", project: "p0", options: { forks: false } });
  await choose("Auto review for studio/web", "Once");
  expect(request).toHaveBeenLastCalledWith("reviewSettings", { workspace: "studio", project: "p0", options: { mode: "once" } });
  await choose("Show", "All repositories");
  expect(text()).toContain("studio/api");
});

it("turning a repository on waits for consent in its sheet", async () => {
  const { render, request } = fixture();
  await render();
  await choose("Show", "All repositories");
  const calls = request.mock.calls.length;
  await choose("Auto review for studio/api", "Every push");
  expect(request.mock.calls.slice(calls).every(([, data]) => !("options" in (data as object)) && !("enabled" in (data as object)))).toBe(true);
  const sheet = document.querySelector(".review-sheet")!;
  expect(sheet.textContent).toContain("studio/api");
  expect(sheet.querySelector<HTMLButtonElement>("button[aria-label='Review mode']")!.textContent).toContain("Every push");
  expect([...sheet.querySelectorAll("button")].find(b => b.textContent === "Turn on reviews")!.disabled).toBe(true);
});

it("auto-approve rules save from the sheet", async () => {
  const { render, request, settings } = fixture();
  await render();
  await press(byLabel("Auto-approve for studio/web"));
  await press(document.getElementById("review-approve")!);
  expect(request).toHaveBeenLastCalledWith("reviewSettings", { workspace: "studio", project: "p0",
    options: { approve: { enabled: true, threshold: "low", exclude: [] } } });
  await press(document.querySelector<HTMLElement>(".review-sheet [data-value='high']")!);
  expect(settings.p0.approve).toEqual({ enabled: true, threshold: "high", exclude: [] });
});

it("bulk actions skip repositories that are off and the personal switch reports the login", async () => {
  const { render, request, settings } = fixture();
  await render();
  await choose("Show", "All repositories");
  await press(byLabel("Select all repositories"));
  expect(text()).toContain("2 selected");
  await menu("Auto review", "Every push");
  expect(settings.p1.enabled).toBe(false);
  expect(text()).toContain("1 repository is off. Open each to turn reviews on.");
  await menu("Fork PRs", "Skip");
  expect(settings.p0.forks).toBe(false);
  expect(settings.p1.forks).toBe(false);
  expect(text()).toContain("Reviews skip pull requests alex-gh authors");
  await press(document.getElementById("review-own")!);
  expect(request).toHaveBeenLastCalledWith("reviewSettings", { workspace: "studio", own: true });
  expect(text()).toContain("Reviews run on pull requests alex-gh authors");
});
