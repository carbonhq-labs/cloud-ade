// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { LEVEL_KEY, webAnalyticsLevel } from "./analyticsPreference";

const invoke = vi.fn();
vi.mock("@/lib/transport", () => ({ invoke, isWebClient: () => true }));
const post = vi.fn(async (_url: string, _init: RequestInit) => {});
let web: typeof import("./webAnalytics");

beforeEach(async () => {
  vi.stubGlobal("fetch", post);
  vi.stubEnv("VITE_POSTHOG_KEY", "test");
  invoke.mockResolvedValue({ level: "full", locked: false });
  web = await import("./webAnalytics");
});

afterEach(() => {
  localStorage.clear();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("defaults to Full, keeps only fixed tags and counts, and sends no referrer", async () => {
  expect(webAnalyticsLevel()).toBe("full");
  web.sendFromWebClient("message_sent", {
    model: "custom", harness: "acp:custom", prompt: "secret", path: "main.rs", value: "private",
    delivery: "turn", files: 2, content: "mine", source: "forged", private_key: 4, secret_flag: true,
  });
  await vi.waitFor(() => expect(post).toHaveBeenCalledOnce());
  const request = post.mock.calls[0][1];
  expect(request.referrerPolicy).toBe("no-referrer");
  const props = JSON.parse(String(request.body)).properties;
  expect(props).not.toHaveProperty("model");
  expect(props).toMatchObject({ harness: "unknown", delivery: "turn", files: 2, source: "web_client" });
  expect(request.body).not.toMatch(/custom|secret|main.rs|private|mine|forged|secret_flag/);
});

it("checks browser and server limits live, including render errors and new metrics", async () => {
  localStorage.setItem(LEVEL_KEY, "off");
  web.webClientActiveDay();
  expect(localStorage.length).toBe(1);
  localStorage.setItem(LEVEL_KEY, "minimal");
  (await import("./analytics")).trackRenderError(new Error("secret"), "secret");
  web.sendFromWebClient("human_request_finished");
  web.sendFromWebClient("feature_used");
  await vi.dynamicImportSettled();
  expect(post).not.toHaveBeenCalled();
  web.webClientActiveDay();
  web.webClientActiveDay();
  web.sendFromWebClient("session_started", { model: "custom" });
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2));
  expect(post.mock.calls[1][1].body).not.toContain("model");
  localStorage.setItem(LEVEL_KEY, "full");
  invoke.mockResolvedValueOnce({ level: "minimal" });
  web.sendFromWebClient("human_request_finished");
  invoke.mockResolvedValueOnce({ level: "off", locked: true });
  web.sendFromWebClient("app_started");
  invoke.mockRejectedValueOnce(new Error("offline"));
  web.sendFromWebClient("app_started");
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(6));
  expect(post).toHaveBeenCalledTimes(2);
});

it("rechecks consent after the server answers", async () => {
  invoke.mockImplementationOnce(async () => {
    localStorage.setItem(LEVEL_KEY, "off");
    return { level: "full" };
  });
  web.sendFromWebClient("app_started");
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledOnce());
  expect(post).not.toHaveBeenCalled();
  expect(localStorage.length).toBe(1);
});
