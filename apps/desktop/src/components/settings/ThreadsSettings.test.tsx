// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ThreadSettings } from "@/types/events";

const backend = vi.hoisted(() => ({ held: {} as Record<string, unknown>, invoke: vi.fn(), servers: [] as unknown[] }));
vi.mock("@/lib/transport", async original => ({
  ...await original<typeof import("@/lib/transport")>(), invoke: backend.invoke, listen: async () => () => {},
}));
vi.mock("@/lib/servers", async original => ({
  ...await original<typeof import("@/lib/servers")>(), useServers: () => backend.servers,
}));

const saved: ThreadSettings = { titleInstructions: "", retitle: "never", archiveDays: 0, crewLimit: 0, crewDepth: 2 };
let root: ReturnType<typeof createRoot>;
let ThreadsSettings: typeof import("./ThreadsSettings").default;
let sync: typeof import("@/lib/threadSettings").useThreadSettingsSync;

/// A small copy of each server's file, which is all these commands touch.
function serve() {
  backend.invoke.mockImplementation(async (cmd: string, args: { settings?: ThreadSettings }, server: string) => {
    if (cmd === "thread_settings") return backend.held[server] ?? null;
    if (cmd === "set_thread_settings") return backend.held[server] = args.settings;
    return [];
  });
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetModules();
  backend.held = {};
  backend.servers = [];
  serve();
  ThreadsSettings = (await import("./ThreadsSettings")).default;
  sync = (await import("@/lib/threadSettings")).useThreadSettingsSync;
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const field = (label: string) => document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
const button = (label: string) => [...document.querySelectorAll("button")].find(b => b.textContent === label)!;
async function pick(label: string, option: string) {
  await act(() => { field(label).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
  const row = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => el.textContent === option)!;
  await act(async () => row.click());
}
function Synced() { sync(); return <ThreadsSettings />; }

it("saves each row whole, on top of the ones before it", async () => {
  await act(async () => root.render(<ThreadsSettings />));
  await pick("Regenerate the title when", "Every turn ends");
  await pick("Archive idle threads", "After 7 days");
  await pick("Concurrent crew members", "3");
  await pick("Nested crew depth", "1 levelCrew members can’t start their own crew");
  expect(backend.held.local).toEqual({ ...saved, retitle: "every_turn", archiveDays: 7, crewLimit: 3, crewDepth: 1 });
});

it("saves title instructions from the dialog, trimmed", async () => {
  await act(async () => root.render(<ThreadsSettings />));
  await act(() => button("Add").click());
  const box = document.querySelector<HTMLTextAreaElement>("textarea")!;
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, "  Write in French.  ");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Save").click());
  expect(backend.held.local).toEqual({ ...saved, titleInstructions: "Write in French." });
  expect(document.querySelector("textarea")).toBeNull();
  expect(button("Edit")).toBeTruthy();
});

it("puts a refused change back and says why", async () => {
  await act(async () => root.render(<ThreadsSettings />));
  backend.invoke.mockRejectedValue("disk full");
  await pick("Archive idle threads", "After 7 days");
  expect(field("Archive idle threads").textContent).toBe("Never");
  expect(document.querySelector('[data-setting="Archive idle threads"] [role="alert"]')?.textContent).toContain("disk full");
});

it("shows a saved value the picker does not list", async () => {
  backend.held.local = { ...saved, archiveDays: 45, crewLimit: 5 };
  await act(async () => root.render(<ThreadsSettings />));
  expect(field("Archive idle threads").textContent).toBe("After 45 days");
  expect(field("Concurrent crew members").textContent).toBe("5");
});

it("copies the reader's settings to connected servers, and never defaults nobody chose", async () => {
  backend.servers = [{ id: "vps", status: "connected" }, { id: "away", status: "offline" }];
  backend.held.vps = { ...saved, archiveDays: 30 };
  await act(async () => root.render(<Synced />));
  expect(backend.held.vps).toEqual({ ...saved, archiveDays: 30 });
  await pick("Concurrent crew members", "2");
  expect(backend.held.vps).toEqual({ ...saved, crewLimit: 2 });
  expect(backend.held.away).toBeUndefined();
});
