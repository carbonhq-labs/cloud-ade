import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { Layer, Token } from "../document";
import type { Bounds } from "../pageLayers";
import type { CanvasSdkApi } from "./parts";
import { frameSources, previewContent, type PreviewSize } from "./framePreview";
import { drawFramePreview } from "./drawFramePreview";
import { bindPreviewReveal, restoreHit } from "./previewHit";
import { previewResolution, previewToShow } from "./previewResolution";
import { createPreviewQueue } from "./previewQueue";
import { createPreviewPrediction, previewArea, previewPriorities } from "./previewPrediction";

export const framePreviewAdapters = { resolution: previewResolution, prediction: true };
const maxPreviews = 64;
const minIdleMs = 6;
const maxBytes = 64 * 1024 * 1024;
type Root = { layer: Layer; bounds?: Bounds };
type Target = PreviewSize & { key: string; revision: string };
type Job = Target & { speculative: boolean; state: "queued" | "capturing" | "ready" };
type Cached = Target & { image: HTMLImageElement; signal: AbortSignal };

function jobKey({ revision, width, height }: Target) {
  return revision + "/" + width + "x" + height;
}

function usePreviewInput(board: RefObject<HTMLElement | null>) {
  const [pointed, setPointed] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  useLayoutEffect(() => {
    const el = board.current!;
    const unbind = bindPreviewReveal(el, id => flushSync(() => setPointed(id)));
    const root = (target: EventTarget | null) => target instanceof Element && el.contains(target)
      ? target.closest<HTMLElement>(".cs-layers > [data-layer]") : null;
    const promote = (e: MouseEvent) => {
      const frame = root(e.target);
      if (!frame?.hasAttribute("data-preview") || e.button === 1) return;
      restoreHit(e, frame, () => flushSync(() => setPointed(frame.dataset.layer!)));
    };
    const move = (e: PointerEvent) => {
      if (!e.buttons) setPointed(root(e.target)?.dataset.layer ?? null);
    };
    const leave = () => setPointed(null);
    const focus = (e: FocusEvent) => setFocused(root(e.target)?.dataset.layer ?? null);
    el.addEventListener("pointerdown", promote, true);
    el.addEventListener("dblclick", promote, true);
    el.ownerDocument.addEventListener("contextmenu", promote, true);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerleave", leave);
    el.ownerDocument.addEventListener("focusin", focus);
    return () => {
      unbind();
      el.removeEventListener("pointerdown", promote, true);
      el.removeEventListener("dblclick", promote, true);
      el.ownerDocument.removeEventListener("contextmenu", promote, true);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerleave", leave);
      el.ownerDocument.removeEventListener("focusin", focus);
    };
  }, [board]);
  return { pointed, focused };
}

