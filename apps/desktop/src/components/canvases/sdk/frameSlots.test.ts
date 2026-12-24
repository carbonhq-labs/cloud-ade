import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createFrameSlots, warmRoots } from "./frameSlots";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function board(options?: Parameters<typeof createFrameSlots>[0]) {
  const slots = createFrameSlots(options);
  const started: string[] = [];
  const ask = (name: string, near = () => true) => slots.request(near, () => started.push(name));
  return { slots, started, ask };
}

it("starts two frames, and the next as each settles", () => {
  const { started, ask } = board();
  const [a, b] = ["a", "b", "c", "d"].map((name) => ask(name));
  vi.runOnlyPendingTimers();
  expect(started).toEqual(["a", "b"]);
  a.settled();
  a.settled();
  vi.advanceTimersByTime(0);
  expect(started).toEqual(["a", "b", "c"]);
  b.release();
  vi.advanceTimersByTime(0);
  expect(started).toEqual(["a", "b", "c", "d"]);
});

it("moves on from a frame that never answers, and drops one that left while waiting", () => {
  const { started, ask } = board({ loading: 1, patience: 5000 });
  ask("stuck");
  const gone = ask("gone");
  ask("next");
  vi.advanceTimersByTime(4990);
  gone.release();
  expect(started).toEqual(["stuck"]);
  vi.advanceTimersByTime(20);
  expect(started).toEqual(["stuck", "next"]);
});

it("waits for the view to rest, and for a layer to come near", () => {
  const { slots, started, ask } = board();
  let near = false;
  slots.hold(200);
  ask("far", () => near);
  ask("seen");
  vi.advanceTimersByTime(150);
  slots.hold(200);
  vi.advanceTimersByTime(199);
  slots.check();
  vi.advanceTimersByTime(0);
  expect(started).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(started).toEqual(["seen"]);
  near = true;
  slots.check();
  vi.advanceTimersByTime(0);
  expect(started).toEqual(["seen", "far"]);
});

it("keeps lately seen roots, newest first, up to the spare count", () => {
  const roots = new Set(["a", "b", "c", "d"]);
  const seen = (kept: string[], ...ids: string[]) => warmRoots(kept, roots, new Set(ids), () => 1, { spare: 2 });
  let kept = seen([], "a", "x");
  expect(kept).toEqual(["a"]);
  expect(seen(kept, "a")).toBe(kept);
  kept = seen(kept, "b");
  kept = seen(kept, "c");
  expect(kept).toEqual(["c", "b", "a"]);
  expect(seen(kept, "d")).toEqual(["d", "c", "b"]);
  expect(warmRoots(["a", "b"], new Set(["b"]), new Set(), () => 1)).toEqual(["b"]);
});

it("keeps no more layers than its limit, but always what is in view", () => {
  const roots = new Set(["huge", "big", "small", "tiny"]);
  const layers: Record<string, number> = { huge: 5000, big: 80, small: 30, tiny: 10 };
  const keep = (...inView: string[]) => warmRoots([...roots], roots, new Set(inView), (id) => layers[id], { layers: 100 });
  expect(keep()).toEqual(["big", "tiny"]);
  expect(keep("huge")).toEqual(["huge", "big", "tiny"]);
});
