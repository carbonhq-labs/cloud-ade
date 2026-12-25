import type { Document } from "@/components/canvases/document";
import { ancestorsOf, byId, topmost } from "./doc";

/** The layers a press on `id` may pick, deepest first: it and its ancestors, less the top-level frame around them. */
function pickable(doc: Document, id: string): string[] {
  const path = [id, ...ancestorsOf(doc, id)];
  const top = byId(doc).get(path.at(-1)!);
  return path.length > 1 && top?.kind === "Frame" && !top.group ? path.slice(0, -1) : path;
}

/**
 * The layer a press on `id` picks: the outermost, unless one under the pointer is already
 * selected. That one stays picked, so a drag moves it and a double-click goes on from it.
 */
export function pickAt(doc: Document, selected: readonly string[], id: string): string {
  const path = pickable(doc, id);
  return path.find((k) => selected.includes(k)) ?? path.at(-1)!;
}

/** The layer one level below the selected one on the way down to `id`; none once `id` itself is selected. */
export function deeperAt(doc: Document, selected: readonly string[], id: string): string | undefined {
  const path = pickable(doc, id);
  return path[path.findIndex((k) => selected.includes(k)) - 1];
}

/** What ⌥ measures to from a nested selection: the layer over `id` that sits beside it or beside a layer around it. */
export function besideAt(doc: Document, selected: readonly string[], id: string): string | undefined {
  const around = new Set(selected.flatMap((k) => ancestorsOf(doc, k)));
  return pickable(doc, id).find((k) => around.has(byId(doc).get(k)?.parent ?? ""));
}

/** What Escape selects: each layer's parent, or nothing once every layer sits on the page. */
export function parentsOf(doc: Document, selected: string[]): string[] {
  const layers = byId(doc);
  const tops = topmost(doc, selected);
  if (!tops.some((k) => layers.get(k)?.parent)) return [];
  return topmost(doc, [...new Set(tops.map((k) => layers.get(k)?.parent ?? k))]);
}
