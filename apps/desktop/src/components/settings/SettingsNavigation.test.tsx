// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { setLanguage } from "@/lib/i18n";
import SettingsPage, { type SettingsTab } from "@/components/SettingsPage";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { UserProfile } from "@/lib/userProfile";
import { useIntegrations } from "@/hooks/useIntegrations";

const backend = vi.hoisted(() => ({ status: null as Promise<unknown> | null, localOnly: false, signedIn: false, plan: null as string | null, workspace: true, codeReviews: false, request: vi.fn() }));

vi.mock("@/lib/workspaceCloud", async original => {
  const cloud = await original<typeof import("@/lib/workspaceCloud")>();
  return {
    ...cloud,
    request: backend.request,
    get localOnlyBuild() { return backend.localOnly; },
    get managedCloud() { return backend.signedIn; },
    useCloudAccount: () => backend.signedIn ? {
      overview: { user: { name: "Sam Lee", email: "sam@example.test", id: "sam-id" }, hosted: {}, workspaces: [], plans: [], sizes: [{ id: "small", cpu: 1, ram: 4, weight: 1 }], apiAccess: true, codeReviews: backend.codeReviews },
      w: backend.workspace ? { id: "studio", name: "Studio", projects: [], plan: backend.plan } : undefined,
    } : {},
  };
});

vi.mock("@/lib/transport", async original => ({
  ...await original<typeof import("@/lib/transport")>(),
  invoke: vi.fn(async (cmd: string) => ["list_servers", "list_open_apps", "list_mcp_servers"].includes(cmd) ? [] : cmd === "transcription_status" ? backend.status : null),
  listen: async () => () => {},
}));

const close = vi.fn();
const saveProfile = vi.fn(async (_profile: UserProfile) => {});
const noop = () => {};
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function Page() {
  const [tab, setTab] = useState<SettingsTab>("appearance");
  const [profile, setProfile] = useState<UserProfile>({ name: "Sam", avatar: null });
  return <TooltipProvider>
    <SettingsPage open ownerProfile={profile} saveOwnerProfile={async next => {
      await saveProfile(next);
      setProfile(next);
    }} onClose={close} tab={tab} onTabChange={setTab} rail={null} navigation={null}
      fullscreen projects={[]}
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
  backend.localOnly = false;
  backend.signedIn = false;
  backend.plan = null;
  backend.codeReviews = false;
  backend.workspace = true;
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
  expect(host.textContent).not.toContain("Software");
  expect(host.textContent).not.toContain("Check for updates");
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
  expect(host.textContent).toContain("Check for updates");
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
  for (const name of ["Wake command", "Browser", "Browsing data", "Saved passwords", "Import from another browser", "Browser extensions"]) {
    await type(name);
    const entries = Array.from(host.querySelectorAll("nav button"), button => button.textContent);
    expect(entries).not.toContain(name);
  }
});

it.each([
  { localOnly: true, signedIn: false, plan: null, visible: false },
  { localOnly: true, signedIn: true, plan: "plus", visible: false },
  { localOnly: false, signedIn: false, plan: null, visible: false },
  { localOnly: false, signedIn: true, plan: null, visible: false },
  { localOnly: false, signedIn: true, plan: "plus", visible: true },
])("gates thread moves in Devices and search ($localOnly, $signedIn, $plan)", async ({ localOnly, signedIn, plan, visible }) => {
  backend.localOnly = localOnly;
  backend.signedIn = signedIn;
  backend.plan = plan;
  await type("Your devices");
  await press("Enter");
  expect(title()).toBe("Devices");
  expect(host.querySelector('[aria-label="Add device"]')).toBeTruthy();
  for (const name of ["Moving threads", "Cloud checkpoints"]) {
    expect(!!host.querySelector(`[data-setting="${name}"]`)).toBe(visible);
    await type(name);
    const results = Array.from(host.querySelectorAll("nav button"), button => button.textContent);
    expect(results.includes(name)).toBe(visible);
  }
});

