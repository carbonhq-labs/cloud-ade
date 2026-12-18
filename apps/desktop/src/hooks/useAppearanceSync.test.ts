// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { startSync } from "./useAppearanceSync";
import { setMode, setTheme, themeStore } from "./useTheme";
import { useDiffView } from "@/lib/viewPreferences";
import { request } from "@/lib/workspaceCloud";

vi.mock("@/lib/workspaceCloud", () => ({ request: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  localStorage.clear();
});

it("loads account settings first and merges an unrelated remote change before uploading", async () => {
  vi.useFakeTimers();
  const api = vi.mocked(request);
  const remote = { preferences: { name: "github", mode: "light", layout: "unified" }, active: null, revision: 1 };
  api.mockResolvedValueOnce(remote)
    .mockResolvedValueOnce({ ...remote, revision: 2, preferences: { ...remote.preferences, layout: "split" } })
    .mockResolvedValueOnce({ revision: 3 });
  const stop = startSync("a");
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(themeStore.get().name).toBe("github");
    expect(api).toHaveBeenCalledTimes(1);
    setMode("dark");
    await vi.advanceTimersByTimeAsync(400);
    expect(api).toHaveBeenLastCalledWith("appearance", {
      owner: "a", op: "write", revision: 2, active: null,
      preferences: { name: "github", mode: "dark", layout: "split" },
    });
    expect(useDiffView.get()).toBe("split");
  } finally { stop(); }
});

it("ignores an account read that completes after sync stops", async () => {
  setTheme("oled");
  vi.mocked(request).mockResolvedValue({ preferences: { name: "linear" }, revision: 2, active: null });
  const stop = startSync("b");
  stop();
  await Promise.resolve();
  expect(themeStore.get().name).toBe("oled");
});
