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
  vi.stubGlobal("navigator", { platform: "MacIntel" });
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

/// A frame queue the test steps by hand, and an element holding only `dataset`.
function harness() {
  let frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  const frame = () => {
    const due = frames;
    frames = [];
    for (const cb of due) cb(0);
  };
  return { el: { dataset: {} } as HTMLElement, frame };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

// DESIGN.md's order, coming out: the attribute leaves at once, and the glass
// only after two frames, once the opaque body has painted.
it("clears the glass two frames after the attribute leaves", async () => {
  const { el, frame } = harness();
  el.dataset.vibrancy = "";
  const { syncGlass } = await import("./useGlass");

  syncGlass(el, false, "default", "dark");
  expect(el.dataset.vibrancy).toBeUndefined();
  frame();
  expect(win.clearEffects).not.toHaveBeenCalled();
  frame();
  expect(win.clearEffects).toHaveBeenCalledOnce();
});

// Going back in: the attribute waits for the material. Carbon dark to Catppuccin to
// Gruvbox inside one round trip found the glass already marked on, and the old
// early return let the second switch stamp vibrancy over no material.
it("stamps vibrancy only once the material has landed, across a second switch", async () => {
  session["carbon.glass"] = "off";
  const { el } = harness();
  const material = deferred();
  win.setEffects.mockImplementationOnce(() => material.promise);
  const { syncGlass } = await import("./useGlass");

  const leave = syncGlass(el, false, "catppuccin", "dark");
  await settle();
  leave();
  syncGlass(el, false, "gruvbox", "dark");
  await settle();
  expect(el.dataset.vibrancy).toBeUndefined();

  material.resolve();
  await settle();
  expect(el.dataset.vibrancy).toBe("");
  expect(win.setEffects).toHaveBeenCalledOnce();
});