export function useFramePreviews(
  api: CanvasSdkApi, board: RefObject<HTMLElement | null>, roots: Root[], drawn: Layer[],
  tree: Map<string | null, Layer[]>, tokens: Token[], active: Set<string>,
  view: { zoom: number; dpr: number; zoomingOut: boolean } | null,
) {
  const previous = useRef<ReturnType<typeof frameSources> | undefined>(undefined);
  const index = useMemo(() => frameSources(tree, tokens, previous.current), [tree, tokens]);
  useLayoutEffect(() => { previous.current = index; }, [index]);
  const { pointed, focused } = usePreviewInput(board);
  const [cache, setCache] = useState(new Map<string, Cached>());
  const page = api.view().page;
  const lastSizes = useRef(new Map<string, Target>());
  const { zoom = 1, dpr = 1 } = view ?? {};
  const sizesAt = useCallback((scale: number) => {
    const out = new Map<string, Target>();
    for (const { id } of drawn) {
      const frame = index.frames.get(id);
      if (!frame) continue;
      const { width, height, revision } = frame;
      const size = framePreviewAdapters.resolution({ width, height, zoom: scale, dpr, previousEdge: lastSizes.current.get(id)?.edge });
      if (size) out.set(id, { ...size, key: id, revision });
    }
    return out;
  }, [index, drawn, dpr]);
  const sizes = useMemo(() => sizesAt(zoom), [sizesAt, zoom]);
  const bounds = useMemo(() => new Map(roots.map(({ layer, bounds: b }) => [layer.id, b && {
    id: layer.id, left: b.x, top: b.y, right: b.x + b.w, bottom: b.y + b.h,
  }])), [roots]);
  const scene = useRef({ index, active, sizes, sizesAt, bounds, zoom, view });
  const refresh = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    lastSizes.current = sizes;
    scene.current = { index, active, sizes, sizesAt, bounds, zoom, view };
  }, [index, active, sizes, sizesAt, bounds, zoom, view]);

  useEffect(() => {
    let moving = false;
    let gesture = false;
    let disposed = false;
    const worker = createPreviewQueue<HTMLImageElement>({
      maxBytes, isInteracting: idleMs => api.dragging() || (moving && (!gesture || idleMs < minIdleMs)),
    });
    const known = new Map<string, Cached>();
    const jobs = new Map<string, Job>();
    const deferred = new Map<string, string>();
    let priorities = new Map<string, number>();
    setCache(old => old.size ? new Map() : old);
    const publish = () => {
      if (!disposed) startTransition(() => setCache(new Map(known)));
    };
    function track(entry: Cached) {
      known.set(entry.key, entry);
      entry.signal.addEventListener("abort", () => {
        if (known.get(entry.key) !== entry) return;
        known.delete(entry.key);
        publish();
      }, { once: true });
      publish();
    }

    let viewport = board.current!.getBoundingClientRect();
    let predicted: string[] = [];
    const prediction = createPreviewPrediction(ids => { predicted = ids; });
    function schedule(sampleTime?: number) {
      const { index, active, sizes, sizesAt, bounds, zoom, view } = scene.current;
      const camera = api.camera.get();
      const targets = camera.zoom === zoom ? sizes : sizesAt(camera.zoom);
      for (const id of deferred.keys()) if (!targets.has(id)) deferred.delete(id);
      const candidates = [];
      const approaching = [];
      for (const [id, target] of targets) {
        if (active.has(id)) continue;
        const box = bounds.get(id);
        const source = index.frames.get(id)!;
        const cached = known.get(id)?.revision === target.revision;
        if (moving && (target.edge > 256 || source.width * source.height > 1024 * 1024)) deferred.set(id, jobKey(target));
        const delayed = moving && deferred.get(id) === jobKey(target);
        if (delayed && !cached) continue;
        candidates.push({ id, bounds: box, width: target.width, height: target.height });
        if (box && sampleTime !== undefined && !cached) approaching.push(box);
      }
      if (sampleTime !== undefined) prediction.update({ ...camera, pageId: page, timeMs: sampleTime }, viewport, approaching);
      const plan = previewPriorities(candidates, previewArea(camera, viewport), moving ? predicted : null, maxPreviews, maxBytes);
      priorities = plan.priorities;
      for (const [id, entry] of known) {
        if (index.frames.get(id)?.revision !== entry.revision) worker.invalidate(jobKey(entry));
        else worker.setPriority(jobKey(entry), priorities.get(id) ?? maxPreviews);
      }
      let visibleWaiting = false;
      for (const [id, priority] of priorities) {
        if (priority >= plan.visibleCount) break;
        const target = targets.get(id)!;
        const job = jobs.get(id);
        if (job?.state === "ready" && jobKey(job) === jobKey(target)) continue;
        if (known.get(id)?.revision === target.revision) continue;
        visibleWaiting = true;
        break;
      }
      for (const [id, job] of jobs) {
        const priority = priorities.get(id);
        const offscreen = priority !== undefined && priority >= plan.visibleCount;
        const key = jobKey(job);
        // A stopped prediction also lies in the area warmed at rest. Don't immediately restart it.
        if (offscreen && !moving && job.speculative) deferred.set(id, key);
        const yieldSlot = offscreen && job.state === "capturing" && visibleWaiting;
        if (!yieldSlot && priority !== undefined && deferred.get(id) !== key && jobKey(targets.get(id)!) === key) {
          job.speculative = moving && offscreen;
          worker.setPriority(jobKey(job), priority);
        } else {
          jobs.delete(id);
          worker.invalidate(jobKey(job));
        }
      }
      if (moving ? !gesture : view?.zoomingOut || camera.zoom !== zoom) return;
      enqueue(targets, plan.visibleCount);
    }

    function enqueue(targets: Map<string, Target>, visibleCount: number) {
      const { index } = scene.current;
      const shared = new Map<string, HTMLImageElement>();
      for (const [id, priority] of priorities) {
        const target = targets.get(id)!;
        const { revision, width, height } = target;
        const frame = index.frames.get(id)!;
        const old = known.get(id);
        const key = jobKey(target);
        if ((old && jobKey(old) === key) || jobs.has(id) || deferred.get(id) === key) continue;
        // A canceled request can settle after a reversal has queued the same size again.
        const job: Job = { ...target, speculative: moving && priority >= visibleCount, state: "queued" };
        jobs.set(id, job);
        void worker.request({ key, revision, width, height, priority }, async signal => {
          job.state = "capturing";
          const node = api.element(id);
          if (!node || scene.current.index.frames.get(id)?.revision !== revision || scene.current.active.has(id)) return null;
          const content = previewContent(index, frame.layer, moving);
          if (!content) return null;
          const identity = width + "x" + height + content;
          const hit = shared.get(identity);
          const image = hit ?? await drawFramePreview(node, frame, target, signal, old?.image);
          job.state = "ready";
          if (!hit && !signal.aborted) shared.set(identity, image);
          return image;
        }).then(result => {
          if (jobs.get(id) !== job) return;
          jobs.delete(id);
          if (!result || result.signal.aborted) {
            if (moving) deferred.set(id, key);
            return;
          }
          track({ ...target, image: result.bitmap, signal: result.signal });
          if (known.size > maxPreviews) {
            const victim = [...known.values()].find(item => !priorities.has(item.key)) ?? known.values().next().value!;
            worker.invalidate(jobKey(victim));
          }
          if (old) worker.invalidate(jobKey(old));
        });
      }
    }

    let timer: ReturnType<typeof setTimeout>;
    function moved(isGesture: boolean) {
      if (!moving) deferred.clear();
      moving = true;
      gesture = isGesture;
      if (!gesture) prediction.reset();
      schedule(gesture && framePreviewAdapters.prediction ? performance.now() : undefined);
      clearTimeout(timer);
      timer = setTimeout(() => {
        prediction.reset();
        moving = false;
        deferred.clear();
        schedule();
      }, 80);
    }
    const off = api.camera.subscribe(moved);
    const resized = () => moved(false);
    window.addEventListener("resize", resized);
    const resize = new ResizeObserver(([entry]) => {
      viewport = entry.contentRect;
      resized();
    });
    resize.observe(board.current!);
    refresh.current = schedule;
    return () => {
      disposed = true;
      refresh.current = null;
      clearTimeout(timer);
      off();
      window.removeEventListener("resize", resized);
      resize.disconnect();
      prediction.reset();
      jobs.clear();
      worker.dispose();
    };
  }, [api, page, board]);

  useEffect(() => { refresh.current?.(); }, [api, page, index, active, sizes, bounds, view]);

  const previews = new Map<string, HTMLImageElement>();
  for (const [id, entry] of cache) {
    if (id === pointed || id === focused || active.has(id) || entry.signal.aborted) continue;
    const shown = previewToShow(sizes.get(id) ?? null, entry, null);
    if (shown) previews.set(id, shown.image);
  }
  return previews;
}
