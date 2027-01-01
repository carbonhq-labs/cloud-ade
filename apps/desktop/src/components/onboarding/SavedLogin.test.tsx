// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadOverview, request, signedIn, signOut, useCloudSync } from "@/lib/workspaceCloud";
import { language, savedLanguage, setLanguage } from "@/lib/i18n";
import FirstLaunch from "./FirstLaunch";

const app = vi.hoisted(() => {
  vi.stubEnv("VITE_CARBON_CLOUD_URL", "http://127.0.0.1:4719");
  Object.assign(window, { __TAURI_INTERNALS__: {} });
  return { login: null as string | null, version: 2, broken: false };
});
vi.mock("@/lib/transport", async original => ({
  ...await original<typeof import("@/lib/transport")>(),
  listen: async () => () => {},
  invoke: async (command: string, args: { write?: boolean; token?: string | null }) => {
    if (command === "cloud_onboarding_complete") return app.version;
    if (command !== "cloud_session") return null;
    if (app.broken) throw new Error("no keyring");
    if (args.write) app.login = args.token ?? null;
    return app.login;
  },
}));

let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
let cloud: (path: string) => Response | Promise<Response>;
const offline = () => { throw new Error("offline"); };
const online = (path: string) => path.startsWith("/api/auth/sign-")
  ? Response.json({}, { headers: { "set-auth-token": "new" } })
  : Response.json({ providers: [], agents: {}, local: true, sizes: [], plans: [], versions: {}, connections: [], workspaces: [],
    user: { id: "me", name: "Sam" } });
function Desktop() {
  useCloudSync();
  return <p>Desktop</p>;
}
const mount = () => act(async () => {
  root = createRoot(host);
  root.render(<FirstLaunch><Desktop /></FirstLaunch>);
});
/// Quits and opens the app again: the token in memory goes, what the computer keeps stays.
async function relaunch() {
  await act(() => root.unmount());
  const { login, broken } = app;
  const stored = { ...localStorage };
  app.broken = false;
  if (signedIn()) await signOut().catch(() => {});
  Object.assign(app, { login, broken });
  localStorage.clear();
  for (const [key, value] of Object.entries(stored)) localStorage.setItem(key, value);
  await mount();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async (url: string) => cloud(new URL(url).pathname));
  localStorage.clear();
  Object.assign(app, { login: "saved", version: 2, broken: false });
  cloud = offline;
  host = document.body.appendChild(document.createElement("div"));
});
afterEach(async () => {
  await act(() => root.unmount());
  if (signedIn()) await signOut().catch(() => {});
  host.remove();
  vi.unstubAllGlobals();
});

it("opens on a saved login while Cloud can't be reached", async () => {
  await mount();
  expect(host.textContent).toBe("Desktop");
  expect(app.login).toBe("saved");
});

it("opens before Cloud answers, then goes back to sign-in once it rejects the login", async () => {
  let answer!: (response: Response) => void;
  cloud = path => path === "/overview" ? new Promise(resolve => { answer = resolve; }) : online(path);
  await mount();
  expect(host.textContent).toBe("Desktop");
  await act(async () => answer(Response.json({}, { status: 401 })));
  expect(host.textContent).toContain("Sign in to Carbon");
  expect(app.login).toBeNull();
});

it("checks the account before unfinished setup, which depends on it", async () => {
  app.version = 1;
  await mount();
  expect(host.textContent).toContain("Try again");
  cloud = online;
  await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === "Try again")!.click());
  expect(host.textContent).toContain("Set up your profile");
});

it("doesn't let a relaunch offline skip a new account's setup", async () => {
  app.login = null;
  cloud = online;
  await mount();
  await act(async () => { await request("api/auth/sign-up/email", {}); });
  expect(app.login).toBe("new");
  cloud = offline;
  await relaunch();
  expect(host.textContent).not.toContain("Desktop");
  expect(host.textContent).toContain("Try again");
});

it("opens offline after signing in to an account that finished its setup", async () => {
  app.login = null;
  cloud = online;
  await mount();
  await act(async () => { await request("api/auth/sign-in/email", {}); await loadOverview(); });
  expect(host.textContent).toBe("Desktop");
  cloud = offline;
  await relaunch();
  expect(host.textContent).toBe("Desktop");
});

it("never restores a login whose removal failed", async () => {
  await mount();
  app.broken = true;
  cloud = online;
  await act(async () => { await expect(signOut()).rejects.toThrow("saved login"); });
  expect(app.login).toBe("saved");
  cloud = offline;
  await relaunch();
  expect(host.textContent).not.toContain("Desktop");
  app.broken = false;
  await relaunch();
  expect(host.textContent).not.toContain("Desktop");
  expect(app.login).toBeNull();
});

it("logs out quietly where no login could be saved", async () => {
  Object.assign(app, { login: null, broken: true });
  cloud = online;
  await mount();
  await act(async () => { await request("api/auth/sign-in/email", {}); });
  await act(async () => { await signOut(); });
  expect(signedIn()).toBe(false);
});

it("has no way in without a login", async () => {
  app.login = null;
  localStorage.setItem("carbon.local-only", "true");
  await mount();
  expect(host.textContent).not.toContain("Desktop");
  expect(host.textContent).not.toContain("Continue with Free");
});

it("offers the device language once after onboarding and respects Keep English", async () => {
  const language = vi.spyOn(navigator, "language", "get").mockReturnValue("fr-CA");
  try {
    await mount();
    const dialog = document.querySelector('[role="alertdialog"]')!;
    expect(dialog.textContent).toContain("Utiliser Carbon en français ?");
    expect(dialog.textContent).toContain("Switch Carbon to Français?");
    await act(async () => [...dialog.querySelectorAll("button")].find(b => b.textContent === "Keep English")!.click());
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    await relaunch();
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  } finally {
    language.mockRestore();
  }
});

it("remembers a returning user’s switch to the suggested language", async () => {
  const device = vi.spyOn(navigator, "language", "get").mockReturnValue("fr-CA");
  try {
    await mount();
    const dialog = document.querySelector('[role="alertdialog"]')!;
    await act(async () => {
      [...dialog.querySelectorAll("button")].find(b => b.textContent === "Passer au français")!.click();
      await vi.waitFor(() => expect(language()).toBe("fr"));
    });
    expect(savedLanguage()).toBe("fr");
    expect(document.documentElement.lang).toBe("fr");
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    await relaunch();
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  } finally {
    device.mockRestore();
    await act(async () => { await setLanguage("en", false); });
  }
});
