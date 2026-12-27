import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createPreviewQueue, type PreviewRequest } from "./previewQueue";

const spec = (key: string, priority = 0): PreviewRequest => ({ key, priority, width: 10, height: 5, revision: "a" });
const image = () => ({ width: 10, height: 5, close: vi.fn() });

function held() {
  let finish!: (image: ImageBitmap) => void;
  const result = new Promise<ImageBitmap>(resolve => { finish = resolve; });
  const render = vi.fn((_signal: AbortSignal) => result);
  return { render, finish };
}

const frames = new Set<() => void>(), idle = new Set<() => void>();
beforeEach(() => {
  for (const [name, calls] of [["AnimationFrame", frames], ["IdleCallback", idle]] as const) {
    vi.stubGlobal("request" + name, (cb: () => void) => { calls.add(cb); return cb; });
    vi.stubGlobal("cancel" + name, (cb: () => void) => calls.delete(cb));
  }
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  frames.clear();
  idle.clear();
});

async function tick(calls: Set<() => void>) {
  const batch = [...calls];
  calls.clear();
  for (const cb of batch) cb();
  await Promise.resolve();
}
const start = () => tick(idle);
const paint = () => tick(frames);

it("does no capture in the input handler, holds during zoom and promotes a shared speculative job", async () => {
  let zooming = true;
  const queue = createPreviewQueue({ isInteracting: () => zooming });
  const order: string[] = [];
  const draw = (key: string) => () => { order.push(key); return image(); };
  queue.request(spec("far", 10), draw("far"));
  const near = queue.request(spec("near", 20), draw("near"));
  queue.request(spec("visible", 1), draw("visible"));
  expect(queue.request(spec("near"), draw("duplicate"))).toBe(near);
  await Promise.resolve();
  expect(order).toEqual([]);
  await start();
  expect(order).toEqual([]);
  zooming = false;
  await paint();
  await start();
  await start();
  await start();
  expect(order).toEqual(["near", "visible", "far"]);
  queue.dispose();
});

it("limits running work and shares an active render, then orders cold and warm deliveries by frame", async () => {
  const queue = createPreviewQueue({ concurrency: 2, perFrame: 1 });
  const a = held(), b = held(), c = held();
  const got: string[] = [];
  const first = queue.request(spec("a", 9), a.render);
  first.then(() => got.push("a"));
  const second = queue.request(spec("b", 9), b.render);
  second.then(() => got.push("b"));
  queue.request(spec("c", 9), c.render).then(() => got.push("c"));
  await start();
  await start();
  await start();
  expect(c.render).not.toHaveBeenCalled();
  expect(queue.request(spec("b"), image)).toBe(second);
  a.finish(image());
  b.finish(image());
  await start();
  await start();
  expect(c.render).toHaveBeenCalledTimes(1);
  c.finish(image());
  await Promise.resolve();
  expect(got).toEqual([]);
  await paint();
  expect(got).toEqual(["b"]);
  await paint();
  expect(got).toEqual(["b", "a"]);
  await paint();
  const warm = vi.fn(image);
  queue.request(spec("a"), warm).then(() => got.push("a"));
  queue.request(spec("b"), warm).then(() => got.push("b"));
  await paint();
  expect(got).toEqual(["b", "a", "c", "a"]);
  await paint();
  expect(got).toEqual(["b", "a", "c", "a", "b"]);
  expect(warm).not.toHaveBeenCalled();
  queue.dispose();
});

it("keeps a cancelled render charged until it settles and rejects its late result after an edit", async () => {
  const queue = createPreviewQueue({ maxBytes: 200, concurrency: 2 });
  const old = held(), late = image(), replacement = vi.fn(image);
  const a = queue.request(spec("a"), old.render);
  await start();
  const b = queue.request({ ...spec("a"), revision: "b" }, replacement);
  expect(await a).toBeNull();
  expect(old.render.mock.calls[0][0].aborted).toBe(true);
  await start();
  expect(replacement).not.toHaveBeenCalled();
  expect(queue.stats()).toMatchObject({ reservedBytes: 200, decodedBytes: 0, running: 1 });
  old.finish(late);
  await Promise.resolve();
  expect(late.close).toHaveBeenCalledOnce();
  await start();
  await paint();
  expect((await b)?.bitmap).toBe(replacement.mock.results[0].value);
  expect(queue.stats()).toMatchObject({ generated: 1, peakBytes: 200, decodedBytes: 200 });
  queue.dispose();
});

