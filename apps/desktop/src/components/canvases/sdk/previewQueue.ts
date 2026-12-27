import { previewPriorities, type PreviewFrame } from "./previewPrediction";
import type { PreviewResolution } from "./previewResolution";
import type { Area } from "./paintBounds";

export type PreviewTarget = PreviewResolution & { key: string; revision: string };
export type CachedPreview<T> = PreviewTarget & { image: T; signal: AbortSignal };

type Scene = {
  targets: ReadonlyMap<string, PreviewTarget>;
  frames: ReadonlyMap<string, { revision: string; width: number; height: number }>;
  bounds: ReadonlyMap<string, PreviewFrame | undefined>;
  active: ReadonlySet<string>;
  view: Area;
  /** Null at rest. Only new camera samples need a fresh forecast. */
  prediction: readonly string[] | ((approaching: PreviewFrame[]) => readonly string[]) | null;
  paused?: boolean;
};

function jobKey({ key, revision, width, height }: PreviewTarget) {
  return key + "/" + revision + "/" + width + "x" + height;
}

export type PreviewRequest = {
  key: string;
  revision: string;
  width: number;
  height: number;
  /** Lower first. Give visible frames smaller numbers than speculative ones. */
  priority: number;
};

type PreviewImage = ImageBitmap | HTMLImageElement;

/** Supply a decoded image at the requested pixel size. Return null to leave the frame live. */
export type PreviewRender<T extends PreviewImage = ImageBitmap> = (signal: AbortSignal) => T | null | Promise<T | null>;

/** Borrowed until signal aborts. The queue closes bitmaps and drops its reference to HTML images. */
export type Preview<T extends PreviewImage = ImageBitmap> = { bitmap: T; signal: AbortSignal };

function matchesSize(image: PreviewImage, { width, height }: PreviewRequest) {
  return "naturalWidth" in image
    ? image.naturalWidth === width && image.naturalHeight === height
    : image.width === width && image.height === height;
}

function release(image: PreviewImage) {
  if (!("naturalWidth" in image)) image.close();
}

type Options<T> = {
  maxPreviews?: number;
  onChange?: (cache: Map<string, CachedPreview<T>>) => void;
  maxBytes?: number;
  concurrency?: number;
  perFrame?: number;
  /** A fallback task after paint has no guaranteed idle time. */
  isInteracting?: (idleMs: number) => boolean;
};

function delivery<T extends PreviewImage>() {
  let resolve!: (preview: Preview<T> | null) => void;
  const promise = new Promise<Preview<T> | null>(done => { resolve = done; });
  return { promise, resolve };
}

function background(run: (deadline?: IdleDeadline) => void) {
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(run);
    return () => cancelIdleCallback(id);
  }
  // WebKit without idle callbacks still gets a paint before the capture task.
  let timer: ReturnType<typeof setTimeout>;
  const frame = requestAnimationFrame(() => { timer = setTimeout(run, 0); });
  return () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
}

/**
 * One queue per page. Camera updates keep the previous size until its replacement paints.
 * Standalone requests supersede a matching key and resolve to null on failure or cancellation.
 */
