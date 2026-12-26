const EDGES = [64, 96, 128, 192, 256, 384, 512, 768, 1024, 1536, 2048];

type FrameView = {
  width: number;
  height: number;
  zoom: number;
  dpr: number;
  previousEdge?: number;
};

export type PreviewResolution = { width: number; height: number; edge: number };

/**
 * Takes board units and returns device pixels or null for live layers. Feed back the
 * last requested edge even while it loads, clearing it on a return to live layers.
 */
export function previewResolution({ width, height, zoom, dpr, previousEdge }: FrameView): PreviewResolution | null {
  if (![width, height, zoom, dpr].every((n) => Number.isFinite(n) && n > 0)) return null;
  const previewing = previousEdge !== undefined && EDGES.includes(previousEdge);
  if (zoom >= (previewing ? 0.5 : 0.45)) return null;

  const longest = Math.max(width, height);
  const pixels = longest * zoom * dpr;
  let i = 0;
  while (i < EDGES.length - 1 && EDGES[i] < pixels) i++;
  // Promote as soon as the image would stretch. Wait for 12.5% headroom before stepping back.
  if (previewing && previousEdge === EDGES[i + 1] && pixels > EDGES[i] * 0.875) i++;
  const edge = EDGES[i];
  const short = Math.max(1, Math.round((Math.min(width, height) / longest) * edge));
  return width >= height ? { width: edge, height: short, edge } : { width: short, height: edge, edge };
}

type PreviewTarget = { key: string; revision: string; width: number; height: number };

/**
 * Pass only decoded images as ready. Check against the latest target at display time,
 * keeping the old size only while it still depicts the same frame and revision.
 */
export function previewToShow<T extends PreviewTarget>(target: PreviewTarget | null, shown: T | null, ready: T | null): T | null {
  if (!target) return null;
  const current = (image: T) => image.key === target.key && image.revision === target.revision;
  if (ready && current(ready) && ready.width === target.width && ready.height === target.height) return ready;
  return shown && current(shown) ? shown : null;
}
