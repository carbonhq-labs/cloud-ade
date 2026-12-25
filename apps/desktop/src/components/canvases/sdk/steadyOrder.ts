import { useLayoutEffect, useMemo, useRef } from "react";
import { resolve, type Document, type Layer } from "../document";
import { ancestorsOf } from "./doc";

/** Where a layer whose element sits elsewhere is painted, and its index among its siblings in the document. */
export type StackPlace = { level: number; order: number };

/** Siblings in the order their elements sit in the page. `places` puts each where the document has it, where the two differ. */
export type Steady = { layers: Layer[]; places?: ReadonlyMap<string, StackPlace> };

/** The layers `test` picks with every layer around them, worked out once per document. */
function around(test: (layer: Layer) => boolean, itself: boolean) {
  const known = new WeakMap<Layer[], Set<string>>();
  return (doc: Document) => {
    let ids = known.get(doc.elements);
    if (!ids) {
      ids = new Set();
      for (const l of doc.elements) {
        if (!test(l)) continue;
        if (itself) ids.add(l.id);
        for (const id of ancestorsOf(doc, l.id)) ids.add(id);
      }
      known.set(doc.elements, ids);
    }
    return ids;
  };
}

const set = (value: string | undefined, none: string) => !!value && value !== none;
const holders = around((l) => l.kind === "React", true);
/** Layers with something inside that shows what lies behind the layer. A stacking context would cut it off, as `keepsStacking` says. */
const seenThrough = around(({ style, effects }) =>
  set(style.mixBlendMode, "normal") || effects.some((e) => e.enabled && e.kind === "Backdrop filter"), false);

/** Whether the layer is a stacking context as it is. `rotate` makes one, even at 0deg, and every layer Carbon creates has it. */
function isContext(layer: Layer, doc: Document) {
  return set(resolve(layer.style.rotate, doc.tokens), "none");
}

/**
 * Keeps siblings' elements where they are when the document reorders them, since an iframe reloads
 * when its element moves. `kept` is their order so far. Only siblings with a component among them
 * are held, and never where a z-index could change what is drawn: under a parent that would not
 * contain it, or on a layer with something inside that needs what lies behind. No layer has a
 * z-index or an `order` of its own to respect, since `styleKeys` admits neither.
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
  if (layers.every((l, i) => l === siblings[i])) return { layers: siblings };
  const safe = (!parent || isContext(parent, doc)) && siblings.every((l) => isContext(l, doc) || !seenThrough(doc).has(l.id));
  if (!safe) return { layers: siblings };
  const at = new Map(layers.map((l, i) => [l.id, i]));
  const places = new Map<string, StackPlace>();
  let level = 0,
    before = -1;
  siblings.forEach(({ id }, order) => {
    const i = at.get(id)!;
    if (i < before) level++;
    places.set(id, { level, order });
    before = i;
  });
  return { layers, places };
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

/** Puts a copied layer's elements back as the document has them, so a copy placed anywhere stacks as the board does. */
export function unstack(copy: HTMLElement) {
  const placed = [...copy.querySelectorAll<HTMLElement>("[data-place]")];
  const place = (el: HTMLElement) => Number(el.dataset.place);
  const families = new Map<HTMLElement, HTMLElement[]>();
  for (const el of placed) families.set(el.parentElement!, [...(families.get(el.parentElement!) ?? []), el]);
  for (const [parent, family] of families) parent.append(...family.sort((a, b) => place(a) - place(b)));
  for (const el of [copy, ...placed]) {
    if (el.dataset.place === undefined) continue;
    delete el.dataset.place;
    el.style.zIndex = el.style.order = "";
  }
}
