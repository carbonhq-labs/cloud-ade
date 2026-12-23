// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

vi.hoisted(() => {
  vi.stubEnv("VITE_CARBON_CLOUD_URL", "http://127.0.0.1:4719");
  Object.defineProperty(navigator, "userAgent", { value: "Macintosh", configurable: true });
  Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
});
const written: unknown[] = [];
vi.mock("@/lib/transport", async (original) => ({
  ...await original<typeof import("@/lib/transport")>(),
  listen: async () => () => {},
  invoke: async (cmd: string, args: { write?: boolean; feedback?: unknown }) => {
    if (cmd === "mac_cloud_session") return args.write ? null : "token";
    if (cmd === "set_pr_feedback") written.push(args.feedback);
    return null;
  },
}));

afterEach(() => vi.unstubAllGlobals());

const overview = { user: { id: "sam", name: "Sam" }, workspaces: [{ id: "studio", plan: "plus", projects: [], machines: [],
  git: { saved: true, pull: "draft", ci: false } }], plans: [], versions: {}, connections: [], agents: {}, compute: false };

/// One launch of the app: fresh modules over the same storage.
async function launch(online: boolean) {
  vi.resetModules();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async () => {
    if (!online) throw new TypeError("offline");
    return Response.json(overview);
  });
  const cloud = await import("@/lib/workspaceCloud");
  const prefs = await import("@/lib/agentPreferences");
  const { usePrFeedbackSync } = await import("@/lib/prFeedback");
  let account!: ReturnType<typeof cloud.useCloudAccount>;
  function Probe() { usePrFeedbackSync(); account = cloud.useCloudAccount(); return null; }
  await cloud.restoreCloudSession();
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  await act(async () => { await cloud.loadOverview().catch(() => {}); });
  return { cloud, prefs, id: () => cloud.accountId(account), end: () => act(async () => root.unmount()) };
}

it("keeps the account's settings through an offline launch and drops them on sign-out", async () => {
  const first = await launch(true);
  expect(first.id()).toBe("sam");
  localStorage.setItem(first.prefs.agentKey("sam"), JSON.stringify({ git: true, prefix: "team", pr: { human: false } }));
  await first.end();

  written.length = 0;
  const offline = await launch(false);
  expect(offline.id()).toBe("sam");
  expect(written).toEqual([expect.objectContaining({ human: false, ci: false })]);
  const prompt = offline.prefs.firstPrompt("Hi", offline.id(), "local:/app");
  expect(prompt).toContain("team/");
  expect(prompt).toContain("as drafts");
  await act(async () => { await offline.cloud.signOut().catch(() => {}); });
  expect(offline.id()).toBeUndefined();
  await offline.end();
});
