import { createViewport, type Viewport } from "@ui-sdk/core";
import { describe, expect, it } from "vitest";
import { foldWheel, stepsOf, wheelFrame } from "./wheelFrame";

const box = { left: 30, top: 50, width: 900, height: 700 };
const surface = { getBoundingClientRect: () => box, clientHeight: box.height } as unknown as HTMLElement;

/** The SDK's viewport on a fake board, the way the editor builds it, so a fold can be checked against it. */
function sdkViewport(start: Viewport) {
  let state = { viewport: start };
  const viewport = createViewport<{ viewport: Viewport }>(
    { store: { get: () => state, set: (patch: Partial<typeof state>) => void (state = { ...state, ...patch }) } as never, onDestroy: () => {} },
    { key: "viewport", surface: () => surface, minZoom: () => 0.05, maxZoom: () => 16 },
  );
  return viewport;
}

const wheel = (deltaX: number, deltaY: number, ctrlKey = false, clientX = 400, clientY = 300, more: Partial<WheelEvent> = {}) =>
  ({ deltaX, deltaY, deltaMode: 0, ctrlKey, metaKey: false, clientX, clientY, preventDefault() {}, ...more }) as unknown as WheelEvent;

const steps = (events: WheelEvent[]) => stepsOf(events, surface);

const close = (a: Viewport, b: Viewport) => {
  expect(a.x).toBeCloseTo(b.x, 9);
  expect(a.y).toBeCloseTo(b.y, 9);
  expect(a.zoom).toBeCloseTo(b.zoom, 12);
};

describe("foldWheel", () => {
  it("lands where the SDK lands taking the same events one at a time", () => {
    const start = { x: 12, y: -40, zoom: 0.8 };
    const events = [
      wheel(8, -3),
      wheel(0, -1.5, true, 420, 310),
      wheel(0, -1.5, true, 425, 305),
      wheel(-12, 6),
      wheel(0, 80, true, 600, 200), // past the SDK's ±50 clamp
      wheel(3, 3),
    ];
    const sdk = sdkViewport(start);
    for (const e of events) sdk.wheel(e);
    close(foldWheel(start, steps(events), 0.05, 16), sdk.get());
  });

  it("stops at the zoom limits the way per-event zooming does", () => {
    const start = { x: 0, y: 0, zoom: 15.5 };
    const events = [wheel(0, -50, true), wheel(0, -50, true), wheel(0, 20, true)];
    const sdk = sdkViewport(start);
    for (const e of events) sdk.wheel(e);
    const folded = foldWheel(start, steps(events), 0.05, 16);
    close(folded, sdk.get());
    expect(folded.zoom).toBeLessThan(16);
  });

  it("sums pans", () => {
    expect(foldWheel({ x: 0, y: 0, zoom: 2 }, steps([wheel(5, 7), wheel(-2, 1)]), 0.05, 16)).toEqual({ x: -3, y: -8, zoom: 2 });
  });
});

describe("wheelFrame", () => {
  function frameQueue() {
    const queued = new Map<number, () => void>();
    let next = 1;
    return {
      frame: (run: () => void) => (queued.set(next, run), next++),
      cancel: (id: number) => void queued.delete(id),
      run() {
        const all = [...queued.values()];
        queued.clear();
        all.forEach((f) => f());
      },
      get size() {
        return queued.size;
      },
    };
  }

  it("writes once a frame with every event that frame held", () => {
    const f = frameQueue();
    const writes: number[][] = [];
    const w = wheelFrame((events) => writes.push(events.map((e) => e.deltaY)), f.frame, f.cancel);
    w.push(wheel(0, 1));
    w.push(wheel(0, 2));
    w.push(wheel(0, 3));
    expect(writes).toEqual([]);
    expect(f.size).toBe(1);
    f.run();
    expect(writes).toEqual([[1, 2, 3]]);
    w.push(wheel(0, 4));
    f.run();
    expect(writes).toEqual([[1, 2, 3], [4]]);
  });

  it("asks for no frame while nothing is held", () => {
    const f = frameQueue();
    const w = wheelFrame(() => {}, f.frame, f.cancel);
    expect(f.size).toBe(0);
    w.push(wheel(0, 1));
    f.run();
    expect(f.size).toBe(0);
  });

  it("drops what it held on cancel", () => {
    const f = frameQueue();
    const writes: number[][] = [];
    const w = wheelFrame((events) => writes.push(events.map((e) => e.deltaY)), f.frame, f.cancel);
    w.push(wheel(0, 1));
    w.cancel();
    f.run();
    expect(writes).toEqual([]);
    expect(f.size).toBe(0);
  });

  /**
   * Plays events through the frame queue and the SDK side by side, and checks at every frame that
   * the view drawn is the one per-event writes would have left: no lag, no jump, at any frame.
   */
  function sameEveryFrame(start: Viewport, frames: WheelEvent[][]) {
    const f = frameQueue();
    let view = start;
    const w = wheelFrame((events) => (view = foldWheel(view, steps(events), 0.05, 16)), f.frame, f.cancel);
    const sdk = sdkViewport(start);
    for (const events of frames) {
      for (const e of events) {
        sdk.wheel(e);
        w.push(e);
      }
      f.run();
      close(view, sdk.get());
    }
  }

  it("draws a momentum pan where per-event writes draw it, frame by frame", () => {
    // A flick: a burst of large deltas, several per frame, decaying to a trail of one or none per frame.
    const frames: WheelEvent[][] = [];
    let speed = 60;
    for (let i = 0; i < 90; i++) {
      const perFrame = i < 10 ? 3 : i < 40 ? 2 : i % 3 ? 1 : 0;
      frames.push(Array.from({ length: perFrame }, () => wheel(speed * 0.3, speed, false, 500, 400)));
      speed *= 0.95;
    }
    sameEveryFrame({ x: 40, y: -200, zoom: 0.5 }, frames);
  });

  it("draws a pinch where per-event writes draw it, frame by frame, pointer moving", () => {
    const frames: WheelEvent[][] = [];
    for (let i = 0; i < 60; i++) {
      const perFrame = 1 + (i % 3);
      frames.push(Array.from({ length: perFrame }, (_, k) => wheel(0, i < 30 ? -4 : 3, true, 400 + i + k, 300 - i)));
    }
    sameEveryFrame({ x: -100, y: 60, zoom: 1 }, frames);
  });

  it("keeps a pinch and a pan in one frame in the order they came", () => {
    sameEveryFrame({ x: 0, y: 0, zoom: 1 }, [[wheel(0, -10, true, 300, 200), wheel(20, 5), wheel(0, 8, true, 310, 210)]]);
  });

  it("reads lines, pages and ⌘ the way the SDK does", () => {
    const lines = { deltaMode: 1 } as Partial<WheelEvent>,
      pages = { deltaMode: 2 } as Partial<WheelEvent>,
      meta = { metaKey: true } as Partial<WheelEvent>;
    sameEveryFrame({ x: 10, y: 20, zoom: 1 }, [
      [wheel(1, 3, false, 400, 300, lines), wheel(-2, 1, false, 400, 300, lines)],
      [wheel(0, 0.05, false, 400, 300, pages)],
      [wheel(0, -6, false, 420, 280, meta), wheel(0, -2, false, 430, 270, meta)],
      [wheel(0, -1, false, 440, 260, { ...lines, ...meta })],
    ]);
  });
});
