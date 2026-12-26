import { arrangePages, pageEntries, removeToken, type CommentMessage, type Document, type Layer, type Page } from "./document";

type Row = { id: string };
type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields => !!value && typeof value === "object" && !Array.isArray(value);
/** A list of rows with ids, or none yet: a missing or emptied list still takes the other side's additions. */
const isRows = (value: unknown): value is Row[] | undefined =>
  value === undefined || (Array.isArray(value) && value.every((row) => typeof row?.id === "string"));
const byId = <T extends Row>(rows: T[]) => new Map(rows.map((row) => [row.id, row]));

/** Equal in what a saved file would hold, so a key set to undefined counts as missing. */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((v, i) => same(v, (b as unknown[])[i]));
  const x = a as Fields,
    y = b as Fields;
  return Object.keys(x).every((key) => same(x[key], y[key])) && Object.keys(y).every((key) => y[key] === undefined || x[key] !== undefined);
}

/**
 * The order of `kept`: the draft's where it reordered the rows all three share, else the saved
 * one's. A row only the other side has goes after the row it followed there.
 */
function mergeOrder(base: string[], draft: string[], saved: string[], kept: Set<string>): string[] {
  // The start and the end are mostly alike on all sides and stay as they are, whatever is between them.
  const least = Math.min(base.length, draft.length, saved.length);
  const fromEnd = (ids: string[], n: number) => ids[ids.length - 1 - n];
  let head = 0, tail = 0;
  while (head < least && draft[head] === saved[head] && base[head] === saved[head]) head++;
  while (tail < least - head && fromEnd(draft, tail) === fromEnd(saved, tail) && fromEnd(base, tail) === fromEnd(saved, tail)) tail++;
  if (head || tail) {
    const between = (ids: string[]) => ids.slice(head, ids.length - tail);
    const left = (ids: string[]) => ids.filter((id) => kept.has(id));
    return [...left(saved.slice(0, head)), ...mergeOrder(between(base), between(draft), between(saved), kept), ...left(saved.slice(saved.length - tail))];
  }
  const [b, d, s] = [new Set(base), new Set(draft), new Set(saved)];
  const shared = (ids: string[]) => ids.filter((id) => b.has(id) && d.has(id) && s.has(id));
  const was = shared(base);
  const moved = shared(draft).some((id, i) => id !== was[i]);
  const [first, second] = moved ? [draft, saved] : [saved, draft];
  const main = first.filter((id) => kept.has(id));
  const placed = new Set(main);
  const following = new Map<string | null, string[]>();
  let last: string | null = null;
  for (const id of second) {
    if (placed.has(id)) last = id;
    else if (kept.has(id)) following.set(last, [...(following.get(last) ?? []), id]);
  }
  return [...(following.get(null) ?? []), ...main.flatMap((id) => [id, ...(following.get(id) ?? [])])];
}

/** Rows matched on id. A row one side deleted and the other changed stays, so no edit is lost to a delete. */
function mergeRows<T extends Row>(base: T[], draft: T[], saved: T[], merge: (b: T | undefined, d: T, s: T) => T): T[] {
  const [b, d, s] = [byId(base), byId(draft), byId(saved)];
  const rows = new Map<string, T>();
  for (const id of new Set([...s.keys(), ...d.keys()])) {
    const [was, drafted, kept] = [b.get(id), d.get(id), s.get(id)];
    if (drafted && kept) rows.set(id, merge(was, drafted, kept));
    else {
      const left = (drafted ?? kept)!;
      if (!was || !same(left, was)) rows.set(id, left);
    }
  }
  const ids = (list: T[]) => list.map((row) => row.id);
  return mergeOrder(ids(base), ids(draft), ids(saved), new Set(rows.keys())).map((id) => rows.get(id)!);
}

/** What changed on one side is taken, and the draft's where both changed the same value. */
function mergeValue(base: unknown, draft: unknown, saved: unknown): unknown {
  if (same(draft, saved) || same(draft, base)) return saved;
  if (same(saved, base)) return draft;
  if (isFields(draft) && isFields(saved)) return mergeFields(isFields(base) ? base : {}, draft, saved);
  if ((draft || saved) && isRows(draft) && isRows(saved)) return mergeRows((isRows(base) && base) || [], draft ?? [], saved ?? [], mergeValue as (b: Row | undefined, d: Row, s: Row) => Row);
  return draft;
}

