import { createViewport, type Viewport } from "@ui-sdk/core";
import { describe, expect, it } from "vitest";
import { foldWheel, wheelFrame, type WheelStep } from "./wheelFrame";

const box = { left: 30, top: 50, width: 900, height: 700 };

/** The SDK's viewport on a fake board, the way the editor builds it, so a fold can be checked against it. */
function sdkViewport(start: Viewport) {
  let state = { viewport: start };
  const surface = { getBoundingClientRect: () => box, clientHeight: box.height } as unknown as HTMLElement;
  const viewport = createViewport<{ viewport: Viewport }>(
    { store: { get: () => state, set: (patch: Partial<typeof state>) => void (state = { ...state, ...patch }) } as never, onDestroy: () => {} },
    { key: "viewport", surface: () => surface, minZoom: () => 0.05, maxZoom: () => 16 },
  );
  return viewport;
}

const wheel = (deltaX: number, deltaY: number, ctrlKey = false, clientX = 400, clientY = 300) =>
  ({ deltaX, deltaY, deltaMode: 0, ctrlKey, metaKey: false, clientX, clientY, preventDefault() {} }) as unknown as WheelEvent;

const stepOf = (e: WheelEvent): WheelStep => ({ dx: e.deltaX, dy: e.deltaY, zoom: e.ctrlKey, x: e.clientX - box.left, y: e.clientY - box.top });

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
    close(foldWheel(start, events.map(stepOf), 0.05, 16), sdk.get());
  });

  it("stops at the zoom limits the way per-event zooming does", () => {
    const start = { x: 0, y: 0, zoom: 15.5 };
    const events = [wheel(0, -50, true), wheel(0, -50, true), wheel(0, 20, true)];
    const sdk = sdkViewport(start);
    for (const e of events) sdk.wheel(e);
    const folded = foldWheel(start, events.map(stepOf), 0.05, 16);
    close(folded, sdk.get());
    expect(folded.zoom).toBeLessThan(16);
  });

  it("sums pans", () => {
    expect(foldWheel({ x: 0, y: 0, zoom: 2 }, [stepOf(wheel(5, 7)), stepOf(wheel(-2, 1))], 0.05, 16)).toEqual({ x: -3, y: -8, zoom: 2 });
  });
});

describe("wheelFrame", () => {
  function frames() {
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
    const f = frames();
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
    const f = frames();
    const w = wheelFrame(() => {}, f.frame, f.cancel);
    expect(f.size).toBe(0);
    w.push(wheel(0, 1));
    f.run();
    expect(f.size).toBe(0);
  });

  it("flushes at once on request and drops what it held on cancel", () => {
    const f = frames();
    const writes: number[][] = [];
    const w = wheelFrame((events) => writes.push(events.map((e) => e.deltaY)), f.frame, f.cancel);
    w.push(wheel(0, 1));
    w.flush();
    expect(writes).toEqual([[1]]);
    expect(f.size).toBe(0);
    w.push(wheel(0, 2));
    w.cancel();
    f.run();
    expect(writes).toEqual([[1]]);
  });

  it("folded per frame, a pinch lands where per-event writes land", () => {
    const f = frames();
    const start = { x: -100, y: 60, zoom: 1 };
    let view = start;
    const w = wheelFrame((events) => (view = foldWheel(view, events.map(stepOf), 0.05, 16)), f.frame, f.cancel);
    const sdk = sdkViewport(start);
    for (let i = 0; i < 40; i++) {
      const e = wheel(0, i < 20 ? -1.5 : 1.5, true, 400 + i, 300 - i);
      sdk.wheel(e);
      w.push(e);
      if (i % 3 === 2) f.run();
    }
    f.run();
    close(view, sdk.get());
  });
});