export function createPreviewQueue<T extends PreviewImage = ImageBitmap>({
  maxBytes = 64 * 1024 * 1024, maxPreviews = 64, concurrency = 1, perFrame = 2, isInteracting, onChange,
}: Options<T> = {}) {
  if (![maxBytes, maxPreviews, concurrency, perFrame].every(Number.isSafeInteger) || maxBytes < 0 || maxPreviews < 1 || concurrency < 1 || perFrame < 1) {
    throw new RangeError("Invalid preview limits");
  }
  type Recipient = { delivery: ReturnType<typeof delivery<T>> } | { target: PreviewTarget; speculative: boolean };
  type Job = PreviewRequest & Recipient & {
    controller: AbortController;
    bytes: number;
    render?: PreviewRender<T>;
    bitmap?: T;
  };

  const jobs = new Map<string, Job>();
  const shown = new Map<string, CachedPreview<T>>();
  const deferred = new Map<string, string>();
  let priorities = new Map<string, number>();
  let moving = false;
  const waiting = new Set<Job>(), ready = new Set<Job>();
  let disposed = false;
  let cancelStart: (() => void) | undefined;
  let frame: number | undefined;
  let running = 0, reserved = 0, decoded = 0, peakBytes = 0;
  let generated = 0, generationMs = 0;

  function publish() {
    if (!disposed) onChange?.(new Map(shown));
  }

  function display(job: Job, target: PreviewTarget) {
    const old = shown.get(target.key);
    shown.set(target.key, { ...target, image: job.bitmap!, signal: job.controller.signal });
    if (old && old.signal !== job.controller.signal) invalidate(jobKey(old));
    if (shown.size > maxPreviews) {
      const victim = [...shown.values()].find(item => !priorities.has(item.key)) ?? shown.values().next().value!;
      invalidate(jobKey(victim));
    } else publish();
  }

  function discard(job: Job) {
    jobs.delete(job.key);
    waiting.delete(job);
    ready.delete(job);
    if ("delivery" in job) job.delivery.resolve(null);
    if (job.bitmap) {
      release(job.bitmap);
      decoded -= job.bytes;
      reserved -= job.bytes;
    }
    job.controller.abort();
    if ("target" in job && shown.get(job.target.key)?.signal === job.controller.signal) {
      shown.delete(job.target.key);
      publish();
    }
  }

  function invalidate(key: string) {
    const job = jobs.get(key);
    if (!job) return;
    discard(job);
    schedule();
  }

  function next(batch: Set<Job>) {
    let first: Job | undefined;
    for (const job of batch) {
      if (!first || job.priority < first.priority) first = job;
    }
    return first;
  }

  function schedule() {
    if (disposed) return;
    if (frame === undefined && ready.size) frame = requestAnimationFrame(apply);
    if (!cancelStart && running < concurrency && waiting.size) cancelStart = background(start);
  }

  function apply() {
    frame = undefined;
    for (let i = 0; i < perFrame; i++) {
      const job = next(ready);
      if (!job) break;
      ready.delete(job);
      jobs.delete(job.key);
      jobs.set(job.key, job);
      if ("delivery" in job) job.delivery.resolve({ bitmap: job.bitmap!, signal: job.controller.signal });
      else display(job, job.target);
    }
    schedule();
  }

  function start(deadline?: IdleDeadline) {
    cancelStart = undefined;
    const job = next(waiting);
    if (!job || disposed || running >= concurrency) return;
    if (isInteracting?.(deadline?.timeRemaining() ?? 0)) {
      const id = requestAnimationFrame(startAfterPaint);
      cancelStart = () => cancelAnimationFrame(id);
      return;
    }
    // Never evict a bitmap awaiting delivery. Wait for a paint or an outstanding render.
    if (reserved + job.bytes > maxBytes) {
      const victims = [...jobs.values()]
        .filter(other => other.bitmap && !ready.has(other) && other.priority >= job.priority)
        .sort((a, b) => b.priority - a.priority);
      let need = reserved + job.bytes - maxBytes;
      for (const victim of victims) need -= victim.bytes;
      if (need > 0) {
        if (!running && !ready.size) invalidate(job.key);
        return;
      }
      for (const victim of victims) {
        if (jobs.get(victim.key) === victim && !ready.has(victim)) discard(victim);
        if (reserved + job.bytes <= maxBytes) break;
      }
    }
    if (job.controller.signal.aborted || reserved + job.bytes > maxBytes) return;
    running++;
    reserved += job.bytes;
    waiting.delete(job);
    void generate(job, job.render!);
    job.render = undefined;
    schedule();
  }

  function startAfterPaint() {
    cancelStart = undefined;
    schedule();
  }

  async function generate(job: Job, render: PreviewRender<T>) {
    const { signal } = job.controller;
    const started = performance.now();
    let bitmap: T | null = null;
    try {
      bitmap = await render(signal);
    } catch {
      // A failed capture must leave the editable layers in place.
    }
    running--;
    if (signal.aborted || !bitmap || !matchesSize(bitmap, job)) {
      if (bitmap) release(bitmap);
      // Even an aborted render owns its slot and reservation until it actually returns.
      reserved -= job.bytes;
      if (!signal.aborted) {
        if (moving && "target" in job) deferred.set(job.target.key, job.key);
        discard(job);
      }
    } else {
      generated++;
      generationMs += performance.now() - started;
      decoded += job.bytes;
      peakBytes = Math.max(peakBytes, decoded);
      job.bitmap = bitmap;
      ready.add(job);
    }
    schedule();
  }

  function request(spec: PreviewRequest, render: PreviewRender<T>): Promise<Preview<T> | null> {
    if (disposed || !Number.isFinite(spec.priority)) return Promise.resolve(null);
    const { key, revision, width, height, priority } = spec;
    const current = jobs.get(key);
    if (current && "delivery" in current && current.revision === revision && current.width === width && current.height === height) {
      if (current.bitmap && !ready.has(current)) {
        current.delivery = delivery<T>();
        ready.add(current);
        current.priority = priority;
        schedule();
      } else {
        current.priority = Math.min(current.priority, priority);
      }
      return current.delivery.promise;
    }
    if (current) invalidate(key);
    if (disposed || jobs.has(key)) return Promise.resolve(null);
    const result = delivery<T>();
    enqueue(spec, render, { delivery: result });
    return result.promise;
  }

  function enqueue(spec: PreviewRequest, render: PreviewRender<T>, recipient: Recipient) {
    const { width, height } = spec;
    const bytes = 4 * width * height;
    if (![width, height].every(Number.isSafeInteger) || width <= 0 || height <= 0 || bytes > maxBytes) {
      if ("delivery" in recipient) recipient.delivery.resolve(null);
      return;
    }
    const job: Job = { ...spec, ...recipient, controller: new AbortController(), render, bytes };
    jobs.set(job.key, job);
    waiting.add(job);
    schedule();
  }

  /** Reconcile a camera sample with the captures that still own a render slot or a decoded image. */
  function update(
    { targets, frames, bounds, active, view, prediction, paused }: Scene,
    draw: (target: PreviewTarget, signal: AbortSignal, previous?: T) => ReturnType<PreviewRender<T>>,
  ) {
    if (disposed) return;
    const wasMoving = moving;
    moving = prediction !== null;
    if (moving !== wasMoving) deferred.clear();
    for (const id of deferred.keys()) if (!targets.has(id)) deferred.delete(id);
    const candidates = [], approaching = [];
    for (const [id, target] of targets) {
      const source = frames.get(id);
      if (!source || active.has(id)) continue;
      const box = bounds.get(id);
      const cached = shown.get(id)?.revision === target.revision;
      if (moving && (target.edge > 256 || source.width * source.height > 1024 * 1024)) deferred.set(id, jobKey(target));
      if (moving && !cached && deferred.get(id) === jobKey(target)) continue;
      candidates.push({ id, bounds: box, width: target.width, height: target.height });
      if (box && typeof prediction === "function" && !cached) approaching.push(box);
    }
    const predicted = typeof prediction === "function" ? prediction(approaching) : prediction;
    const plan = previewPriorities(candidates, view, predicted, maxPreviews, maxBytes);
    priorities = plan.priorities;
    let visibleWaiting = false;
    for (const [id, priority] of priorities) {
      if (priority >= plan.visibleCount) break;
      const target = targets.get(id)!;
      if (shown.get(id)?.revision === target.revision || jobs.get(jobKey(target))?.bitmap) continue;
      visibleWaiting = true;
      break;
    }
    for (const job of jobs.values()) {
      if ("delivery" in job) continue;
      const id = job.target.key, priority = priorities.get(id);
      if (job.bitmap && !ready.has(job)) {
        if (frames.get(id)?.revision !== job.revision) invalidate(job.key);
        else job.priority = priority ?? maxPreviews;
        continue;
      }
      const offscreen = priority !== undefined && priority >= plan.visibleCount;
      // A stopped prediction also lies in the area warmed at rest. Don't restart it immediately.
      if (offscreen && !moving && job.speculative) deferred.set(id, job.key);
      const yieldSlot = offscreen && visibleWaiting && !job.bitmap && !waiting.has(job);
      if (yieldSlot || priority === undefined || deferred.get(id) === job.key || jobKey(targets.get(id)!) !== job.key) {
        invalidate(job.key);
      } else {
        job.priority = priority;
        job.speculative = moving && offscreen;
      }
    }
    if (paused) return;
    for (const [id, priority] of priorities) {
      const target = targets.get(id)!;
      const key = jobKey(target);
      if (jobs.has(key) || deferred.get(id) === key) continue;
      const old = shown.get(id)?.image;
      const { revision, width, height } = target;
      enqueue({ key, revision, width, height, priority }, signal => draw(target, signal, old), {
        target, speculative: moving && priority >= plan.visibleCount,
      });
    }
  }

  function dispose() {
    disposed = true;
    cancelStart?.();
    if (frame !== undefined) cancelAnimationFrame(frame);
    for (const job of jobs.values()) discard(job);
  }

  return {
    request, invalidate, update, dispose,
    /** RGBA8 bytes held, including undelivered results. Reserved bytes also include renders. */
    stats: () => ({ running, reservedBytes: reserved, decodedBytes: decoded, peakBytes, generated, generationMs }),
  };
}
