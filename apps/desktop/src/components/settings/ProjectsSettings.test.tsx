// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useSessions } from "@/hooks/useSessions";
import type { Project } from "@/types/events";
import ProjectsSettings, { type ProjectActions } from "./ProjectsSettings";

vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/core", async original => ({
  ...await original<typeof import("@tauri-apps/api/core")>(),
  invoke: (cmd: string, request: { cmd: string; args: object }) =>
    cmd === "server_invoke" ? bridge(request.cmd, request.args) : [],
}));

const project: Project = { path: "/app", name: "App", remote: null, space: null, lastSelected: new Date().toISOString(),
  folders: [], pinned: false, icon: null, color: null };
const bridge = vi.fn((cmd: string, args: object) => {
  if (cmd === "create_machine_project") return [{ ...project, name: (args as { name: string }).name }];
  if (cmd === "attach_project_folders") return [project];
  if (cmd.endsWith("_branches")) return { branches: ["main"], current: "main", dirty: 0 };
  return [];
});

it("keeps the composer and Settings in sync through creation, removal and restore without Cloud", async ({ onTestFinished }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(() => root.unmount());
    host.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  });
  let app!: ReturnType<typeof useSessions>;
  function Page() {
    app = useSessions();
    return <TooltipProvider><ProjectsSettings projects={app.machineProjects} actions={{ onAttached: app.mergeProjects,
      deleted: app.deletedProjects.deleted, onRestore: app.deletedProjects.restore,
      onUpdate: app.updateProject, onMark: app.updateProjectMark, onRemove: app.handleRemoveProject }} /></TooltipProvider>;
  }
  await act(async () => root.render(<Page />));
  await act(async () => { await app.handleAttachProject("local", [project]); });
  expect(host.querySelector(".project-row")?.textContent).toContain("App");
  await act(async () => { await app.handleRemoveProject(project.path); });
  expect(host.querySelector(".project-deleted")?.textContent).toContain("App");
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Restore App"]')!.click());
  expect(bridge).toHaveBeenCalledWith("attach_project_folders", expect.objectContaining({ name: "App", folders: ["/app"] }));
  expect(host.querySelector(".project-deleted")).toBeNull();
  expect(app.machineProjects[0].name).toBe("App");
  await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === "New project")!.click());
  await act(async () => [...document.querySelectorAll("button")].find(b => b.textContent.startsWith("Empty project"))!.click());
  const input = document.querySelector<HTMLInputElement>('[placeholder="Project name"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "New folder");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
  expect(host.querySelector(".project-row")?.textContent).toContain("New folder");
  expect(app.machineProjects[0].name).toBe("New folder");
});

it("saves an icon as it is picked, sends only the newest of several, and takes it back", async ({ onTestFinished }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  let finish: () => void = () => {};
  const onMark = vi.fn<ProjectActions["onMark"]>(() => new Promise(done => { finish = done; }));
  const show = (save = onMark) => act(async () => root.render(<TooltipProvider><ProjectsSettings projects={[project]} actions={{
    onAttached: () => {}, deleted: [], onRestore: async () => {}, onUpdate: async () => {}, onMark: save, onRemove: () => {} }} /></TooltipProvider>));
  const click = (selector: string) => act(async () => document.querySelector<HTMLElement>(selector)!.click());
  await show();

  await click('[aria-label="Change icon for App"]');
  await click('[aria-label="Rocket"]');
  expect(onMark).toHaveBeenLastCalledWith("/app", { icon: "rocket", color: "gray" });

  await click('[aria-label="Star"]');
  await click('[aria-label="Heart"]');
  expect(onMark).toHaveBeenCalledTimes(1);
  const newest = vi.fn<ProjectActions["onMark"]>().mockRejectedValueOnce(new Error("Connect dev.")).mockResolvedValue();
  await show(newest);
  await act(async () => finish());
  expect(onMark).toHaveBeenCalledTimes(1);
  expect(newest).toHaveBeenCalledExactlyOnceWith("/app", { icon: "heart", color: "gray" });
  const alert = () => document.querySelector('[role="dialog"] [role="alert"]')?.textContent;
  expect(alert()).toBe("Connect dev.");
  expect(document.querySelector('[aria-label="Folder"]')?.getAttribute("aria-checked")).toBe("true");

  await click('[aria-label="Rocket"]');
  expect(alert()).toBeUndefined();
});
