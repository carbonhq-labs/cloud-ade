// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import SettingsPage, { type SettingsTab } from "@/components/SettingsPage";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useIntegrations } from "@/hooks/useIntegrations";

const backend = vi.hoisted(() => ({ status: null as Promise<unknown> | null }));

vi.mock("@/lib/transport", async original => ({
  ...await original<typeof import("@/lib/transport")>(),
  invoke: vi.fn(async (cmd: string) => cmd === "list_servers" || cmd === "list_open_apps" ? [] : cmd === "transcription_status" ? backend.status : null),
  listen: async () => () => {},
}));

const close = vi.fn();
const saveProfile = vi.fn(async () => {});
const noop = () => {};
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function Page() {
  const [tab, setTab] = useState<SettingsTab>("appearance");
  return <TooltipProvider>
    <SettingsPage open ownerProfile={{ name: "Sam", avatar: null }} saveOwnerProfile={saveProfile} onClose={close} tab={tab} onTabChange={setTab} rail={null} navigation={null}
      fullscreen projects={[]} spaces={[]} profileAppearances={{}} onProfileAppearanceChange={noop}
      onProjectAppearanceChange={noop} onSetProjectSpace={noop} onRemoveProject={noop}
      onCreateSpace={noop} onRenameSpace={noop} onRemoveSpace={noop} onMoveSpace={noop} onMoveProject={noop}
      autoHidePanel={false} onAutoHidePanelChange={noop} panelSide="right" onPanelSideChange={noop}
      integrations={useIntegrations(false)} updateStatus={null} updateManual="idle" updateBlocked={false}
      onCheckUpdates={noop} onInstallUpdate={noop} updateChannel="stable" onBetaUpdatesChange={noop} cwd="" />
  </TooltipProvider>;
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  close.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Page />));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  backend.status = null;
  vi.unstubAllGlobals();
});

const search = () => host.querySelector<HTMLInputElement>('[aria-label="Search settings"]')!;
const title = () => host.querySelector("h1")!.textContent;

