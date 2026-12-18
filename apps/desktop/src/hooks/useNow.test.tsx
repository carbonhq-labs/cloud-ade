// @vitest-environment happy-dom
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

// One ResizeObserver per clock, reported by hand: `resize(0)` is its pane
// hidden with `display: none`, `resize(40)` shown again.
let observed: { report: (entries: { contentRect: { width: number; height: number } }[]) => void; target: Element } | null;
class FakeResizeObserver {
  constructor(private readonly report: (entries: { contentRect: { width: number; height: number } }[]) => void) {}
  observe(target: Element) { observed = { report: this.report, target }; }
  disconnect() { observed = null; }
}
const resize = (size: number) => observed!.report([{ contentRect: { width: size, height: size } }]);

const { useNow } = await import("./useNow");

const renders: number[] = [];
function Clock() {
  const span = useRef<HTMLSpanElement>(null);
  const now = useNow(true, span);
  renders.push(now);
  // Inline, as a browser computes a bare span; happy-dom does not.
  return <div><span ref={span} style={{ display: "inline" }}>{now}</span></div>;
}

let root: ReturnType<typeof createRoot>;
beforeEach(async () => {
  vi.useFakeTimers({ now: 0 });
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  renders.length = 0;
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Clock />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  setActive(true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/// Runs `step` outside `act`, which would flush any render it scheduled and hide
/// whether the clock was read synchronously.
function bare(step: () => void) {
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  env.IS_REACT_ACT_ENVIRONMENT = false;
  try { step(); } finally { env.IS_REACT_ACT_ENVIRONMENT = true; }
}

const tick = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
const last = () => renders[renders.length - 1];

describe("useNow", () => {
  it("ticks every second while active", async () => {
    await tick(3000);
    expect(last()).toBe(3000);
  });

  it("observes the nearest element with a box, never the inline span", () => {
    expect(observed?.target.tagName).toBe("DIV");
  });

  it("stops while Carbon is inactive and reads the clock at once on return", async () => {
    await tick(1000);
    await act(async () => setActive(false));
    const count = renders.length;
    await tick(60_000);
    expect(renders.length).toBe(count);
    expect(vi.getTimerCount()).toBe(0);
    // Synchronous on return, not on the next tick or the next render.
    bare(() => {
      setActive(true);
      expect(last()).toBe(61_000);
    });
    await tick(1000);
    expect(last()).toBe(62_000);
  });

  it("stops in a hidden pane and reads the clock at once when shown", async () => {
    await act(async () => resize(40));
    await act(async () => resize(0));
    const count = renders.length;
    await tick(10_000);
    expect(renders.length).toBe(count);
    expect(vi.getTimerCount()).toBe(0);
    bare(() => {
      resize(40);
      expect(last()).toBe(10_000);
    });
    await tick(1000);
    expect(last()).toBe(11_000);
  });

  it("stays stopped in a hidden pane when Carbon comes back", async () => {
    await act(async () => resize(0));
    await act(async () => setActive(false));
    await act(async () => setActive(true));
    expect(vi.getTimerCount()).toBe(0);
  });
});
