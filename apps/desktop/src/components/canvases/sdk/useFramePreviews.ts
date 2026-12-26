import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { Layer, Token } from "../document";
import type { Bounds } from "../pageLayers";
import type { CanvasSdkApi } from "./parts";
import { frameSources, previewContent, type PreviewSize } from "./framePreview";
import { drawFramePreview } from "./drawFramePreview";
import { intersects } from "./paintBounds";
import { bindPreviewReveal, restoreHit } from "./previewHit";
import { previewResolution, previewToShow } from "./previewResolution";
import { createPreviewQueue } from "./previewQueue";
import { createPreviewPrediction } from "./previewPrediction";

export const framePreviewAdapters = { resolution: previewResolution };
const maxPreviews = 64;
const maxBytes = 64 * 1024 * 1024;
type Root = { layer: Layer; bounds?: Bounds };
type Target = PreviewSize & { key: string; revision: string };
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
  const [settled, setSettled] = useState(0);
  const lastSizes = useRef(new Map<string, Target>());
  const { zoom = 1, dpr = 1 } = view ?? {};
  const sizes = useMemo(() => {
    const out = new Map<string, Target>();
    for (const { id } of drawn) {
      const frame = index.frames.get(id);
      if (!frame) continue;
      const { width, height, revision } = frame;
      const size = framePreviewAdapters.resolution({ width, height, zoom, dpr, previousEdge: lastSizes.current.get(id)?.edge });
      if (size) out.set(id, { ...size, key: id, revision });
    }
    return out;
  }, [index, drawn, zoom, dpr]);
  useLayoutEffect(() => { lastSizes.current = sizes; }, [sizes]);

  const candidates = useMemo(() => roots.flatMap(({ layer, bounds: b }) => sizes.has(layer.id) && b
    ? [{ id: layer.id, left: b.x, top: b.y, right: b.x + b.w, bottom: b.y + b.h }] : []), [roots, sizes]);
  const predictions = useRef<string[]>([]);
  const queue = useRef<ReturnType<typeof createPreviewQueue<HTMLImageElement>> | null>(null);
  const moving = useRef(false);
  const pending = useRef(new Map<string, Target>());
  const ready = useRef(new Map<string, Cached>());
  // An eviction listener must not retain the capture batch or the previous resolution.
  const track = useCallback((entry: Cached) => {
    const owner = queue.current;
    const known = ready.current;
    known.set(entry.key, entry);
    entry.signal.addEventListener("abort", () => {
      if (known.get(entry.key) !== entry) return;
      known.delete(entry.key);
      if (queue.current === owner) startTransition(() => setCache(new Map(known)));
    }, { once: true });
    startTransition(() => setCache(new Map(known)));
  }, []);
  const scene = useRef({ candidates, active });
  useLayoutEffect(() => {
    scene.current = { candidates, active };
  }, [candidates, active]);

  useEffect(() => {
    const worker = createPreviewQueue<HTMLImageElement>({ maxBytes, isInteracting: () => moving.current || api.dragging() });
    queue.current = worker;
    setCache(old => old.size ? new Map() : old);
    const prediction = createPreviewPrediction(ids => { predictions.current = ids; });
    let viewport = board.current!.getBoundingClientRect();
    const resize = new ResizeObserver(([entry]) => {
      viewport = entry.contentRect;
      prediction.reset();
    });
    resize.observe(board.current!);
    let timer: ReturnType<typeof setTimeout>;
    const moved = () => {
      const camera = api.camera.get();
      prediction.update({ ...camera, pageId: page, timeMs: performance.now() }, viewport, scene.current.candidates);
      if (!moving.current) {
        for (const job of pending.current.values()) worker.invalidate(jobKey(job));
        pending.current.clear();
      }
      moving.current = true;
      clearTimeout(timer);
      timer = setTimeout(() => {
        moving.current = false;
        startTransition(() => setSettled(n => n + 1));
      }, 80);
    };
    const off = api.camera.subscribe(moved);
    window.addEventListener("resize", moved);
    return () => {
      clearTimeout(timer);
      moving.current = false;
      off();
      window.removeEventListener("resize", moved);
      resize.disconnect();
      prediction.reset();
      queue.current = null;
      worker.dispose();
      ready.current.clear();
      pending.current.clear();
    };
  }, [api, page, board]);

  useEffect(() => {
    const worker = queue.current!;
    const known = ready.current;
    const jobs = pending.current;
    for (const [id, entry] of known) {
      if (index.frames.get(id)?.revision !== entry.revision) worker.invalidate(jobKey(entry));
    }
    for (const [id, job] of jobs) {
      const next = sizes.get(id);
      if (!next || jobKey(next) !== jobKey(job) || active.has(id)) {
        jobs.delete(id);
        worker.invalidate(jobKey(job));
      }
    }
    if (!sizes.size || view?.zoomingOut || moving.current) return;
    const visible = api.viewport.visible();
    const predicted = predictions.current;
    const rank = (r: Root) => intersects(r.bounds, visible) ? 0 : (predicted.indexOf(r.layer.id) + 1 || 6);
    const ordered = roots.filter(r => sizes.has(r.layer.id) && !active.has(r.layer.id)).sort((a, b) => rank(a) - rank(b));
    const priorities = new Map<string, number>();
    let bytes = 0;
    for (const { layer } of ordered) {
      const { width, height } = sizes.get(layer.id)!;
      const cost = 4 * width * height;
      if (bytes + cost > maxBytes) continue;
      bytes += cost;
      priorities.set(layer.id, priorities.size);
      if (priorities.size === maxPreviews) break;
    }
    for (const [id, entry] of known) worker.setPriority(jobKey(entry), priorities.get(id) ?? maxPreviews);
    for (const [id, job] of jobs) {
      const priority = priorities.get(id);
      if (priority !== undefined) worker.setPriority(jobKey(job), priority);
      else {
        jobs.delete(id);
        worker.invalidate(jobKey(job));
      }
    }
    const shared = new Map<string, HTMLImageElement>();
    for (const [id, priority] of priorities) {
      const target = sizes.get(id)!;
      const { revision, width, height } = target;
      const frame = index.frames.get(id)!;
      const old = known.get(id);
      const key = jobKey(target);
      if ((old && jobKey(old) === key) || jobs.has(id)) continue;
      jobs.set(id, target);
      void worker.request({ key, revision, width, height, priority }, async signal => {
        const node = api.element(id);
        if (!node || previous.current?.frames.get(id)?.revision !== revision || scene.current.active.has(id)) return null;
        const content = previewContent(index, frame.layer);
        if (!content) return null;
        const identity = width + "x" + height + content;
        const hit = shared.get(identity);
        if (hit) return hit;
        const image = await drawFramePreview(node, frame, target, signal, old?.image);
        if (!signal.aborted) shared.set(identity, image);
        return image;
      }).then(result => {
        if (jobs.get(id) !== target) return;
        jobs.delete(id);
        if (!result || result.signal.aborted) return;
        const entry = { ...target, image: result.bitmap, signal: result.signal };
        track(entry);
        if (known.size > maxPreviews) {
          const victim = [...known.values()].find(item => !priorities.has(item.key)) ?? known.values().next().value!;
          worker.invalidate(jobKey(victim));
        }
        if (old) worker.invalidate(jobKey(old));
      });
    }
  }, [api, page, index, roots, sizes, active, settled, view, track]);

  const previews = new Map<string, HTMLImageElement>();
  for (const [id, entry] of cache) {
    if (id === pointed || id === focused || active.has(id) || entry.signal.aborted) continue;
    const shown = previewToShow(sizes.get(id) ?? null, entry, null);
    if (shown) previews.set(id, shown.image);
  }
  return previews;
}
