// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke, isWebClient } from "@/lib/transport";
import ResourceSettings from "./ResourceSettings";

vi.mock("@/lib/transport", () => ({ invoke: vi.fn(), LOCAL: "local", isWebClient: vi.fn() }));

const reading = {
  cores: 4, cpu: 0.25, memory: [4e9, 8e9], disk: [12e9, 256e9], bytesPerSecond: [1e6, 2000],
  server: { count: 1, cpu: 0.02, memory: 2e8 }, children: { count: 3, cpu: 0.1, memory: 1e9 },
};
let root: ReturnType<typeof createRoot>;
let visible: (inView: boolean) => void;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
      visible = isIntersecting => callback([{ isIntersecting }]);
    }
    observe() {}
    disconnect() {}
  });
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.mocked(invoke).mockResolvedValue(reading);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("samples only the desktop in view, bounds history and starts over after a pause", async () => {
  await act(async () => root.render(<ResourceSettings />));
  expect(invoke).not.toHaveBeenCalled();
  await act(async () => visible(true));
  expect(invoke).toHaveBeenCalledWith("resource_usage", { reset: true }, "local");
  expect(document.body.textContent).toContain("12 GB free of 256 GB");
  expect(document.body.textContent).toContain("Child processes (3)");
  await act(async () => { await vi.advanceTimersByTimeAsync(70_000); });
  expect(document.querySelector("svg path[fill=none]")?.getAttribute("d")?.split("L")).toHaveLength(30);
  const count = vi.mocked(invoke).mock.calls.length;
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
  expect(invoke).toHaveBeenCalledTimes(count);
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(invoke).toHaveBeenLastCalledWith("resource_usage", { reset: true }, "local");
  visible(false);
  await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
  expect(invoke).toHaveBeenCalledTimes(count + 1);
});

it("ignores an in-flight reply after leaving the section", async () => {
  let finish!: (value: typeof reading) => void;
  vi.mocked(invoke).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await act(async () => root.render(<ResourceSettings />));
  visible(true);
  visible(false);
  await act(async () => finish(reading));
  expect(document.querySelector("table")).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});

it("does not ask a remote browser server for local counters", async () => {
  vi.mocked(isWebClient).mockReturnValue(true);
  await act(async () => root.render(<ResourceSettings />));
  expect(document.body.textContent).toContain("desktop app");
  expect(invoke).not.toHaveBeenCalled();
});
