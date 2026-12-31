// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadOverview, signedIn, signOut } from "@/lib/workspaceCloud";
import FirstLaunch from "./FirstLaunch";

const app = vi.hoisted(() => {
  vi.stubEnv("VITE_CARBON_CLOUD_URL", "http://127.0.0.1:4719");
  Object.assign(window, { __TAURI_INTERNALS__: {} });
  return { login: null as string | null, version: 2 };
});
vi.mock("@/lib/transport", async original => ({
  ...await original<typeof import("@/lib/transport")>(),
  listen: async () => () => {},
  invoke: async (command: string, args: { write?: boolean; token?: string | null }) => {
    if (command === "cloud_onboarding_complete") return app.version;
    if (command !== "cloud_session") return null;
    if (args.write) app.login = args.token ?? null;
    return app.login;
  },
}));

let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
let cloud: () => Response;
const overview = () => Response.json({
  providers: [], agents: {}, local: true, sizes: [], plans: [], versions: {}, connections: [], workspaces: [],
  user: { id: "me", name: "Sam" },
});
const launch = () => act(async () => root.render(<FirstLaunch><p>Desktop</p></FirstLaunch>));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async () => cloud());
  localStorage.clear();
  app.login = "saved";
  app.version = 2;
  cloud = () => { throw new Error("offline"); };
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  if (signedIn()) await signOut().catch(() => {});
  host.remove();
  vi.unstubAllGlobals();
});

it("opens on a saved login while Cloud can't be reached", async () => {
  await launch();
  expect(host.textContent).toBe("Desktop");
  await act(async () => { await expect(loadOverview()).rejects.toThrow(); });
  expect(host.textContent).toBe("Desktop");
  expect(app.login).toBe("saved");
});

it("goes back to sign-in and forgets the login once Cloud rejects it", async () => {
  await launch();
  cloud = () => Response.json({ providers: [], plans: [] }, { status: 401 });
  await act(async () => { await expect(loadOverview()).rejects.toThrow(); });
  expect(host.textContent).not.toContain("Desktop");
  expect(app.login).toBeNull();
});

it("checks the account before unfinished setup, which depends on it", async () => {
  app.version = 1;
  await launch();
  expect(host.textContent).toContain("Try again");
  cloud = overview;
  await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === "Try again")!.click());
  expect(host.textContent).toContain("Set up your profile");
});

it("has no way in without a login", async () => {
  app.login = null;
  localStorage.setItem("carbon.local-only", "true");
  await launch();
  expect(host.textContent).not.toContain("Desktop");
  expect(host.textContent).not.toContain("Continue with Free");
});
