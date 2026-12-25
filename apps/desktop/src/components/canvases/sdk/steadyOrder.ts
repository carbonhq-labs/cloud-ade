import { useLayoutEffect, useMemo, useRef } from "react";
import { resolve, type Document, type Layer } from "../document";
import { ancestorsOf } from "./doc";

/** Siblings in the order their elements sit in the page. `levels` paints them in the document's order where the two differ. */
export type Steady = { layers: Layer[]; levels?: ReadonlyMap<string, number> };

const holding = new WeakMap<Layer[], Set<string>>();

/** Every React layer in the document, and every layer with one inside. */
function holders(doc: Document) {
  let ids = holding.get(doc.elements);
  if (!ids) {
    ids = new Set();
    for (const l of doc.elements) if (l.kind === "React") for (const id of [l.id, ...ancestorsOf(doc, l.id)]) ids.add(id);
    holding.set(doc.elements, ids);
  }
  return ids;
}

/**
 * Whether a z-index on the layer changes only its place among its siblings. `rotate` already makes a
 * stacking context, even at 0deg, and every layer Carbon creates has one. On a layer without it, a
 * z-index would cut the blend modes inside off from what lies behind.
 */
function stacksAlone(layer: Layer, doc: Document) {
  const rotate = resolve(layer.style.rotate, doc.tokens);
  return !!rotate && rotate !== "none";
}

const ownPlace = ({ style }: Layer) => (!!style.zIndex && style.zIndex !== "auto") || !!style.order;

/**
 * Keeps siblings' elements where they are when the document reorders them, since an iframe reloads
 * when its element moves. `kept` is their order so far. Only siblings with a component among them
 * are held, and never where a z-index could change what is drawn.
 */
export function steadyOrder(kept: readonly Layer[], siblings: Layer[], doc: Document, parent: Layer | null): Steady {
  const held = holders(doc);
  if (!siblings.some((l) => held.has(l.id))) return { layers: siblings };
  const now = new Map(siblings.map((l) => [l.id, l]));
  const survivors = kept.flatMap((l) => now.get(l.id) ?? []);
  const had = new Set(survivors.map((l) => l.id));
  // A new layer goes right after the one it follows in the document.
  const after = new Map<string | null, Layer[]>([[null, []]]);
  let last: string | null = null;
  for (const l of siblings) {
    if (had.has(l.id)) after.set((last = l.id), []);
    else after.get(last)!.push(l);
  }
  const layers = [...after.get(null)!, ...survivors.flatMap((l) => [l, ...after.get(l.id)!])];
  const at = new Map(layers.map((l, i) => [l.id, i]));
  const levels = new Map<string, number>();
  let level = 0,
    before = -1;
  for (const l of siblings) {
    const i = at.get(l.id)!;
    if (i < before) level++;
    levels.set(l.id, level);
    before = i;
  }
  if (!level) return { layers: siblings };
  const safe = (!parent || stacksAlone(parent, doc)) && siblings.every((l) => stacksAlone(l, doc) && !ownPlace(l));
  return safe ? { layers, levels } : { layers: siblings };
}

/** `steadyOrder` for as long as the siblings' parent is on the board; `live` is off for stills, which run nothing. */
export function useSteadyOrder(siblings: Layer[], doc: Document, parent: Layer | null, live: boolean): Steady {
  // Written once drawn, so a render React drops never counts as where the elements are.
  const kept = useRef<readonly Layer[]>([]);
  const steady = useMemo(() => (live ? steadyOrder(kept.current, siblings, doc, parent) : { layers: siblings }), [siblings, doc, parent, live]);
  useLayoutEffect(() => {
    kept.current = steady.layers;
  }, [steady]);
  return steady;
}

/** Puts a copied layer's elements back in the document's order, so a copy placed anywhere stacks as the board does. */
export function unstack(copy: HTMLElement) {
  const leveled = [...copy.querySelectorAll<HTMLElement>("[data-level]")];
  const level = (el: HTMLElement) => Number(el.dataset.level);
  for (const parent of new Set(leveled.map((el) => el.parentElement!)))
    parent.append(...leveled.filter((el) => el.parentElement === parent).sort((a, b) => level(a) - level(b)));
  for (const el of [copy, ...leveled]) {
    if (el.dataset.level === undefined) continue;
    delete el.dataset.level;
    el.style.zIndex = el.style.order = "";
  }
}
