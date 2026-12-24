// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import * as transport from "@/lib/transport";
import AutomationsPage from "./AutomationsPage";
import type { Automation, Run } from "./types";

vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

const time = "2026-12-24T09:00:00Z";
const automation: Automation = {
  id: "weekly", enabled: true, nextRun: time,
  spec: {
    name: "Dependencies", project: "/repo", prompt: "Update packages", harness: "codex", model: "", stance: "manual",
    schedule: { frequency: "weekly", time: "09:00:00", timezone: "UTC", weekday: 3, date: null },
  },
};
const run: Run = {
  id: "1", automationId: "weekly", at: time, status: "succeeded", scheduledFor: null, sessionId: "thread", detail: null,
};

let root: ReturnType<typeof createRoot>;

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function open(runs: Run[]) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const onSession = vi.fn();
  vi.spyOn(transport, "invoke").mockImplementation(async (cmd) => {
    if (cmd === "list_automations") return { automations: [automation], runs };
    if (cmd === "board_status") return { on: false };
    if (cmd === "preview_automation") return time;
    return [];
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(
    <TooltipProvider>
      <AutomationsPage
        viewsHost={null} alignX={0} server="local" onSession={onSession} scoped={false}
        projects={[{ name: "Repo", path: "/repo", folders: [], pinned: false, lastSelected: time,
          icon: null, color: null, space: null, remote: null }]}
      />
    </TooltipProvider>,
  ));
  await click("Scheduled");
  await click("Dependencies");
  return onSession;
}

async function click(label: string) {
  const button = [...document.querySelectorAll("button")].find((b) => b.textContent?.startsWith(label));
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
}

it("opens a read-only page and returns to it after editing", async () => {
  await open([]);
  const instructions = () => document.querySelector("textarea")!;
  expect(document.querySelector(".auto-row")).toBeNull();
  expect(instructions().readOnly).toBe(true);
  expect(document.querySelector("tbody")?.textContent).toContain("No runs yet");
  await click("Edit");
  expect(instructions().readOnly).toBe(false);
  await click("Cancel");
  expect(instructions().readOnly).toBe(true);
  await click("Automations");
  expect(document.querySelector('[aria-pressed="true"]')?.textContent).toBe("Scheduled");
});

it("shows only this automation's runs, newest first, and opens the corresponding session", async () => {
  const onSession = await open([
    run,
    { ...run, id: "2", status: "skipped", scheduledFor: time, sessionId: null, detail: "Scheduler unavailable" },
    { ...run, id: "3", automationId: "other", status: "running" },
  ]);
  const rows = document.querySelectorAll("tbody tr");
  expect(rows).toHaveLength(2);
  expect(rows[0].textContent).toContain("Scheduler unavailable");
  expect(rows[1].textContent).toContain("Succeeded");
  await click("Open thread");
  expect(onSession).toHaveBeenCalledWith("thread", "local");
});

it("keeps a pending run and its failure visible across a trip to the list", async () => {
  await open([]);
  let fail!: (error: Error) => void;
  vi.mocked(transport.invoke).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
  await click("Run now");
  await click("Automations");
  await click("Dependencies");
  const runButton = () => [...document.querySelectorAll("button")].find((b) => b.textContent === "Run now")!;
  expect(runButton().disabled).toBe(true);
  await act(async () => fail(new Error("Run failed")));
  expect(runButton().disabled).toBe(false);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Run failed");
});

it("does not offer the old configuration for editing if the read after saving fails", async () => {
  await open([]);
  await click("Edit");
  await act(async () => {
    const field = document.querySelector("textarea")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "Check dependencies");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const invoke = vi.mocked(transport.invoke);
  invoke.mockResolvedValueOnce(automation.id).mockRejectedValueOnce(new Error("Refresh failed"));
  await click("Save changes");
  expect(invoke).toHaveBeenCalledWith("save_automation", {
    id: automation.id, spec: { ...automation.spec, prompt: "Check dependencies" },
  }, "local");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Refresh failed");
  expect(document.querySelector("textarea")?.value).not.toBe(automation.spec.prompt);
});