it("cancels unscheduled and undelivered jobs, even when a key is reused at a different resolution", async () => {
  const queue = createPreviewQueue();
  const never = vi.fn(image), pending = image();
  const a = queue.request(spec("a"), never);
  queue.invalidate("a");
  const b = queue.request(spec("a"), () => pending);
  await start();
  const c = queue.request({ ...spec("a"), width: 20 }, () => ({ ...image(), width: 20 }));
  expect(pending.close).toHaveBeenCalledOnce();
  await start();
  await paint();
  expect(await a).toBeNull();
  expect(await b).toBeNull();
  expect(never).not.toHaveBeenCalled();
  const result = await c;
  const hit = queue.request({ ...spec("a"), width: 20 }, never);
  queue.invalidate("a");
  expect(await hit).toBeNull();
  expect(result?.signal.aborted).toBe(true);
  expect(result?.bitmap.close).toHaveBeenCalledOnce();
  queue.dispose();
});

it("evicts least recently used peers, protects visible work and never drops a ready bitmap before delivery", async () => {
  const queue = createPreviewQueue({ maxBytes: 400 });
  const a = image(), b = image(), c = image();
  queue.request(spec("a"), () => a);
  queue.request(spec("b"), () => b);
  await start();
  await start();
  await paint();
  queue.request(spec("a"), image);
  await paint();
  queue.request(spec("c"), () => c);
  await start();
  expect(b.close).toHaveBeenCalledOnce();
  const speculative = vi.fn(image);
  const tooFar = queue.request(spec("far", 1), speculative);
  await start();
  expect(c.close).not.toHaveBeenCalled();
  await paint();
  await start();
  expect(await tooFar).toBeNull();
  expect(speculative).not.toHaveBeenCalled();
  expect(a.close).not.toHaveBeenCalled();
  expect(queue.stats()).toMatchObject({ reservedBytes: 400, peakBytes: 400 });
  queue.dispose();
  for (const bitmap of [a, b, c]) expect(bitmap.close).toHaveBeenCalledOnce();
  expect(queue.stats().decodedBytes).toBe(0);
});

it("disposes all stages on a page switch, including a renderer that ignores abort", async () => {
  const queue = createPreviewQueue({ concurrency: 2 });
  const live = held(), pending = image(), late = image();
  const results = [
    queue.request(spec("a"), live.render),
    queue.request(spec("b"), () => pending),
    queue.request(spec("c"), image),
  ];
  await start();
  await start();
  queue.dispose();
  queue.dispose();
  expect(await Promise.all(results)).toEqual([null, null, null]);
  expect(frames.size + idle.size).toBe(0);
  expect(await queue.request(spec("d"), image)).toBeNull();
  live.finish(late);
  await Promise.resolve();
  expect(pending.close).toHaveBeenCalledOnce();
  expect(late.close).toHaveBeenCalledOnce();
  expect(queue.stats()).toMatchObject({ running: 0, reservedBytes: 0, decodedBytes: 0 });
});

it("leaves unsupported, failed, oversized and incorrect renders live and allows retries", async () => {
  const queue = createPreviewQueue({ maxBytes: 200 });
  const draw = vi.fn(image);
  for (const width of [0, -1, NaN, 0.1, 11, Infinity]) {
    expect(await queue.request({ ...spec("a"), width }, draw)).toBeNull();
  }
  expect(draw).not.toHaveBeenCalled();
  const wrong = { ...image(), width: 20 };
  for (const render of [() => null, () => { throw Error("failed"); }, () => Promise.reject(Error("decode")), () => wrong]) {
    const result = queue.request(spec("a"), render);
    await start();
    expect(await result).toBeNull();
    expect(queue.stats().reservedBytes).toBe(0);
  }
  expect(wrong.close).toHaveBeenCalledOnce();
  const retry = queue.request(spec("a"), draw);
  await start();
  await paint();
  expect(await retry).not.toBeNull();
  queue.dispose();
});

it("defers through paint without requestIdleCallback and cancels the follow-up task", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("requestIdleCallback", undefined);
  const queue = createPreviewQueue();
  const render = vi.fn(image);
  queue.request(spec("a"), render);
  await paint();
  expect(render).not.toHaveBeenCalled();
  await vi.runAllTimersAsync();
  expect(render).toHaveBeenCalledOnce();
  queue.request(spec("b"), render);
  await paint();
  queue.dispose();
  await vi.runAllTimersAsync();
  expect(render).toHaveBeenCalledOnce();
});

