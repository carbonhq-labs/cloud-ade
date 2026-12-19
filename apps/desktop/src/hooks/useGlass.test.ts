import { readFileSync } from "node:fs";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

const win = { setEffects: vi.fn(async () => {}), clearEffects: vi.fn(async () => {}) };
vi.mock("@tauri-apps/api/window", async (actual) => ({
  ...(await actual<typeof import("@tauri-apps/api/window")>()),
  getCurrentWindow: () => win,
}));
vi.mock("@/lib/transport", () => ({ invoke: vi.fn(async () => {}) }));

let session: Record<string, string>;

beforeEach(() => {
  session = {};
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => session[k] ?? null,
    setItem: (k: string, v: string) => void (session[k] = v),
  });
  // `pageFill`'s canvas; no 2D context answers black.
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => null }) });
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

// A reload re-runs this module while the native window keeps its state. Read
// as glass, the first `setGlass(true)` after one returned early, and a theme
// switched during the reload left the window see-through with no material.
it("puts the material back after a reload that found it out", async () => {
  (await import("./useGlass")).setGlass(false);
  expect(session["carbon.glass"]).toBe("off");

  vi.resetModules();
  const reloaded = await import("./useGlass");
  await reloaded.setGlass(true);
  expect(win.setEffects).toHaveBeenCalledTimes(1);
});

it("matches the material tauri.conf.json opens the window with", async () => {
  const { MATERIAL } = await import("./useGlass");
  const conf = JSON.parse(readFileSync(new URL("../../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
  const effects = conf.app.windows[0].windowEffects;
  expect({ effects: [...MATERIAL.effects], state: MATERIAL.state }).toEqual(effects);
});
