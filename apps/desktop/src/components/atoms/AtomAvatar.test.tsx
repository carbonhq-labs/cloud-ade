// @vitest-environment happy-dom
import { act } from "react";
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
// An idle molecule never settles: its painter always says it is still moving.
const paint = vi.hoisted(() => vi.fn((_ctx: unknown, _presence: string, _dt: number, _still: boolean, _snap?: boolean) => true));
vi.mock("./molecule", () => ({ molecule: () => paint }));

let frames = new Map<number, FrameRequestCallback>();
let nextFrame = 1;
let clock = 1000;
const flush = () => {
  const due = frames;
  frames = new Map();
  clock += 16;
  due.forEach((run) => run(clock));
};

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => { frames.set(nextFrame, run); return nextFrame++; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private readonly report: (entries: { isIntersecting: boolean }[]) => void) {}
    // Asynchronous, as a browser's is.
    observe() { queueMicrotask(() => this.report([{ isIntersecting: true }])); }
    disconnect() {}
  });
  HTMLCanvasElement.prototype.getContext = (() => ({ clearRect() {} })) as never;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  paint.mockClear();
});
afterEach(() => {
  setActive(true);
  vi.unstubAllGlobals();
});

const { default: AtomAvatar, StillAtomAvatar } = await import("./AtomAvatar");

it("paints a still avatar once without scheduling animation frames", async () => {
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<StillAtomAvatar look="carbon-blue" size={16} />));
  expect(paint.mock.calls.map(call => call.slice(1))).toEqual([["idle", 0, true]]);
  expect(frames.size).toBe(0);
  await act(async () => root.unmount());
});

type Presence = "idle" | "working" | "blocked";
async function mount(presence: Presence = "idle") {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<AtomAvatar look="carbon" presence={presence} size={24} railIcon />));
  return { root, rerender: (next: Presence) => act(async () => root.render(<AtomAvatar look="carbon" presence={next} size={24} railIcon />)) };
}

describe("AtomAvatar", () => {
  it("runs its idle loop while active and stops it outright while inactive", async () => {
    const { root } = await mount();
    flush();
    flush();
    expect(frames.size).toBe(1);
    setActive(false);
    flush(); // the frame already asked for paints once more and asks for none
    expect(frames.size).toBe(0);
    const painted = paint.mock.calls.length;
    flush();
    expect(paint.mock.calls.length).toBe(painted);
    await act(async () => root.unmount());
  });

  it("resumes on return with a zero step, so the motion does not jump", async () => {
    const { root } = await mount();
    flush();
    setActive(false);
    flush();
    clock += 60_000;
    paint.mockClear();
    setActive(true);
    expect(frames.size).toBe(1);
    flush();
    flush();
    const steps = paint.mock.calls.map(([, , dt]) => dt);
    expect(steps[0]).toBe(0);
    expect(steps[1]).toBeCloseTo(0.016);
    expect(frames.size).toBe(1);
    await act(async () => root.unmount());
  });

  // Snapping is for a presence the canvas has not shown yet; leaving in the
  // middle of a blend freezes it where it is.
  it("freezes on leaving mid-motion instead of snapping", async () => {
    const { root, rerender } = await mount();
    flush();
    await rerender("working");
    flush();
    paint.mockClear();
    setActive(false);
    flush();
    expect(paint.mock.calls.map((call) => call.slice(1))).toEqual([["working", 0, false, false]]);
    expect(frames.size).toBe(0);
    await act(async () => root.unmount());
  });

  it("paints a presence change while inactive, snapped, and schedules nothing", async () => {
    setActive(false);
    const { root, rerender } = await mount();
    // The observer's first report wakes one more frame; spend it, so the only
    // thing left to paint the change is the presence wake itself.
    await act(async () => {});
    flush();
    expect(frames.size).toBe(0);
    paint.mockClear();
    await rerender("blocked");
    expect(frames.size).toBe(1);
    flush();
    expect(paint.mock.calls.map((call) => call.slice(1))).toEqual([["blocked", 0, false, true]]);
    expect(frames.size).toBe(0);
    await act(async () => root.unmount());
  });
});
