import { describe, expect, it, vi } from "vitest";
import { createPreviewPrediction, predictPreviews, previewPriorities, type PreviewSample } from "./previewPrediction";
import { foldWheel } from "./wheelFrame";

const viewport = { width: 1000, height: 600 };
const frame = (id: string, left: number, top = 100, size = 10) => ({ id, left, top, right: left + size, bottom: top + size });
const sample = (x: number, timeMs: number, y = 0, zoom = 1) => ({ x, y, zoom, timeMs });
const start = sample(0, 0);
const pan = sample(-100, 20);

function pinch(from: PreviewSample, dy: number) {
  const view = foldWheel(from, [{ dx: 0, dy, zoom: true, x: 900, y: 90 }], 0.05, 16);
  return { ...view, timeMs: from.timeMs + 20 };
}

describe("predictPreviews", () => {
  it("orders by first entry in board units and leaves even partly visible frames to visible work", () => {
    const samples = [sample(0, 0, 0, 0.5), sample(-100, 20, 0, 0.5)];
    const frames = [
      frame("later", 2800), frame("visible", 2199), frame("behind", 100), frame("outside", 2240, 1201),
      frame("next", 2230), frame("enclosing", -30, -30, 5000),
    ];
    expect(predictPreviews(samples, viewport, frames)).toEqual(["next", "later"]);
  });

  it("bounds slow pans by time and flings by one screen", () => {
    const frames = [frame("soon", 1050), frame("late", 1150), frame("far", 2500)];
    expect(predictPreviews([start, sample(-10, 20)], viewport, frames)).toEqual(["soon"]);
    expect(predictPreviews([start, sample(-400, 8)], viewport, [...frames, frame("near", 2399)])).toEqual(["near"]);
  });

  it("includes brief crossings between endpoints and skips corners outside a diagonal path", () => {
    const frames = [frame("miss", 200, 50), frame("brief", 130, 45), frame("later", 170, 190)];
    expect(predictPreviews([start, sample(-20, 20, -20)], { width: 100, height: 100 }, frames)).toEqual(["brief", "later"]);
  });

  it("follows an off-centre pinch, including the slow edge, and drops it on zoom-in", () => {
    const out = pinch(start, -100 * Math.log(0.8));
    const frames = [frame("right", 1100), frame("left", -360), frame("above", 800, -200), frame("below", 400, 900)];
    expect(predictPreviews([start, out], viewport, frames)).toEqual(["left", "below", "right"]);
    expect(predictPreviews([start, out, pinch(out, -5)], viewport, frames)).toEqual([]);
  });

  it("reaches the same edge as another 200 ms of wheel zoom on a translated board", () => {
    const from = sample(-4000, 0);
    const dy = -100 * Math.log(0.98);
    const out = pinch(from, dy);
    let end = out;
    for (let i = 0; i < 10; i++) end = pinch(end, dy);
    const left = -end.x / end.zoom;
    const frames = [frame("inside", left + 1), frame("outside", left - 11)];
    expect(predictPreviews([from, out], viewport, frames)).toEqual(["inside"]);
  });

  it("can still approach new frames while panning and zooming in together", () => {
    const next = pinch(sample(-80, 0), -8);
    const frames = [frame("ahead", 1200), frame("behind", 10)];
    expect(predictPreviews([start, next], viewport, frames)).toEqual(["ahead"]);
  });

  it.each([
    { zoom: 15, dy: -5, left: 80 },
    { zoom: 0.053, dy: 5, left: 22000 },
  ])("keeps panning when a pinch from $zoom hits a zoom limit", ({ zoom, dy, left }) => {
    const from = sample(0, 0, 0, zoom);
    const move = (view: PreviewSample) => {
      const pan = { dx: 80, dy: 0, zoom: false, x: 0, y: 0 };
      return pinch({ ...foldWheel(view, [pan], 0.05, 16), timeMs: view.timeMs }, dy);
    };
    const now = move(from);
    const later = move(move(now));
    const right = (viewport.width - now.x) / now.zoom;
    expect(right).toBeLessThan(left);
    expect((viewport.width - later.x) / later.zoom).toBeGreaterThan(left);
    const frames = [frame("past", right + viewport.width / now.zoom, 10, 1), frame("ahead", left, 10, 1)];
    expect(predictPreviews([from, now], viewport, frames)).toEqual(["ahead"]);
  });

  it("uses only the remaining screen of pan when the latest step already hit the clamp", () => {
    const from = sample(0, 0, 0, 0.051);
    const now = pinch(sample(300, 0, 0, from.zoom), 10);
    const left = -now.x / now.zoom;
    const frames = [frame("too far", left - 20100), frame("later", left - 19000), frame("next", left - 100)];
    expect(predictPreviews([from, now], viewport, frames)).toEqual(["next", "later"]);
  });

  it("stops the zoom forecast at the editor's minimum zoom", () => {
    const from = sample(0, 0, 0, 0.06);
    const out = pinch(from, 10);
    expect(predictPreviews([from, out], viewport, [frame("reachable", -2500), frame("past", -3100)])).toEqual(["reachable"]);
    expect(predictPreviews([out, pinch(out, 10)], viewport, [frame("past", -3100)])).toEqual([]);
  });

  it("reverses on the newest sample even after a much longer pan the other way", () => {
    const frames = [frame("west", -100), frame("east", 1200)];
    expect(predictPreviews([start, pan], viewport, frames)).toEqual(["east"]);
    expect(predictPreviews([start, pan, sample(-75, 40)], viewport, frames)).toEqual(["west"]);
  });

  it("keeps a bounded shortlist with stable ties without moving the camera or reordering frames", () => {
    const frames = Object.freeze([frame("far", 1500), frame("a", 1200), frame("b", 1200), frame("c", 1200), frame("d", 1200), frame("near", 1150)]);
    const samples = Object.freeze([Object.freeze(start), Object.freeze(pan)]);
    expect(predictPreviews(samples, viewport, frames)).toEqual(["near", "a", "b", "c"]);
  });

  it("abandons stale motion, discontinuities, invalid observations and subpixel jitter", () => {
    const frames = [frame("next", 1101)];
    for (const before of [
      pan, sample(-99.9, 0), sample(0, -300), sample(0, 20), sample(0, 21), sample(NaN, 0),
      sample(3000, 0), sample(0, 0, 0, 4), sample(0, 0, 0, 0), { ...start, pageId: "old" },
    ]) expect(predictPreviews([start, before, pan], viewport, frames)).toEqual([]);
    expect(predictPreviews([pan], viewport, frames)).toEqual([]);
    expect(predictPreviews([start, pan], { width: 0, height: 600 }, frames)).toEqual([]);
  });
});

