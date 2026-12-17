// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { invoke } from "@/lib/transport";
import NewProjectDialog from "./NewProjectDialog";

vi.mock("@/lib/servers", () => ({ useServers: () => [], serverName: () => "This computer" }));
vi.mock("@/lib/workspaceCloud", () => ({ useCloudAccount: () => ({ overview: { hosted: {}, user: { name: "Sam" } } }) }));
vi.mock("@/lib/transport", async original => ({
  ...await original<typeof import("@/lib/transport")>(), invoke: vi.fn(), listen: async () => () => {},
}));

const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;
const attached = vi.fn();
const project = { path: "/home/sam/tool", name: "tool", lastSelected: "today" };
const directory = { path: "/home/sam", home: "/home/sam", parent: "/home", folders: ["code"] };
const button = (label: string) => [...document.querySelectorAll("button")].find(b => b.textContent.includes(label))!;
const click = (label: string) => act(async () => button(label).click());
const type = (value: string) => act(() => {
  const input = document.querySelector("input")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const press = (key: string) => act(() => {
  document.querySelector("input")!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
});

async function render() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.append(host);
  root = createRoot(host);
  await act(() => root.render(<TooltipProvider><NewProjectDialog projects={[]} initialServer="local" initialQuery=""
    hidden={false} setHidden={vi.fn()} onClose={() => root.render(null)} onAttached={attached} /></TooltipProvider>));
}

afterEach(async () => {
  await act(() => root.unmount());
  localStorage.clear();
  host.remove();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("creates an empty private project with the fallback name without loading GitHub", async () => {
  await render();
  await type("empty");
  await press("Enter");
  expect(button("Create project").disabled).toBe(true);
  await click("Access");
  expect(document.body.textContent).toContain("Workspace sharing is unavailable");
  await click("Done");
  await click("Use Untitled project");
  vi.mocked(invoke).mockResolvedValueOnce([project]);
  await press("Enter");
  expect(invoke).toHaveBeenCalledExactlyOnceWith("create_machine_project",
    { parent: "~", name: "Untitled project", source: null, github: false, folderOnly: false }, "local");
  expect(attached).toHaveBeenCalledWith("local", [project]);
});

it("keeps the URL through destination changes and lets a failed clone retry", async () => {
  await render();
  await click("Git URL");
  await type("https://user:password@example.com/tool.git");
  expect(button("Clone↵").disabled).toBe(true);
  const source = "git@example.com:org/tool.git";
  await type(source);
  vi.mocked(invoke).mockResolvedValueOnce(directory).mockRejectedValueOnce("Folder already exists").mockResolvedValueOnce([project]);
  await click("Clone into");
  await click("Select code");
  expect(document.querySelector("input")!.value).toBe(source);
  await press("Enter");
  expect(document.body.textContent).toContain("Folder already exists");
  expect(attached).not.toHaveBeenCalled();
  await press("Enter");
  expect(invoke).toHaveBeenLastCalledWith("create_machine_project",
    { parent: "/home/sam/code", name: "tool", source, github: false, folderOnly: false }, "local");
  expect(attached).toHaveBeenCalledTimes(1);
});

it("attaches the existing folder without reading repositories", async () => {
  await render();
  vi.mocked(invoke).mockResolvedValueOnce(directory).mockResolvedValueOnce([project]);
  await click("Folder on a machine");
  await click("Select code");
  expect(invoke).toHaveBeenLastCalledWith("add_project", { path: "/home/sam/code" }, "local");
  expect(attached).toHaveBeenCalledTimes(1);
});

it("keeps completed clones for a retry and attaches multiple repositories as one project", async () => {
  await render();
  vi.mocked(invoke).mockResolvedValueOnce([{ slug: "org/tool" }, { slug: "org/docs" }])
    .mockResolvedValueOnce([project]).mockRejectedValueOnce("Offline")
    .mockResolvedValueOnce([{ path: "/home/sam/docs" }]).mockResolvedValueOnce([project]);
  await click("GitHub repository");
  await click("org/tool");
  await click("org/docs");
  await click("Continue");
  await press("Enter");
  expect(attached).not.toHaveBeenCalled();
  await press("Enter");
  expect(invoke).toHaveBeenCalledTimes(5);
  expect(invoke).toHaveBeenLastCalledWith("attach_project_folders", {
    folders: [project.path, "/home/sam/docs"], name: "tool", icon: "folder", color: "gray",
  }, "local");
  expect(attached).toHaveBeenCalledTimes(1);
});
