import { afterEach, describe, expect, it, vi } from "vitest";
import { readRefreshRate, setHighRefreshRate } from "./refreshRate";

const native = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: native, convertFileSrc: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ emit: vi.fn(), listen: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  native.mockReset();
});

const inApp = () => vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });

describe("120 Hz rendering", () => {
  it("asks the Mac app, never a server", async () => {
    inApp();
    native.mockResolvedValue(true);
    expect(await setHighRefreshRate(true, true)).toBe(true);
    expect(native).toHaveBeenCalledExactlyOnceWith("set_high_refresh_rate", { enabled: true });
  });

  it("stays at 60 Hz off the Mac and in a browser", async () => {
    inApp();
    expect(await setHighRefreshRate(true, false)).toBe(false);
    vi.stubGlobal("window", {});
    expect(await setHighRefreshRate(true, true)).toBe(false);
    expect(await readRefreshRate(true)).toEqual({ enabled: false, available: false });
    expect(native).not.toHaveBeenCalled();
  });

  it("tells a WebKit without the API apart from a failed save", async () => {
    inApp();
    native.mockResolvedValueOnce(false);
    expect(await setHighRefreshRate(true, true)).toBe(false);
    native.mockRejectedValueOnce(new Error("settings.json is read-only"));
    await expect(setHighRefreshRate(true, true)).rejects.toThrow("read-only");
  });

  it("stores quick clicks in the order they were made", async () => {
    inApp();
    let finishFirst!: (v: boolean) => void;
    native.mockImplementationOnce(() => new Promise((r) => (finishFirst = r))).mockResolvedValueOnce(true);
    const first = setHighRefreshRate(true, true);
    const second = setHighRefreshRate(false, true);
    await Promise.resolve();
    expect(native).toHaveBeenCalledTimes(1);
    finishFirst(true);
    await Promise.all([first, second]);
    expect(native.mock.calls.map((c) => c[1])).toEqual([{ enabled: true }, { enabled: false }]);
  });

  it("does not let a failed save hold up the next one", async () => {
    inApp();
    native.mockRejectedValueOnce(new Error("busy")).mockResolvedValueOnce(true);
    const first = setHighRefreshRate(true, true).catch((e: Error) => e.message);
    expect(await setHighRefreshRate(false, true)).toBe(true);
    expect(await first).toBe("busy");
  });

  it("reads the stored pick and availability, unavailable when the app cannot answer", async () => {
    inApp();
    native.mockResolvedValueOnce({ enabled: true, available: true });
    expect(await readRefreshRate(true)).toEqual({ enabled: true, available: true });
    expect(native).toHaveBeenCalledExactlyOnceWith("high_refresh_rate", {});
    native.mockRejectedValueOnce(new Error("gone"));
    expect(await readRefreshRate(true)).toEqual({ enabled: false, available: false });
  });
});
