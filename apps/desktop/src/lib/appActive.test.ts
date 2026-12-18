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

let hidden = false;
Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });

const { isAppActive, onAppActiveChange } = await import("@/lib/appActive");

const setFocused = (next: boolean) => {
  focus.focused = next;
  focus.listeners.forEach((listener) => listener(next));
};
const setHidden = (next: boolean) => {
  hidden = next;
  document.dispatchEvent(new Event("visibilitychange"));
};
const inactiveMark = () => document.documentElement.hasAttribute("data-app-inactive");

describe("appActive", () => {
  const heard: boolean[] = [];
  let off = () => {};
  beforeEach(() => { heard.length = 0; off = onAppActiveChange((v) => heard.push(v)); });
  afterEach(() => { off(); setFocused(true); setHidden(false); });

  it("starts active with no mark on <html> when focused and visible", () => {
    expect(isAppActive()).toBe(true);
    expect(inactiveMark()).toBe(false);
  });

  it("goes inactive on blur and back on focus, marking <html>", () => {
    setFocused(false);
    expect([isAppActive(), inactiveMark()]).toEqual([false, true]);
    setFocused(true);
    expect([isAppActive(), inactiveMark()]).toEqual([true, false]);
    expect(heard).toEqual([false, true]);
  });

  it("goes inactive while the document is hidden, even focused", () => {
    setHidden(true);
    expect(isAppActive()).toBe(false);
    setHidden(false);
    expect(isAppActive()).toBe(true);
    expect(heard).toEqual([false, true]);
  });

  it("needs both to come back, and reports each change once", () => {
    setFocused(false);
    setHidden(true);
    setFocused(true);
    expect(isAppActive()).toBe(false);
    setHidden(false);
    expect(isAppActive()).toBe(true);
    expect(heard).toEqual([false, true]);
  });
});
