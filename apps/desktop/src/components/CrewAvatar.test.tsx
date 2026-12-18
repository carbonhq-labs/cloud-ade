// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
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
vi.mock("bot-avatars", async (original) => {
  const real = await original<typeof import("bot-avatars")>();
  return { ...real, holdBotAvatarFrames: vi.fn(real.holdBotAvatarFrames) };
});
const setActive = (next: boolean) => {
  app.active = next;
  app.listeners.forEach((listener) => listener(next));
};

// Frames by hand: `flush` runs what is queued, as one display refresh would.
let frames = new Map<number, FrameRequestCallback>();
let nextFrame = 1;
let clock = 0;
const flush = () => {
  const due = frames;
  frames = new Map();
  clock += 16;
  due.forEach((run) => run(clock));
};

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => { frames.set(nextFrame, run); return nextFrame++; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  // Every character is on screen, and draws into a canvas that takes any call.
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private readonly report: (entries: { isIntersecting: boolean }[]) => void) {}
    observe() { this.report([{ isIntersecting: true }]); }
    unobserve() {}
    disconnect() {}
  });
  const sink: unknown = new Proxy(() => sink, { get: (_, key) => (key === "canvas" ? document.createElement("canvas") : sink), apply: () => sink });
  HTMLCanvasElement.prototype.getContext = (() => sink) as never;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => {
  setActive(true);
  vi.unstubAllGlobals();
});

describe("CrewAvatar", () => {
  it("holds the shared loop while Carbon is inactive and releases it on return", async () => {
    const hold = vi.mocked((await import("bot-avatars")).holdBotAvatarFrames);
    await import("./CrewAvatar");
    expect(hold.mock.calls).toEqual([[false]]);
    hold.mockClear();
    setActive(false);
    setActive(true);
    expect(hold.mock.calls.map(([held]) => held)).toEqual([true, false]);
  });

  // A state change sets only the character's target: held, the old state
  // would stay drawn. The loop runs for one morph, then holds again.
  it("lets one morph play after a state change while inactive", async () => {
    vi.useFakeTimers();
    const hold = vi.mocked((await import("bot-avatars")).holdBotAvatarFrames);
    const { default: CrewAvatar } = await import("./CrewAvatar");
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(CrewAvatar, { sessionId: "s1", state: "working" })));
    setActive(false);
    hold.mockClear();
    await act(async () => root.render(createElement(CrewAvatar, { sessionId: "s1", state: "done" })));
    expect(hold.mock.calls).toEqual([[false]]);
    const { MORPH_MS } = await import("./CrewAvatar");
    await act(async () => { vi.advanceTimersByTime(MORPH_MS - 1); });
    expect(hold.mock.calls).toEqual([[false]]);
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(hold.mock.calls).toEqual([[false], [true]]);
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
  });

  // On the library's own sim: every blend lands inside the window a morph is
  // let run, at 60 fps with the release's first frame stepping by zero. 500ms
  // stopped working -> sleeping about a third of the way.
  it("lets every state change finish its blend before holding again", async () => {
    const { BotAvatarSim } = await import("bot-avatars");
    const { MORPH_MS } = await import("./CrewAvatar");
    const states = ["default", "working", "sleeping"] as const;
    for (const from of states) {
      for (const to of states) {
        if (from === to) continue;
        const sim = new BotAvatarSim(0.5, from);
        sim.setState(to);
        for (let frame = 1; frame < Math.floor(MORPH_MS / 16); frame++) sim.update(0.016);
        expect([from, to, sim.pose.w]).toEqual([from, to, states.map((s) => (s === to ? 1 : 0))]);
      }
    }
  });

  // The patch itself, on the real library: a held loop requests no frame at
  // all, and a released one starts again on the next refresh.
  it("stops the library's frame loop outright while held", async () => {
    const { BotAvatar, holdBotAvatarFrames } = await import("bot-avatars");
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(BotAvatar, { size: 24, seed: 1 })));
    flush();
    expect(frames.size).toBe(1);
    holdBotAvatarFrames(true);
    expect(frames.size).toBe(0);
    flush();
    expect(frames.size).toBe(0);
    holdBotAvatarFrames(false);
    expect(frames.size).toBe(1);
    await act(async () => root.unmount());
    host.remove();
  });

  // The published index.d.ts is CRLF; a hunk in LF no longer matches it byte
  // for byte, and the repo's text=auto would strip the CRs on commit.
  it("keeps the patch's index.d.ts hunk in CRLF", () => {
    const patch = readFileSync(resolve(__dirname, "../../../../patches/bot-avatars@0.2.2.patch"), "latin1");
    const hunk = patch.slice(patch.indexOf("diff --git a/dist/index.d.ts"), patch.indexOf("diff --git a/dist/index.es.js"));
    const body = hunk.split("\n").filter((line) => /^[+ -](?![+-]{2} )/.test(line));
    expect(body.length).toBeGreaterThan(3);
    expect(body.filter((line) => !line.endsWith("\r"))).toEqual([]);
  });
});
