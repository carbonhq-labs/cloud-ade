// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@/lib/transport";
import { external } from "@/lib/workspaceCloud";
import ProjectRepoPicker, { recordRepoPicks } from "./ProjectRepoPicker";

vi.mock("@/lib/workspaceCloud", () => ({ external: vi.fn() }));
vi.mock("@/lib/transport", async (original) => ({ ...await original<typeof import("@/lib/transport")>(), invoke: vi.fn() }));

const repos = [
  { slug: "org/app", path: null, description: "desktop" },
  { slug: "org/site", path: "/site", description: null },
  { slug: "org/lib", path: "/lib", description: null },
];
const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;

async function render() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.append(host);
  root = createRoot(host);
  const props = { server: "studio", repos, selected: [], initialQuery: "", loading: false, unavailable: null,
    attached: new Set(["/site"]), onBack: vi.fn(), onRefresh: vi.fn(), onContinue: vi.fn() };
  const update = (patch: Partial<ComponentProps<typeof ProjectRepoPicker>>) =>
    act(() => root.render(<ProjectRepoPicker {...props} {...patch} />));
  await update({});
  const input = host.querySelector("input")!;
  const press = (key: string) => act(() => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
  const click = (name: string) => act(async () => {
    [...host.querySelectorAll("button")].find(b => b.textContent.includes(name))!.click();
  });
  return { props, update, input, press, click };
}

afterEach(async () => {
  await act(() => root.unmount());
  localStorage.clear();
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("orders recent repositories per machine and skips attached rows with the keyboard", async () => {
  recordRepoPicks("local", ["org/app"]);
  recordRepoPicks("studio", ["org/lib", "org/inaccessible"]);
  const { props, input, press } = await render();
  const options = [...host.querySelectorAll<HTMLButtonElement>('[role="option"]')];
  expect(options.map(row => row.getAttribute("aria-label"))).toEqual(["org/lib", "org/app", "org/site"]);
  expect(options[0].textContent).toContain("Cloned");
  expect(options[2].disabled).toBe(true);
  await press(" ");
  await press("ArrowUp");
  expect(input.getAttribute("aria-activedescendant")).toBe(options[1].id);
  await press(" ");
  await press("Enter");
  expect(props.onContinue).toHaveBeenCalledWith([repos[2], repos[0]]);
});

it("keeps filtered selections removable and drops access lost on refresh", async () => {
  const { props, input, click, update } = await render();
  await click("org/lib");
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "desktop");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(host.querySelector('[aria-label="Remove org/lib"]')).toBeTruthy();
  await click("org/app");
  await click("Refresh repositories");
  expect(props.onRefresh).toHaveBeenCalledOnce();
  await update({ loading: true });
  await click("Continue");
  expect(props.onContinue).not.toHaveBeenCalled();
  await update({ repos: [repos[0]] });
  await click("Continue");
  expect(props.onContinue).toHaveBeenCalledWith([repos[0]]);
});

it("opens GitHub account settings and routes CLI login to the chosen machine", async () => {
  const { click, props } = await render();
  await click("Manage repository access");
  expect(external).toHaveBeenCalledWith("https://github.com/settings/applications");
  await click("Sign in to another GitHub account");
  expect(invoke).toHaveBeenCalledWith("run_gh_login", { server: "studio" }, "local");
  await click("Back");
  expect(props.onBack).toHaveBeenCalledOnce();
});
