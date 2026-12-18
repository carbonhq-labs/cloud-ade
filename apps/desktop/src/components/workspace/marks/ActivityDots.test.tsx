// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const css = readFileSync(resolve(__dirname, "activity-dots.css"), "utf8");

const app = vi.hoisted(() => ({ active: true, listeners: new Set<(v: boolean) => void>() }));
vi.mock("@/lib/appActive", () => ({
  isAppActive: () => app.active,
  onAppActiveChange: (listener: (v: boolean) => void) => {
    app.listeners.add(listener);
    return () => app.listeners.delete(listener);
  },
}));
const setActive = (next: boolean) => {
  app.active = next;
  app.listeners.forEach((listener) => listener(next));
};

// The document timeline, by hand.
let time = 0;
Object.defineProperty(document, "timeline", { configurable: true, value: { get currentTime() { return time; } } });
// happy-dom runs no animations: each mark gets one stand-in whose seeks are recorded.
const seeks: number[] = [];
(Element.prototype as unknown as { getAnimations: () => unknown[] }).getAnimations = () => [{
  set currentTime(at: number) { seeks.push(at); },
}];
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { ActivityDots, dotClock } = await import("./ActivityDots");
const { motions } = await import("./dotMotions");

describe("dotClock", () => {
  it("freezes while paused and resumes from the same instant, with no jump", () => {
    const clock = dotClock();
    expect(clock.at(1000)).toBe(1000);
    clock.pause(1000);
    expect(clock.at(5000)).toBe(1000);
    clock.resume(5000);
    expect(clock.at(5000)).toBe(1000);
    expect(clock.at(5016)).toBe(1016);
  });

  it("ignores a second pause and a resume that never paused", () => {
    const clock = dotClock();
    clock.resume(10);
    clock.pause(100);
    clock.pause(400);
    clock.resume(500);
    expect(clock.at(600)).toBe(200);
  });
});

describe("ActivityDots", () => {
  afterEach(() => setActive(true));

  // The CSS half of the pause: the attribute on <html> holds both kinds of
  // mark, over the inline play state the component writes.
  it("pauses both animated parts under data-app-inactive", () => {
    const rule = css.match(/([^{}]*)\{\s*animation-play-state:\s*paused\s*!important;?\s*\}/);
    expect(rule?.[1]).toContain(":root[data-app-inactive] .thread-matrix .dot-strip");
    expect(rule?.[1]).toContain(":root[data-app-inactive] .thread-matrix .dot-trail g");
  });

  it("seeks a mark mounted while paused to the paused instant, and later ones past it", async () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    const motion = motions.working[0];
    time = 1000;
    setActive(false);
    time = 9000;
    seeks.length = 0;
    await act(async () => root.render(<ActivityDots state="working" motion={motion} />));
    expect(new Set(seeks)).toEqual(new Set([1000]));
    time = 9500;
    setActive(true);
    time = 9600;
    seeks.length = 0;
    await act(async () => root.render(<ActivityDots state="working" motion={motion} speed={2} />));
    expect(new Set(seeks)).toEqual(new Set([1100]));
    await act(async () => root.unmount());
  });
});
