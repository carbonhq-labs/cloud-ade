// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { invoke, isWebClient } from "@/lib/transport";
import { startSurveys, stopSurveys } from "@/lib/surveys";
import { webAnalyticsLevel } from "@/lib/analyticsPreference";
import TelemetrySettings from "./TelemetrySettings";

vi.mock("@/lib/transport", () => ({ invoke: vi.fn(), isWebClient: vi.fn() }));
vi.mock("@/lib/surveys", () => ({ startSurveys: vi.fn(), stopSurveys: vi.fn() }));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const render = () => act(async () => root.render(<TelemetrySettings />));
const radio = (level: string) => host.querySelector<HTMLInputElement>(`input[value="${level}"]`)!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(invoke).mockResolvedValue({ level: "full", locked: false });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("saves the machine preference and updates surveys without reloading", async () => {
  await render();
  expect(host.querySelector('[data-setting="Analytics"]')).toBeTruthy();
  expect(radio("full").checked).toBe(true);
  expect(JSON.parse(host.querySelector("pre")!.textContent!)).toEqual({
    event: "human_request_finished",
    properties: {
      harness: "codex", queued: false, outcome: "success", failure: "none",
      first_output: "1_5s", elapsed: "15_60s", tools: "2_5",
    },
  });
  await act(async () => radio("minimal").click());
  expect(invoke).toHaveBeenLastCalledWith("set_analytics_level", { level: "minimal" });
  expect(stopSurveys).toHaveBeenCalledOnce();
  await act(async () => radio("full").click());
  expect(startSurveys).toHaveBeenCalledOnce();
  vi.mocked(invoke).mockRejectedValueOnce(new Error("disk full"));
  await act(async () => radio("off").click());
  expect(radio("full").checked).toBe(true);
  expect(host.querySelector('[role="alert"]')).toBeTruthy();
});

it("explains the stronger environment opt-out", async () => {
  vi.mocked(invoke).mockResolvedValue({ level: "off", locked: true });
  await render();
  expect(radio("off").checked).toBe(true);
  expect(host.querySelector("fieldset")?.disabled).toBe(true);
  expect(host.textContent).toContain("CARBON_NO_ANALYTICS");
});

it("changes the browser preference without writing the server's settings", async () => {
  vi.mocked(isWebClient).mockReturnValue(true);
  await render();
  await act(async () => radio("off").click());
  expect(webAnalyticsLevel()).toBe("off");
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(startSurveys).not.toHaveBeenCalled();
});
