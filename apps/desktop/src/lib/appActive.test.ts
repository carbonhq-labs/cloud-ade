// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const focus = vi.hoisted(() => ({ focused: true, listeners: new Set<(v: boolean) => void>() }));
vi.mock("@/lib/focus", () => ({
  isWindowFocused: () => focus.focused,
  onFocusChange: (listener: (v: boolean) => void) => {
    focus.listeners.add(listener);
    return () => focus.listeners.delete(listener);
  },
}));
// The app's answer to `app_active`: a bool from AppKit, or null where it has none.
// `later`, when set, holds that answer back until the test lets it go.
const app = vi.hoisted(() => ({
  answer: null as boolean | null,
  later: null as Promise<boolean | null> | null,
  emit: (_: boolean, _server = "local") => {},
}));
vi.mock("@/lib/transport", () => ({
  LOCAL: "local",
  listen: async (event: string, handler: (e: { payload: boolean; server: string }) => void) => {
    if (event === "app_active_changed") app.emit = (payload, server = "local") => handler({ payload, server });
    return () => {};
  },
  invoke: async (cmd: string) => (cmd === "app_active" ? (app.later ?? app.answer) : null),
}));

let hidden = false;
Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });

const setFocused = (next: boolean) => {
  focus.focused = next;
  focus.listeners.forEach((listener) => listener(next));
};
const setHidden = (next: boolean) => {
  hidden = next;
  document.dispatchEvent(new Event("visibilitychange"));
};
const inactiveMark = () => document.documentElement.hasAttribute("data-app-inactive");

/// A fresh copy of the module, once its read of `app_active` has landed.
async function load(answer: boolean | null) {
  vi.resetModules();
  focus.listeners.clear();
  app.answer = answer;
  const mod = await import("@/lib/appActive");
  await new Promise((resolve) => setTimeout(resolve, 0));
  const heard: boolean[] = [];
  mod.onAppActiveChange((v) => heard.push(v));
  return { ...mod, heard };
}

beforeEach(() => { focus.focused = true; hidden = false; app.later = null; });
afterEach(() => { focus.listeners.clear(); });

describe("appActive, where the app cannot say (window focus)", () => {
  it("starts active with no mark on <html> when focused and visible", async () => {
    const { isAppActive } = await load(null);
    expect(isAppActive()).toBe(true);
    expect(inactiveMark()).toBe(false);
  });

  it("goes inactive on blur and back on focus, marking <html>", async () => {
    const { isAppActive, heard } = await load(null);
    setFocused(false);
    expect([isAppActive(), inactiveMark()]).toEqual([false, true]);
    setFocused(true);
    expect([isAppActive(), inactiveMark()]).toEqual([true, false]);
    expect(heard).toEqual([false, true]);
  });

  it("goes inactive while the document is hidden, even focused", async () => {
    const { isAppActive, heard } = await load(null);
    setHidden(true);
    expect(isAppActive()).toBe(false);
    setHidden(false);
    expect(isAppActive()).toBe(true);
    expect(heard).toEqual([false, true]);
  });

  it("needs both to come back, and reports each change once", async () => {
    const { isAppActive, heard } = await load(null);
    setFocused(false);
    setHidden(true);
    setFocused(true);
    expect(isAppActive()).toBe(false);
    setHidden(false);
    expect(isAppActive()).toBe(true);
    expect(heard).toEqual([false, true]);
  });
});

describe("appActive on a Mac (NSApp.isActive)", () => {
  // Carbon's own open panel, a sheet or a detached Web Inspector takes key
  // from the window while the reader is still in Carbon.
  it("stays active when the window loses key to one of Carbon's own panels", async () => {
    const { isAppActive, heard } = await load(true);
    setFocused(false);
    expect([isAppActive(), inactiveMark()]).toEqual([true, false]);
    expect(heard).toEqual([]);
  });

  it("follows the app leaving and coming back", async () => {
    const { isAppActive, heard } = await load(true);
    app.emit(false);
    expect([isAppActive(), inactiveMark()]).toEqual([false, true]);
    app.emit(true);
    expect(isAppActive()).toBe(true);
    expect(heard).toEqual([false, true]);
  });

  it("reads the app's answer at start, over a window that has no focus yet", async () => {
    focus.focused = false;
    const { isAppActive } = await load(true);
    expect(isAppActive()).toBe(true);
  });

  // The read answered with what AppKit said before the change; the event is newer.
  it("keeps a change that lands before the start-up read answers", async () => {
    let answer!: (now: boolean) => void;
    app.later = new Promise((resolve) => { answer = resolve; });
    const { isAppActive } = await load(null);
    app.emit(false);
    answer(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect([isAppActive(), inactiveMark()]).toEqual([false, true]);
  });

  // Every connected server's events arrive on one listener; only This Mac's
  // app speaks for whether Carbon is in front.
  it("ignores an app_active_changed from another server", async () => {
    const { isAppActive, heard } = await load(true);
    app.emit(false, "cloud-1");
    expect(isAppActive()).toBe(true);
    expect(heard).toEqual([]);
  });

  it("still goes inactive while the document is hidden", async () => {
    const { isAppActive } = await load(true);
    setHidden(true);
    expect(isAppActive()).toBe(false);
    setHidden(false);
  });
});
