import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { Layer, Token } from "../document";
import type { Bounds } from "../pageLayers";
import type { CanvasSdkApi } from "./parts";
import { frameSources, previewContent } from "./framePreview";
import { drawFramePreview } from "./drawFramePreview";
import { bindPreviewReveal, restoreHit } from "./previewHit";
import { previewResolution, previewToShow } from "./previewResolution";
import { createPreviewQueue, type PreviewTarget, type CachedPreview } from "./previewQueue";
import { createPreviewPrediction, previewArea } from "./previewPrediction";

export const framePreviewAdapters = { resolution: previewResolution, prediction: true };
const minIdleMs = 6;
type Root = { layer: Layer; bounds?: Bounds };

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
  const [cache, setCache] = useState(new Map<string, CachedPreview<HTMLImageElement>>());
  const page = api.view().page;
  const lastSizes = useRef(new Map<string, PreviewTarget>());
  const { zoom = 1, dpr = 1 } = view ?? {};
  const sizesAt = useCallback((scale: number) => {
    const out = new Map<string, PreviewTarget>();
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
    const queue = createPreviewQueue<HTMLImageElement>({
      isInteracting: idleMs => api.dragging() || (moving && (!gesture || idleMs < minIdleMs)),
      onChange: cache => startTransition(() => setCache(cache)),
    });
    setCache(old => old.size ? new Map() : old);

    let viewport = board.current!.getBoundingClientRect();
    let predicted: string[] = [];
    const prediction = createPreviewPrediction(ids => { predicted = ids; });
    function schedule(sampleTime?: number) {
      const { index, active, sizes, sizesAt, bounds, zoom, view } = scene.current;
      const camera = api.camera.get();
      const targets = camera.zoom === zoom ? sizes : sizesAt(camera.zoom);
      const shared = new Map<string, HTMLImageElement>();
      queue.update({
        targets, frames: index.frames, bounds, active, view: previewArea(camera, viewport),
        paused: moving ? !gesture : view?.zoomingOut || camera.zoom !== zoom,
        prediction: !moving ? null : sampleTime === undefined ? predicted : approaching => {
          prediction.update({ ...camera, pageId: page, timeMs: sampleTime }, viewport, approaching);
          return predicted;
        },
      }, async (target, signal, previous) => {
        const { key: id, revision, width, height } = target;
        const node = api.element(id);
        if (!node || scene.current.index.frames.get(id)?.revision !== revision || scene.current.active.has(id)) return null;
        const frame = index.frames.get(id)!;
        const content = previewContent(index, frame.layer, moving);
        if (!content) return null;
        const identity = width + "x" + height + content;
        const hit = shared.get(identity);
        if (hit) return hit;
        const image = await drawFramePreview(node, frame, target, signal, previous);
        if (!signal.aborted) shared.set(identity, image);
        return image;
      });
    }

    let timer: ReturnType<typeof setTimeout>;
    function moved(isGesture: boolean) {
      moving = true;
      gesture = isGesture;
      if (!gesture) prediction.reset();
      schedule(gesture && framePreviewAdapters.prediction ? performance.now() : undefined);
      clearTimeout(timer);
      timer = setTimeout(() => {
        prediction.reset();
        moving = false;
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
      refresh.current = null;
      clearTimeout(timer);
      off();
      window.removeEventListener("resize", resized);
      resize.disconnect();
      prediction.reset();
      queue.dispose();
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