it.each([true, false])("keeps session import and Cloud wording out of the free version ($0)", async localOnly => {
  backend.localOnly = localOnly;
  for (const [row, page, cloud] of [["Import history", "Import", "Carbon Cloud stores"], ["Remote tasks", "Notifications", "plus Cloud tasks"]]) {
    await type(row);
    await press("Enter");
    expect(title()).toBe(page);
    expect(host.textContent!.includes(cloud)).toBe(!localOnly);
  }
  await type("Session access");
  expect(host.querySelector("nav")!.textContent!.includes("Session access on")).toBe(!localOnly);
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

it("comes back from an integration to the same search and row", async () => {
  await type("integrations slack");
  await press("Enter");
  const filter = () => host.querySelector<HTMLInputElement>('[aria-label="Search integrations"]')!;
  await type("sentry", filter());
  await act(async () => host.querySelector<HTMLButtonElement>('[data-setting="Sentry"]')!.click());
  await act(async () => host.querySelector<HTMLButtonElement>(".integration-back")!.click());
  await act(async () => {});
  expect(filter().value).toBe("sentry");
  expect(document.activeElement?.getAttribute("data-setting")).toBe("Sentry");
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

const tabNames = () => Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'), t => t.textContent);
const headings = () => Array.from(host.querySelectorAll(".settings-nav-heading"), h => h.textContent);

it("hides paid pages from a free user and files Usage and Billing under Carbon", async () => {
  backend.signedIn = true;
  await act(async () => root.render(<Page />));
  const names = tabNames();
  expect(names.slice(0, 4)).toEqual(["General", "Appearance", "Profile", "Experiments"]);
  for (const hidden of ["Security", "Referrals", "Repositories", "Agent config", "Identity & access", "Issue states", "Docks", "Cloud",
    "Members", "Activity", "Audit log", "Profiles", "Accounts"]) expect(names).not.toContain(hidden);
  expect(names.filter(name => name === "General")).toHaveLength(1);
  expect(headings()).not.toContain("Organization");
  expect(headings()).not.toContain("Review");
  expect(names.slice(names.indexOf("Transcription"))).toEqual(["Transcription", "Usage", "Billing", "Changelog", "About"]);
  expect(host.querySelectorAll('[role="tab"]:disabled')).toHaveLength(0);
  expect(names[names.indexOf("Shortcuts") + 1]).toBe("Composer");
  await press("ArrowDown");
  expect(title()).toBe("Profile");
  await press("ArrowDown");
  expect(title()).toBe("Experiments");
  await type("Referrals");
  expect(host.querySelector("nav button")).toBeNull();
});

it("finds the default machine size on a paid workspace's Cloud page", async () => {
  Object.assign(backend, { signedIn: true, plan: "plus" });
  await act(async () => root.render(<Page />));
  expect(tabNames()).toContain("Cloud");
  await type("default machine");
  await act(async () => host.querySelector<HTMLButtonElement>(".settings-result")!.click());
  expect(title()).toBe("Cloud");
  expect(host.querySelector('[data-setting="Default machine size"]')?.textContent).toContain("1 CPU / 4 GB");
});

it("gives a user with no workspace the free list, and hides Billing until they sign in", async () => {
  backend.signedIn = true;
  backend.workspace = false;
  await act(async () => root.render(<Page />));
  expect(tabNames().slice(tabNames().indexOf("Transcription"))).toEqual(["Transcription", "Usage", "Billing", "Changelog", "About"]);
  expect(tabNames()).not.toContain("Security");
  backend.signedIn = false;
  await act(async () => root.render(<Page />));
  expect(tabNames().slice(tabNames().indexOf("Transcription"))).toEqual(["Transcription", "Usage", "Changelog", "About"]);
  expect(headings()).not.toContain("Organization");
});

it("keeps a paid user's Organization section, greying what they cannot open", async () => {
  backend.signedIn = true;
  backend.plan = "plus";
  await act(async () => root.render(<Page />));
  const names = tabNames();
  expect(names.slice(0, 5)).toEqual(["General", "Appearance", "Profile", "Security", "Referrals"]);
  expect(headings()).toContain("Organization");
  expect(names.indexOf("Usage")).toBeLessThan(names.indexOf("Agents"));
  expect(Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(t => t.textContent === "Docks")?.disabled).toBe(true);
});

it.each([false, true])("shows code reviews only once Cloud turns them on (%s)", async codeReviews => {
  Object.assign(backend, { signedIn: true, plan: "plus", codeReviews });
  await act(async () => root.render(<Page />));
  expect(headings().includes("Review")).toBe(codeReviews);
  for (const name of ["Repositories", "Agent config"]) expect(tabNames().includes(name)).toBe(codeReviews);
  await type("Issues detected");
  expect(Array.from(host.querySelectorAll("nav button"), b => b.textContent).includes("Issues detected")).toBe(codeReviews);
  await type("Review bot feedback");
  expect(host.querySelector("nav button")).not.toBeNull();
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

it("finds My account in Profile alongside the local profile editor", async () => {
  backend.signedIn = true;
  await type("my account");
  await press("Enter");
  expect(title()).toBe("Profile");
  expect(host.querySelector('[role="tablist"]')?.textContent).not.toContain("My account");
  expect(host.textContent).toContain("Edit profile");
  expect(host.querySelectorAll('[data-setting="Email"]')).toHaveLength(1);
  expect(host.querySelector('[data-setting="Email"]')?.textContent).toContain("sam@example.test");
  expect(host.querySelector('[data-setting="User ID"]')?.textContent).toContain("sam-id");
  expect(host.textContent).toContain("Log out");
  expect(host.textContent).not.toContain("Plans and workspaces");
  await type("plans and workspaces");
  expect(host.querySelector('[role=status]')?.textContent).toContain("No matching settings");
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

it("updates the account display name and its copy action only after saving Edit profile", async () => {
  backend.signedIn = true;
  await press("ArrowDown");
  const row = () => host.querySelector<HTMLElement>('[data-setting="Display name"]')!;
  expect(row().textContent).toBe("Display nameSam");
  const edit = [...host.querySelectorAll("button")].find(b => b.textContent === "Edit profile")!;
  await act(() => edit.click());
  const field = host.querySelector<HTMLInputElement>('input[autocomplete="name"]')!;
  await type("  Carbon Boss  ", field);
  expect(row().textContent).toBe("Display nameSam");
  await act(async () => { field.form!.requestSubmit(); });
  expect(host.querySelector('[data-setting="Name"]')?.textContent).toContain("Carbon Boss");
  expect(row().textContent).toBe("Display nameCarbon Boss");
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await act(async () => row().querySelector("button")!.click());
  expect(copy).toHaveBeenCalledWith("Carbon Boss");
  copy.mockRestore();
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
  for (const [label, expected] of [["Projects & setup", "New project"], ["Instructions", "Every project"],
    ["Threads", "Set aside idle threads"], ["Notifications", "Desktop notifications"]]) {
    const tab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(t => t.textContent === label)!;
    await act(async () => tab.click());
    expect(title()).toBe(label);
    expect(host.querySelector('[role="tabpanel"]')?.textContent).toContain(expected);
  }
});

it("revokes existing hosted keys in Security without restoring API setup", async () => {
  backend.signedIn = true;
  backend.plan = "plus";
  backend.request.mockResolvedValueOnce({ keys: [
    { id: "old", name: "Report", created: 1, expires: 10, lastUsed: null, scopes: ["usage:read"] },
  ] });
  await type("API keys");
  await press("Enter");
  expect(title()).toBe("Security");
  expect(host.textContent).not.toContain("New key");
  expect(Array.from(host.querySelectorAll('[role="tab"]'), el => el.textContent)).not.toContain("API");
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Revoke Report"]')!.click());
  await act(async () => Array.from(host.querySelectorAll("button")).find(el => el.textContent === "Confirm revoke")!.click());
  expect(backend.request).toHaveBeenLastCalledWith("apiKeyRevoke", { workspace: "studio", id: "old" });
  expect(host.textContent).toContain("No API keys");
});

it("keeps each preset selectable and edits light and dark on the same resettable copy", async () => {
  const pick = (label: string) => {
    const button = [...host.querySelectorAll<HTMLButtonElement>(".settings-body button")].find(
      item => item.getAttribute("aria-label") === label || item.textContent === label);
    act(() => button!.click());
  };
  const accent = () => host.querySelector<HTMLInputElement>("#color-accent")!;
  const edit = async (value: string) => {
    await type(value, accent());
    act(() => accent().blur());
  };
  pick("Dark");
  expect(host.querySelector(".appearance-themes")?.textContent).not.toContain("Capy");
  pick("OLED");
  expect(accent().value).toBe("#6992ff");
  pick("Carbon");
  expect(accent().value).toBe("#458ff2");
  await edit("#abcdef");
  expect(document.documentElement.style.getPropertyValue("--primary")).toBe("#abcdef");
  act(() => host.querySelector<HTMLButtonElement>(".appearance-toggle button")!.click());
  await edit("#123456");
  expect(document.documentElement.style.getPropertyValue("--primary")).toBe("#abcdef");
  expect(host.querySelectorAll(".appearance-themes [aria-checked=true]")).toHaveLength(1);
  pick("Light");
  expect(accent().value).toBe("#123456");
  await edit("invalid");
  expect(accent().value).toBe("#123456");
  pick("Carbon");
  expect(accent().value).not.toBe("#123456");
  pick("Carbon copy");
  expect(accent().value).toBe("#123456");
  pick("Reset");
  expect(host.querySelector(".appearance-themes")?.textContent).not.toContain("Carbon copy");
  expect(host.textContent).not.toContain("Create theme");
  pick("System");
});

it("opens General at a new control and keeps Carbon input defaults", async () => {
  await type("search engine");
  await press("Enter");
  expect(title()).toBe("General");
  expect(document.activeElement?.getAttribute("data-setting")).toBe("Search engine");
  const input = host.querySelector('[data-setting="Input"]')!;
  expect(Array.from(input.querySelectorAll('[role="combobox"]'), button => button.textContent))
    .toEqual(["Steer", "Queue", "New line"]);
  expect(host.querySelector('[data-setting="Sidebar layout"]')).toBeNull();
  expect(host.querySelector('[data-setting="Pages at top"]')).toBeNull();
  expect(host.querySelector('[data-setting="Issue details position"]')).toBeTruthy();
});

it("opens the reports and privacy controls directly from settings search", async () => {
  for (const [label, page] of [
    ["Agent and model comparisons", "Requests"],
    ["Tool reliability", "Requests"],
    ["Pull request outcomes", "Requests"],
    ["Resource usage", "Resources"],
    ["Analytics", "Data & privacy"],
    ["Storage usage", "Data & privacy"],
    ["Session expiry", "Data & privacy"],
  ]) {
    await type(label);
    await press("Enter");
    expect(title()).toBe(page);
    expect(document.activeElement?.getAttribute("data-setting")).toBe(label);
  }
});

it("lands on Your connections for a provider that is not connected yet", async () => {
  for (const name of ["Devin", "Kimi Code"]) {
    await type(name);
    await press("Enter");
    expect(title()).toBe("Models");
    expect(document.activeElement?.getAttribute("data-setting"), name).toBe("Your connections");
  }
});

it("finds the language picker in the current language and in English", async () => {
  try {
    await act(async () => { await setLanguage("fr", false); });
    for (const query of ["langue", "language"]) {
      await type(query, host.querySelector<HTMLInputElement>('[aria-label="Rechercher un paramètre"]')!);
      await press("Enter");
      expect(title()).toBe("Général");
      expect(document.activeElement?.getAttribute("data-setting")).toBe("Language");
      expect(host.querySelector('[aria-label="Langue"]')?.textContent).toContain("Français");
    }
  } finally {
    await act(async () => { await setLanguage("en", false); });
  }
});
