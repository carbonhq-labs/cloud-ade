import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createFrameSlots, warmRoots } from "./frameSlots";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function board(options?: Parameters<typeof createFrameSlots>[0]) {
  const slots = createFrameSlots(options);
  const started: string[] = [];
  const ask = (name: string, near = () => true) =>
    slots.request({ place: () => ({ seen: near(), near: near(), far: 0 }), start: () => started.push(name), stop: () => {} });
  return { slots, started, ask };
}

/** Components on a line, seen through a window 100 wide whose middle is `at`, each settling as it starts. */
function line(options: Parameters<typeof createFrameSlots>[0], places: Record<string, number>) {
  const slots = createFrameSlots(options);
  const on = new Set<string>(),
    log: string[] = [],
    entered = new Set<string>(),
    stays = new Set<string>();
  let at = 0;
  for (const name of Object.keys(places)) {
    const far = () => Math.abs(places[name] - at);
    const ticket = slots.request({
      place: () => ({ seen: far() <= 50, near: far() <= 100, far: far() }),
      start: () => {
        on.add(name);
        log.push("+" + name);
        queueMicrotask(() => ticket.settled());
      },
      stop: () => {
        on.delete(name);
        log.push("-" + name);
      },
      entered: () => entered.has(name),
      stays: () => stays.has(name),
    });
  }
  const rest = (ms = 250) => vi.advanceTimersByTimeAsync(ms);
  return {
    slots, log, entered, stays, rest, places,
    running: () => [...on].sort().join(" "),
    pan: (to: number) => {
      at = to;
      slots.hold(200);
      return rest();
    },
  };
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

it("runs no more than the limit, the nearest to the middle first", async () => {
  const { slots, log, running, rest } = line({ most: 3 }, { edge: 45, left: -20, middle: 0, right: 10, other: -40 });
  await rest();
  expect(log).toEqual(["+middle", "+right", "+left"]);
  slots.check();
  await rest(120_000);
  expect(running()).toBe("left middle right");
  expect(log).toHaveLength(3);
});

it("gives the room of one out of view to one in view, and never takes it from one in view", async () => {
  const { log, running, pan, rest } = line({ most: 2 }, { a: 0, b: 40, c: 80, d: 140 });
  await rest();
  expect(running()).toBe("a b");
  await pan(60);
  // `a` is off screen by now. `d` is only near, so it takes nobody's room.
  expect(running()).toBe("b c");
  await pan(40);
  expect(running()).toBe("b c");
  expect(log).toEqual(["+a", "+b", "-a", "+c"]);
});

it("never lets two components take turns, even when starting one pushes the other out of view", async () => {
  const { slots, log, places, rest } = line({ most: 1 }, { a: 0, b: 10 });
  await rest();
  // Each one that runs shoves the other off screen and itself back in, the worst an auto layout could do.
  let last = "";
  for (let i = 0; i < 50; i++) {
    const now = log.at(-1)!;
    if (now !== last) Object.assign(places, now === "+a" ? { a: 300, b: 0 } : { a: 0, b: 300 });
    last = now;
    // Looks again with the view still, as a frame settling does.
    slots.request({ place: () => null, start: () => {}, stop: () => {} }).release();
    await rest(50);
  }
  expect(log.length).toBeLessThanOrEqual(3);
});

it("gives a component the reader enters the room of the farthest, and never stops it", async () => {
  const { slots, entered, running, pan, rest } = line({ most: 2 }, { a: 0, b: 10, c: 45 });
  await rest();
  expect(running()).toBe("a b");
  entered.add("c");
  slots.check();
  await rest();
  expect(running()).toBe("a c");
  await pan(-40);
  await rest(60_000);
  expect(running()).toBe("a c");
});

it("stops a component left off screen on a board that never lets go of it", async () => {
  const { log, stays, running, pan, rest } = line({ linger: 5000 }, { hugger: 0, fixed: 0 });
  stays.add("hugger");
  await rest();
  await pan(1000);
  await rest(4000);
  expect(running()).toBe("fixed hugger");
  // Coming back starts the wait over.
  await pan(0);
  await pan(1000);
  await rest(4000);
  expect(running()).toBe("fixed hugger");
  await rest(1500);
  expect(running()).toBe("fixed");
  await pan(0);
  expect(running()).toBe("fixed hugger");
  expect(log).toEqual(["+hugger", "+fixed", "-hugger", "+hugger"]);
});

it("leaves components alone on a board with no size, and takes their room first", async () => {
  const slots = createFrameSlots({ most: 1, linger: 1000 });
  const log: string[] = [];
  let hidden = false;
  slots.request({ place: () => (hidden ? null : { seen: true, near: true, far: 0 }), start: () => log.push("+a"), stop: () => log.push("-a"), stays: () => true }).settled();
  await vi.advanceTimersByTimeAsync(0);
  hidden = true;
  slots.check();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(log).toEqual(["+a"]);
  slots.request({ place: () => ({ seen: true, near: true, far: 0 }), start: () => log.push("+b"), stop: () => log.push("-b") });
  await vi.advanceTimersByTimeAsync(0);
  expect(log).toEqual(["+a", "-a", "+b"]);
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