function mergeFields(base: Fields, draft: Fields, saved: Fields) {
  const out: Fields = {};
  for (const key of new Set([...Object.keys(saved), ...Object.keys(draft)])) {
    const value = (key === "replies" ? mergeReplies : mergeValue)(base[key], draft[key], saved[key]);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** A comment's replies have no ids, so each is known by what it says and when. Both sides' are kept, in time order. */
function mergeReplies(base: unknown, draft: unknown, saved: unknown): unknown {
  if (same(draft, saved) || same(draft, base)) return saved;
  if (same(saved, base)) return draft;
  const rows = (value: unknown) => {
    const seen = new Map<string, number>();
    return ((value ?? []) as CommentMessage[]).map((reply) => {
      const key = JSON.stringify([reply.timestamp, reply.author, reply.text]);
      seen.set(key, (seen.get(key) ?? 0) + 1);
      return { id: key + seen.get(key), reply };
    });
  };
  return mergeRows(rows(base), rows(draft), rows(saved), (_, __, s) => s)
    .sort((a, b) => a.reply.timestamp.localeCompare(b.reply.timestamp) || a.id.localeCompare(b.id))
    .map((row) => row.reply);
}

const pick = (from: object, keys: string[]) => keys.map((key) => (from as Fields)[key]);

/** Values that only mean something together, so they are taken from one side whole. */
function together(out: Fields, keys: string[], base: object | undefined, draft: object, saved: object) {
  const from = same(pick(draft, keys), pick(base ?? {}, keys)) ? saved : draft;
  for (const key of keys) {
    const value = (from as Fields)[key];
    if (value === undefined) delete out[key];
    else out[key] = value;
  }
}

function mergeLayer(base: Layer | undefined, draft: Layer, saved: Layer): Layer {
  const whole = mergeValue(base, draft, saved);
  if (whole === draft || whole === saved) return whole as Layer;
  const out = whole as Layer & Fields;
  // A position is measured from the parent, so it goes with whichever side chose the parent.
  const place = ["page", "parent"];
  const moved = (side: Layer) => !base || !same(pick(side, place), pick(base, place));
  if (moved(draft) || moved(saved)) Object.assign(out, Object.fromEntries([...place, "x", "y"].map((key) => [key, (moved(draft) ? draft : saved)[key as "x"]])));
  together(out, ["text", "runs"], base, draft, saved);
  if (draft.path || saved.path) {
    // A saved path must match its layer's size.
    const shape = (l: Layer) => ({ path: l.path, shape: l.shape, width: l.style.width, height: l.style.height });
    const from = base && same(shape(draft), shape(base)) ? saved : draft;
    together(out, ["path", "shape"], undefined, from, from);
    const style = { ...out.style };
    together(style, ["width", "height"], undefined, from.style, from.style);
    out.style = style;
  }
  return out;
}

/** Puts back what a kept layer needs around it, then orders each parent's children on their own. */
function mergeLayers(base: Document, draft: Document, saved: Document): Layer[] {
  const layers = byId(mergeRows(base.elements, draft.elements, saved.elements, mergeLayer));
  const [d, s] = [byId(draft.elements), byId(saved.elements)];
  // The walk reaches the layers it adds, so a chain of deleted frames comes back whole.
  const restoreParents = () => {
    for (const layer of layers.values()) {
      const parent = layer.parent && !layers.has(layer.parent) ? (s.get(layer.parent) ?? d.get(layer.parent)) : undefined;
      if (parent) layers.set(parent.id, parent);
    }
  };
  restoreParents();
  // Each side can put one frame inside the other. The draft's places cannot loop on their own.
  const looped = (id: string) => {
    const seen = new Set<string>();
    for (let at: string | null | undefined = id; at; at = layers.get(at)?.parent) {
      if (seen.has(at)) return seen;
      seen.add(at);
    }
  };
  for (const id of layers.keys()) {
    const loop = looped(id);
    for (const key of loop ?? []) {
      const own = d.get(key);
      if (own) layers.set(key, { ...layers.get(key)!, page: own.page, parent: own.parent, x: own.x, y: own.y });
    }
  }
  restoreParents();
  const root = new Map<string, Layer>();
  const rootOf = (layer: Layer): Layer => {
    const known = root.get(layer.id);
    if (known) return known;
    const top = layer.parent ? rootOf(layers.get(layer.parent)!) : layer;
    root.set(layer.id, top);
    return top;
  };
  for (const layer of layers.values()) {
    const { page } = rootOf(layer);
    if (layer.page !== page) layers.set(layer.id, { ...layer, page });
  }

  const ids = (doc: Document) => doc.elements.map((l) => l.id);
  const flat = mergeOrder(ids(base), ids(draft), ids(saved), new Set(layers.keys()));
  const siblings = (rows: Iterable<Layer>) => {
    const groups = new Map<string, string[]>();
    for (const { id, page, parent } of rows) {
      const key = parent ?? "page:" + page;
      const group = groups.get(key);
      if (group) group.push(id);
      else groups.set(key, [id]);
    }
    return groups;
  };
  const [was, drafted, kept] = [siblings(base.elements), siblings(draft.elements), siblings(saved.elements)];
  const next = new Map<string, string>();
  for (const [key, group] of siblings(flat.map((id) => layers.get(id)!))) {
    const order = mergeOrder(was.get(key) ?? [], drafted.get(key) ?? [], kept.get(key) ?? [], new Set(group));
    const rest = new Set(order);
    const all = order.length === group.length ? order : [...order, ...group.filter((id) => !rest.has(id))];
    group.forEach((id, i) => next.set(id, all[i]));
  }
  return flat.map((id) => layers.get(next.get(id)!)!);
}

function mergePages(base: Document, draft: Document, saved: Document, elements: Layer[]): Pick<Document, "pages" | "dividers"> {
  const merge = (b: Page | undefined, d: Page, s: Page) => mergeValue(b, d, s) as Page;
  const pages = byId(mergeRows(base.pages, draft.pages, saved.pages, merge));
  const needed = new Set(elements.map((l) => l.page));
  // Each side deleted what the other kept. The saved one's stays: the editor saves what this returns.
  if (!pages.size) needed.add(saved.pages[0].id);
  for (const page of [...saved.pages, ...draft.pages]) if (needed.has(page.id) && !pages.has(page.id)) pages.set(page.id, page);
  // A divider's index counts the pages before it, so the two are ordered as one list, and a page
  // added or deleted above one does not count as a change to it.
  const placeless = (doc: Document) => (doc.dividers ?? []).map(({ id }) => ({ id }));
  const dividers = mergeRows(placeless(base), placeless(draft), placeless(saved), (_, __, s) => s);
  const at = (doc: Document) => pageEntries(doc).map((entry) => entry.id);
  const order = mergeOrder(at(base), at(draft), at(saved), new Set([...pages.keys(), ...dividers.map((row) => row.id)]));
  const arranged = arrangePages(saved, order.map((id) => {
    const page = pages.get(id);
    return page ? { id, page } : { id, kind: "divider" as const };
  }));
  return { pages: arranged.pages, dividers: arranged.dividers?.length || saved.dividers ? arranged.dividers : undefined };
}

/**
 * Puts what `draft` changed since `base` onto `saved`. The one place a draft meets a canvas that
 * changed under it: the server runs it through the agent bundle, and the editor on each edit.
 *
 * Different layers, and different values on one layer, both survive. Where both changed the same
 * value the draft's is taken, since the board shows the draft, and discarding it brings the saved
 * one back. Parts neither side changed keep the saved document's objects.
 */
export function mergeDraft(base: Document, draft: Document, saved: Document): Document {
  const elements = mergeLayers(base, draft, saved);
  const tokens = mergeRows(base.tokens, draft.tokens, saved.tokens, (b, d, s) => mergeValue(b, d, s) as (typeof d));
  let out: Document = { ...saved, ...mergePages(base, draft, saved, elements), elements, tokens };
  if (!out.dividers) delete out.dividers;
  // One side can use a token the other deleted, or that only the draft has. It keeps the value.
  const left = byId(tokens);
  for (const token of byId([...saved.tokens, ...draft.tokens, ...base.tokens]).values()) {
    if (!left.has(token.id)) out = detachToken(out, token);
  }
  return out;
}

/** Puts two people's edits of `base` together, or nothing where both changed the same value and one would be lost. */
export function mergeEdits(base: Document, mine: Document, theirs: Document): Document | null {
  const merged = mergeDraft(base, mine, theirs);
  // Taking their value where the two meet reads the same only if they never do. Order is not an edit to lose.
  const other = mergeDraft(base, theirs, mine);
  const alike = <T extends Row>(a: T[], b: T[]) => {
    const rows = byId(b);
    return a.length === b.length && a.every((row) => same(row, rows.get(row.id)));
  };
  return alike(merged.elements, other.elements) && alike(merged.tokens, other.tokens) && alike(merged.pages, other.pages) ? merged : null;
}

function detachToken(doc: Document, token: Document["tokens"][number]): Document {
  const out = removeToken(doc, token);
  const keep = <T,>(before: T[], after: T[]) => after.map((row, i) => (same(row, before[i]) ? before[i] : row));
  return { ...out, pages: keep(doc.pages, out.pages), elements: keep(doc.elements, out.elements) };
}