it("does not let a late old page overwrite or remove its replacement with the same key", async () => {
  const queue = createPreviewQueue({ concurrency: 2 });
  const slow = held(), late = image(), current = image();
  const old = queue.request(spec("a"), slow.render);
  await start();
  queue.invalidate("a");
  const fresh = queue.request(spec("a"), () => current);
  await start();
  await paint();
  slow.finish(late);
  expect(await old).toBeNull();
  expect((await fresh)?.bitmap).toBe(current);
  expect(late.close).toHaveBeenCalledOnce();
  const cached = queue.request(spec("a"), image);
  await paint();
  expect((await cached)?.bitmap).toBe(current);
  queue.dispose();
});

const target = (key: string) => ({ key, revision: "a", width: 10, height: 5, edge: 10 });
const view = { left: 0, top: 0, right: 100, bottom: 100 };
function scene(visible: string[], predicted: string[]) {
  const targets = new Map([...visible, ...predicted].map(id => [id, target(id)]));
  const bounds = new Map(predicted.map(id => [id, { ...view, id, left: 120, right: 130 }]));
  return { targets, frames: targets, bounds, view, active: new Set<string>(), prediction: predicted };
}

it("yields a preload to a visible frame and ignores its late result after a reversal", async () => {
  const shown: string[][] = [];
  const queue = createPreviewQueue({ maxBytes: 400, onChange: cache => shown.push([...cache.keys()]) });
  const slow = held(), late = image(), order: string[] = [];
  queue.update(scene([], ["a"]), (_, signal) => slow.render(signal));
  await start();
  const draw = ({ key }: { key: string }) => { order.push(key); return image(); };
  queue.update(scene(["b"], ["a"]), draw);
  expect(slow.render.mock.calls[0][0].aborted).toBe(true);
  queue.update(scene(["b", "a"], []), draw);
  await start();
  expect(order).toEqual([]);
  expect(queue.stats()).toMatchObject({ reservedBytes: 200, running: 1 });
  slow.finish(late);
  await Promise.resolve();
  expect(late.close).toHaveBeenCalledOnce();
  expect(queue.stats().reservedBytes).toBe(0);
  await start();
  await start();
  await paint();
  expect(order).toEqual(["b", "a"]);
  expect(shown.at(-1)).toEqual(["b", "a"]);
  queue.dispose();
});

it("keeps a preload while the visible frame is ready for paint and promotes it without another capture", async () => {
  const queue = createPreviewQueue();
  const slow = held();
  const plan = scene(["a"], ["b"]);
  const draw = vi.fn(({ key }: { key: string }, signal: AbortSignal) => key === "a" ? image() : slow.render(signal));
  queue.update(plan, draw);
  await start();
  await start();
  queue.update(plan, draw);
  expect(slow.render.mock.calls[0][0].aborted).toBe(false);
  queue.update(scene(["b", "a"], []), draw);
  slow.finish(image());
  await Promise.resolve();
  await paint();
  await start();
  expect(draw).toHaveBeenCalledTimes(2);
  expect(queue.stats().decodedBytes).toBe(400);
  queue.dispose();
});

it("retains the shown size through a failed resize and retires it only when its replacement paints", async () => {
  const small = image(), large = { ...image(), width: 20 };
  const shown: ImageBitmap[] = [];
  const queue = createPreviewQueue({ onChange: cache => {
    const current = cache.get("a");
    if (current) shown.push(current.image);
  } });
  const plan = { ...scene(["a"], []), prediction: null };
  queue.update(plan, () => small);
  await start();
  await paint();
  plan.targets.set("a", { ...target("a"), width: 20, edge: 20 });
  queue.update(plan, () => null);
  await start();
  const draw = vi.fn(() => large);
  queue.update(plan, draw);
  await start();
  expect(draw).toHaveBeenCalledWith(plan.targets.get("a"), expect.any(AbortSignal), small);
  expect(shown).toEqual([small]);
  expect(small.close).not.toHaveBeenCalled();
  await paint();
  expect(shown).toEqual([small, large]);
  expect(small.close).toHaveBeenCalledOnce();
  expect(queue.stats().reservedBytes).toBe(400);
  queue.dispose();
  expect(large.close).toHaveBeenCalledOnce();
});
