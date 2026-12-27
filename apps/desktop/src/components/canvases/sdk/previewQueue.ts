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

type Options = {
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
 * One queue per page. A key has one current revision and pixel size. A change supersedes
 * the old request. Invalidate on edits, dispose on page change. Failure or cancellation
 * resolves to null. Even cache hits are delivered on a frame, in priority order.
 */
export function createPreviewQueue<T extends PreviewImage = ImageBitmap>({
  maxBytes = 64 * 1024 * 1024, concurrency = 1, perFrame = 2, isInteracting,
}: Options = {}) {
  if (![maxBytes, concurrency, perFrame].every(Number.isSafeInteger) || maxBytes < 0 || concurrency < 1 || perFrame < 1) {
    throw new RangeError("Invalid preview limits");
  }
  type Job = PreviewRequest & ReturnType<typeof delivery<T>> & {
    controller: AbortController;
    bytes: number;
    render?: PreviewRender<T>;
    bitmap?: T;
  };

  const jobs = new Map<string, Job>();
  const waiting = new Set<Job>(), ready = new Set<Job>();
  let disposed = false;
  let cancelStart: (() => void) | undefined;
  let frame: number | undefined;
  let running = 0, reserved = 0, decoded = 0, peakBytes = 0;
  let generated = 0, generationMs = 0;

  function discard(job: Job) {
    jobs.delete(job.key);
    waiting.delete(job);
    ready.delete(job);
    job.resolve(null);
    if (job.bitmap) {
      release(job.bitmap);
      decoded -= job.bytes;
      reserved -= job.bytes;
    }
    job.controller.abort();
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
      job.resolve({ bitmap: job.bitmap!, signal: job.controller.signal });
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
      if (!signal.aborted) discard(job);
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
    if (current && current.revision === revision && current.width === width && current.height === height) {
      if (current.bitmap && !ready.has(current)) {
        Object.assign(current, delivery<T>());
        ready.add(current);
        current.priority = priority;
        schedule();
      } else {
        current.priority = Math.min(current.priority, priority);
      }
      return current.promise;
    }
    if (current) invalidate(key);
    if (disposed || jobs.has(key)) return Promise.resolve(null);
    const bytes = 4 * width * height;
    if (![width, height].every(Number.isSafeInteger) || width <= 0 || height <= 0 || bytes > maxBytes) {
      return Promise.resolve(null);
    }
    const job: Job = { key, revision, width, height, priority, ...delivery<T>(), controller: new AbortController(), render, bytes };
    jobs.set(key, job);
    waiting.add(job);
    schedule();
    return job.promise;
  }

  function dispose() {
    disposed = true;
    cancelStart?.();
    if (frame !== undefined) cancelAnimationFrame(frame);
    for (const job of jobs.values()) discard(job);
  }

  return {
    request, invalidate, dispose,
    /** Re-rank cached and pending work without scheduling another delivery. */
    setPriority(key: string, priority: number) {
      const job = jobs.get(key);
      if (job && Number.isFinite(priority)) job.priority = priority;
    },
    /** RGBA8 bytes held, including undelivered results. Reserved bytes also include renders. */
    stats: () => ({ running, reservedBytes: reserved, decodedBytes: decoded, peakBytes, generated, generationMs }),
  };
}
