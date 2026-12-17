// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@/lib/transport";
import ProjectFolderPicker from "./ProjectFolderPicker";

vi.mock("@/lib/servers", () => ({ serverName: () => "Studio" }));
vi.mock("@/lib/transport", () => ({ LOCAL: "local", invoke: vi.fn() }));

const home = { path: "/home/sam", home: "/home/sam", parent: "/home", folders: [".config", "app", "docs"] };
const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;

async function render(destination = false) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.append(host);
  root = createRoot(host);
  const select = vi.fn();
  await act(() => root.render(<ProjectFolderPicker server="studio" destination={destination} onSelect={select} onBack={vi.fn()} />));
  const input = host.querySelector("input")!;
  const press = (key: string, metaKey = false) => act(() => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key, metaKey, bubbles: true }));
  });
  const click = (name: string) => act(() => {
    [...host.querySelectorAll("button")].find(b => b.getAttribute("aria-label") === name || b.textContent === name)!.click();
  });
  return { select, press, click, input };
}

afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("opens and selects multiple folders on a remote machine without qualifying their paths", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(home)
    .mockResolvedValueOnce({ ...home, path: "/home/sam/docs", parent: home.path, folders: ["manual"] });
  const { input, press, select } = await render();
  expect(input.value).toBe("/home/sam/");
  expect(host.textContent).toContain("Studio · ~");
  expect(host.textContent).not.toContain(".config");
  await press(" ");
  await press("ArrowDown");
  await press("Enter");
  expect(invoke).toHaveBeenLastCalledWith("project_folders", { path: "/home/sam/docs" }, "studio");
  await press(" ");
  await press("Enter", true);
  expect(select).toHaveBeenCalledWith(["/home/sam/app", "/home/sam/docs/manual"]);
});

it("keeps a single clone destination and can choose the directory itself", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(home);
  const { click, press, select } = await render(true);
  await click("Select app");
  await click("Select docs");
  await press("Enter", true);
  expect(select).toHaveBeenCalledWith(["/home/sam/docs"]);
  await click("Select this folder");
  expect(select).toHaveBeenLastCalledWith(["/home/sam"]);
});

it("shows hidden folders on a dot query, recovers from a failed read and selects an empty folder", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(home).mockRejectedValueOnce("Access denied")
    .mockResolvedValueOnce({ ...home, path: "/home/sam/.config", parent: home.path, folders: [] });
  const { click, input, press, select } = await render();
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, input.value + ".");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(host.textContent).toContain(".config");
  await press("Enter");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Access denied");
  await press("Enter", true);
  expect(select).not.toHaveBeenCalled();
  await click("Retry");
  await press("Enter", true);
  expect(select).toHaveBeenCalledWith(["/home/sam/.config"]);
});
