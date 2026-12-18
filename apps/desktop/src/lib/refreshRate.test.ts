import { afterEach, describe, expect, it, vi } from "vitest";
import { highRefreshRate, setHighRefreshRate } from "./refreshRate";

const native = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: native, convertFileSrc: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ emit: vi.fn(), listen: vi.fn() }));
vi.mock("@/lib/platform", async (real) => ({ ...(await real<object>()), IS_MAC: true }));

afterEach(() => {
  vi.unstubAllGlobals();
  native.mockReset();
});

describe("120 Hz rendering", () => {
  it("asks the Mac app, never a server", async () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    native.mockResolvedValue(true);
    expect(await setHighRefreshRate(true, true)).toBe(true);
    expect(native).toHaveBeenCalledExactlyOnceWith("set_high_refresh_rate", { enabled: true });
  });

  it("stays at 60 Hz off the Mac and in a browser", async () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    expect(await setHighRefreshRate(true, false)).toBe(false);
    vi.stubGlobal("window", {});
    expect(await setHighRefreshRate(true, true)).toBe(false);
    expect(native).not.toHaveBeenCalled();
  });

  it("reads a refused or failed call as 60 Hz", async () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    native.mockResolvedValueOnce(false);
    expect(await setHighRefreshRate(true, true)).toBe(false);
    native.mockRejectedValueOnce(new Error("no webview"));
    expect(await setHighRefreshRate(true, true)).toBe(false);
  });

  it("reads the stored pick from the app, and off where it cannot apply", async () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    native.mockResolvedValueOnce(true);
    expect(await highRefreshRate(true)).toBe(true);
    expect(native).toHaveBeenCalledExactlyOnceWith("high_refresh_rate", {});
    native.mockRejectedValueOnce(new Error("gone"));
    expect(await highRefreshRate(true)).toBe(false);
    expect(await highRefreshRate(false)).toBe(false);
  });
});
