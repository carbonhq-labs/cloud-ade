import type { Document, Layer } from "./document";
import { same } from "./draftMerge";

/** What an agent's draft holds: the reader edits everything else, and the two are merged. */
export type DraftLock = {
  /** Top-level layers the draft works in, each held with everything inside it. */
  roots: ReadonlySet<string>;
  /** Pages the draft changed, by their own settings and comments. Their layers stay free. */
  pages: ReadonlySet<string>;
  /** Pages only the draft has. A layer put there would have no page in the saved canvas. */
  added: ReadonlySet<string>;
  /** Pages the draft deleted a layer from. The saved canvas still has it there, so the page has to stay. */
  cleared: ReadonlySet<string>;
  tokens: ReadonlySet<string>;
  /** Page dividers the draft added or deleted. */
  dividers: ReadonlySet<string>;
};

export const HELD = "This part is locked until the agent's draft is saved, kept or discarded.";

const indexes = new WeakMap<Layer[], Map<string, Layer>>();
function layerIndex(doc: Document) {
  const index = indexes.get(doc.elements) ?? new Map(doc.elements.map((l) => [l.id, l]));
  indexes.set(doc.elements, index);
  return index;
}

const roots = new WeakMap<Layer[], (id: string) => string>();
/** The top-level layer over each one. Kept per list, since a drag or the inspector asks for many layers one at a time. */
function rootsOf(doc: Document) {
  const kept = roots.get(doc.elements) ?? findRoots(doc);
  roots.set(doc.elements, kept);
  return kept;
}

function findRoots(doc: Document) {
  const layers = layerIndex(doc);
  const known = new Map<string, string>();
  return (id: string): string => {
    const path: string[] = [];
    let at = id;
    for (let parent = layers.get(at)?.parent; parent && !known.has(at); parent = layers.get(at)?.parent) {
      path.push(at);
      at = parent;
    }
    const root = known.get(at) ?? at;
    for (const step of path) known.set(step, root);
    return root;
  };
}

/** Rows that differ between two lists, or that only one of them has. */
function changedRows<T extends { id: string }>(before: T[], after: T[]) {
  const old = new Map(before.map((row) => [row.id, row]));
  const changed = new Set<string>();
  for (const row of after) {
    if (!same(old.get(row.id), row)) changed.add(row.id);
    old.delete(row.id);
  }
  for (const id of old.keys()) changed.add(id);
  return changed;
}

/** Frames whose shared children the draft put in another order. */
function reordered(saved: Document, draft: Document) {
  const [was, now] = [layerIndex(saved), layerIndex(draft)];
  const children = (doc: Document) => {
    const out = new Map<string, string[]>();
    for (const { id, parent } of doc.elements) {
      if (!parent || was.get(id)?.parent !== parent || now.get(id)?.parent !== parent) continue;
      const list = out.get(parent);
      if (list) list.push(id);
      else out.set(parent, [id]);
    }
    return out;
  };
  const before = children(saved);
  return [...children(draft)].filter(([parent, ids]) => !same(ids, before.get(parent))).map(([parent]) => parent);
}

/** Without their places, which move with every page added or deleted above them. */
const dividerIds = (doc: Document) => (doc.dividers ?? []).map(({ id }) => ({ id }));

export function draftLock(saved: Document, draft: Document): DraftLock {
  const held = new Set<string>();
  const changed = [...changedRows(saved.elements, draft.elements), ...reordered(saved, draft)];
  if (changed.length) {
    // A layer moved between frames holds both.
    const [was, now] = [layerIndex(saved), layerIndex(draft)];
    const [from, to] = [rootsOf(saved), rootsOf(draft)];
    for (const id of changed) {
      if (was.has(id)) held.add(from(id));
      if (now.has(id)) held.add(to(id));
    }
  }
  const kept = new Set(saved.pages.map((page) => page.id));
  return {
    roots: held,
    pages: changedRows(saved.pages, draft.pages),
    added: new Set(draft.pages.filter((page) => !kept.has(page.id)).map((page) => page.id)),
    cleared: new Set(saved.elements.filter((l) => changed.length && !layerIndex(draft).has(l.id)).map((l) => l.page)),
    tokens: changedRows(saved.tokens, draft.tokens),
    dividers: changedRows(dividerIds(saved), dividerIds(draft)),
  };
}

/** Whether the lock holds this layer, by its frame or its page. */
export function holdsLayer(lock: DraftLock, doc: Document, id: string) {
  const layer = layerIndex(doc).get(id);
  return !!layer && (lock.added.has(layer.page) || lock.roots.has(rootsOf(doc)(id)));
}

/**
 * Whether an edit changes anything the draft holds, or puts something into it or takes it out. One
 * that leaves only pages the draft added counts too, as the saved canvas would have none.
 */
export function crossesLock(lock: DraftLock, before: Document, after: Document) {
  const held = (doc: Document) => {
    const root = rootsOf(doc);
    return doc.elements.filter((l: Layer) => lock.added.has(l.page) || lock.roots.has(root(l.id)));
  };
  const rows = <T extends { id: string }>(list: T[], ids: ReadonlySet<string>) => [...ids].map((id) => list.find((row) => row.id === id));
  return (
    after.pages.every((page) => lock.added.has(page.id)) ||
    before.pages.some((page) => lock.cleared.has(page.id) && !after.pages.some((p) => p.id === page.id)) ||
    !same(rows(dividerIds(before), lock.dividers), rows(dividerIds(after), lock.dividers)) ||
    !same(rows(before.pages, lock.pages), rows(after.pages, lock.pages)) ||
    !same(rows(before.tokens, lock.tokens), rows(after.tokens, lock.tokens)) ||
    !same(held(before), held(after))
  );
}