it("replaces guesses on page changes, silence and teardown even without a stationary event", () => {
  vi.useFakeTimers();
  try {
    const updates: string[][] = [];
    const prediction = createPreviewPrediction((ids) => updates.push(ids));
    const move = (x: number, pageId: string) => {
      vi.advanceTimersByTime(20);
      prediction.update({ ...sample(x, Date.now()), pageId }, viewport, [frame("ahead", 1500)]);
    };
    move(0, "a");
    move(-100, "a");
    move(-200, "b");
    move(-300, "b");
    expect(updates).toEqual([[], ["ahead"], [], ["ahead"]]);
    vi.advanceTimersByTime(150);
    expect(updates.at(-1)).toEqual([]);
    move(-100, "b");
    move(-200, "b");
    prediction.reset();
    vi.runAllTimers();
    expect(updates.slice(5)).toEqual([[], ["ahead"], []]);
  } finally {
    vi.useRealTimers();
  }
});

it("spends the count and byte budgets on visible frames before ranked guesses", () => {
  const view = { left: 0, top: 0, right: 1000, bottom: 600 };
  const frames = [frame("later", 1200), frame("next", 1150), frame("visible", 999), frame("behind", -100)]
    .map(bounds => ({ id: bounds.id, bounds, width: 10, height: 10 }));
  const predicted = ["next", "later"];
  const order = (count: number, bytes: number) => [...previewPriorities(frames, view, predicted, count, bytes).priorities.keys()];
  expect(order(64, 800)).toEqual(["visible", "next"]);
  expect(order(1, 2000)).toEqual(["visible"]);
  expect(order(64, 2000)).toEqual(["visible", "next", "later"]);
  expect([...previewPriorities(frames, view, [], 64, 2000).priorities.keys()]).toEqual(["visible"]);
});