async function type(value: string, field = search()) {
  await act(async () => {
    field.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function press(key: string) {
  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
  await act(async () => { await new Promise(requestAnimationFrame); });
}

it("keeps arrow navigation across groups and clears search before leaving Settings", async () => {
  await press("End");
  expect(title()).toBe("About");
  await press("ArrowDown");
  expect(title()).toBe("General");
  await type("nothing matches here");
  expect(host.querySelector('[role=status]')?.textContent).toContain("No matching settings");
  await press("Escape");
  expect(search().value).toBe("");
  expect(close).not.toHaveBeenCalled();
  await press("Escape");
  expect(close).toHaveBeenCalledOnce();
});

it("finds rows across pages without changing the open page while typing", async () => {
  await type("BETA updates");
  expect(title()).toBe("Appearance");
  await press("Enter");
  expect(title()).toBe("Experiments");
  expect(document.activeElement?.getAttribute("data-setting")).toBe("Beta updates");
  expect(search().value).toBe("");
  await type("font size");
  await press("ArrowDown");
  await press("ArrowDown");
  expect(document.activeElement?.textContent).toBe("Code font size");
  await act(async () => (document.activeElement as HTMLButtonElement).click());
  await act(async () => { await new Promise(requestAnimationFrame); });
  expect(document.activeElement?.getAttribute("data-setting")).toBe("Code font size");
});

it("finds section headings and skips settings unavailable on this machine", async () => {
  await type("typography");
  await press("Enter");
  expect(document.activeElement?.getAttribute("data-setting")).toBe("Typography");
  for (const name of ["Wake command", "Browser"]) {
    await type(name);
    const entries = Array.from(host.querySelectorAll("nav button"), button => button.textContent);
    expect(entries).not.toContain(name);
  }
});

it("opens an integration's page and leaves it for a search result", async () => {
  await type("integrations slack");
  await press("Enter");
  expect(title()).toBe("Integrations");
  const slack = document.activeElement as HTMLButtonElement;
  expect(slack.getAttribute("data-setting")).toBe("Slack");
  await act(async () => slack.click());
  expect(title()).toBe("Slack");
  await act(async () => host.querySelector<HTMLButtonElement>(".integration-back")!.click());
  expect(title()).toBe("Integrations");
  await act(async () => host.querySelector<HTMLButtonElement>('[data-setting="GitHub"]')!.click());
  expect(title()).toBe("GitHub");
  await type("integrations linear");
  await press("Enter");
  expect(title()).toBe("Integrations");
  expect(document.activeElement?.getAttribute("data-setting")).toBe("Linear");
});

it("clears a stale shortcut filter before revealing the requested command", async () => {
  await type("shortcuts");
  await press("Enter");
  await type("unrelated", host.querySelector<HTMLInputElement>('[aria-label="Search shortcuts"]')!);
  await type("shortcuts zoom in");
  await press("Enter");
  expect(document.activeElement?.getAttribute("data-setting")).toBe("Zoom in");
});

it.each([true, false])("waits for microphone settings while focus stays on the page (%s)", async stay => {
  act(() => root.unmount());
  let finish!: (value: unknown) => void;
  backend.status = new Promise(resolve => { finish = resolve; });
  root = createRoot(host);
  await act(async () => root.render(<Page />));
  await type("microphone");
  await press("Enter");
  expect(document.activeElement).toBe(host.querySelector("h1"));
  if (!stay) await type("theme");
  await act(async () => { finish({ devices: [], models: [], muteWhileRecording: false }); });
  await vi.waitFor(() => {
    const row = host.querySelector('[data-setting="Microphone"]');
    expect(row).toBeTruthy();
    expect(document.activeElement).toBe(stay ? row : search());
  });
});

it("shows unavailable settings and skips them in keyboard navigation and search", async () => {
  const tabs = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  expect(tabs.slice(0, 6).map(t => t.textContent)).toEqual(["General", "Appearance", "Profile", "Security", "Referrals", "Experiments"]);
  expect(tabs.find(t => t.textContent === "Referrals")?.disabled).toBe(true);
  expect(tabs.find(t => t.textContent === "Docks")?.disabled).toBe(true);
  await press("ArrowDown");
  expect(title()).toBe("Profile");
  await press("ArrowDown");
  expect(title()).toBe("Experiments");
  await type("Referrals");
  expect(host.querySelector("nav button")).toBeNull();
});

it("opens settings across groups and highlights individual controls", async () => {
  await type("background effect");
  await press("Enter");
  expect(document.activeElement?.getAttribute("data-setting")).toBe("Background effect");
  await type("git branch prefix");
  await press("Enter");
  expect(title()).toBe("Git & pull requests");
  await type("sidebar pages");
  await press("Enter");
  expect(title()).toBe("General");
});

it("uses the same editable owner profile as the rail", async () => {
  await press("ArrowDown");
  const edit = [...host.querySelectorAll("button")].find(b => b.textContent === "Edit profile")!;
  await act(() => edit.click());
  const form = host.querySelector("form")!;
  await type("Taylor", form.querySelector<HTMLInputElement>("input")!);
  await act(async () => { form.requestSubmit(); });
  expect(saveProfile).toHaveBeenCalledWith({ name: "Taylor", avatar: null });
});

it("persists backdrop opacity across settings visits", async () => {
  const range = () => host.querySelector<HTMLInputElement>("#background-intensity")!;
  await type("21", range());
  expect(localStorage.getItem("carbon.home.intensity")).toBe("21");
  await type("sidebar pages");
  await press("Enter");
  await type("dashboard background");
  await press("Enter");
  expect(range().value).toBe("21");
  await type("15", range());
});

it("renders local project, agent, thread and notification controls from the catalog", async () => {
  for (const [label, expected] of [["Projects & setup", "Manage profiles"], ["Instructions", "Personal instructions"],
    ["Threads", "Set aside idle threads"], ["Notifications", "Desktop notifications"]]) {
    const tab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(t => t.textContent === label)!;
    await act(async () => tab.click());
    expect(title()).toBe(label);
    expect(host.querySelector('[role="tabpanel"]')?.textContent).toContain(expected);
  }
});
