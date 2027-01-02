import * as Y from "yjs";
import { another, inOrder, NAMED, OURS, plain, spell, usable, whole, withIds, WORDS } from "./deckText.mjs";
import { growing, hunksOf } from "./documentMerge.mjs";
import { writeText } from "./textForm.mjs";

/** A list whose items each have an id is kept by item, so that one can move while somebody else writes in it. */
const LIST = `${OURS}list`;
const AT = `${OURS}at`;

const isList = value => value instanceof Y.Map && value.has(LIST);
const itemsOf = list => [...list].filter(([key, item]) => key !== LIST && item instanceof Y.Map)
  .map(([key, item]) => ({ key, item, at: Number.isFinite(item.get(AT)) ? item.get(AT) : 0 }))
  .sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : 1));

/** What each item of a list goes by. Two people can add one of the same name at once, and the second is then shown under another. */
function namesOf(root) {
  const names = new Map();
  const used = new Set();
  const named = [];
  const settle = (items, used) => {
    const seen = new Set();
    for (const { item } of items.sort((a, b) => a.key < b.key ? -1 : 1)) {
      const id = typeof item.get("id") === "string" ? item.get("id") : "slide";
      const name = seen.has(id) ? another(id, used) : id;
      seen.add(name);
      names.set(item, name);
    }
  };
  const look = (value, key) => {
    if (value instanceof Y.Array) for (const one of value) look(one, key);
    if (!(value instanceof Y.Map)) return;
    if (typeof value.get("id") === "string") used.add(value.get("id"));
    if (isList(value)) { const items = itemsOf(value); if (NAMED.has(key)) named.push(...items); else settle(items, new Set(items.map(({ item }) => item.get("id")))); }
    for (const [inner, one] of value) look(one, isList(value) ? key : inner);
  };
  look(root);
  settle(named, used);
  return names;
}

function valueOf(value, names) {
  if (value instanceof Y.Text) return value.toString();
  if (value instanceof Y.Array) return value.toArray().map(one => valueOf(one, names));
  if (isList(value)) return itemsOf(value).map(({ item }) => valueOf(item, names));
  if (value instanceof Y.Map) {
    const name = names.get(value);
    return Object.fromEntries(inOrder([...value.keys(), ...(name !== undefined && !value.has("id") ? ["id"] : [])])
      .map(key => [key, key === "id" && name !== undefined ? name : valueOf(value.get(key), names)]));
  }
  return value === undefined || (value !== null && typeof value === "object") ? null : value;
}

/** The deck out of the room's shared document. */
export function readDeck(doc) {
  const root = doc.getMap("deck");
  return spell(whole(valueOf(root, namesOf(root))));
}

/** The slide an edit was made on, from what it changed in the document. */
export function slideOf(doc, changed) {
  const list = doc.getMap("deck").get("slides");
  if (!isList(list)) return undefined;
  const on = new Set();
  for (let [part, keys] of changed) {
    if (part === list) for (const key of keys) on.add(list.get(key));
    while (part?._item && part.parent !== list) part = part.parent;
    on.add(part);
  }
  const at = itemsOf(list).findIndex(({ item }) => on.has(item));
  return at < 0 ? undefined : readDeck(doc).slides[at]?.id;
}

/** Makes the shared document say this deck, touching only what differs so what others do elsewhere stays. */
export function writeDeck(doc, deck) {
  const root = doc.getMap("deck");
  fillMap(root, spell(withIds(deck)), namesOf(root));
}

function fillMap(map, next, names) {
  for (const key of [...map.keys()]) if (usable(key) && !Object.hasOwn(next, key)) map.delete(key);
  for (const [key, value] of Object.entries(next)) fill(map.get(key), value, key, names, made => map.set(key, made));
}

/** Brings one value to what it should be, in place where it can be. `put` takes another one in its stead. */
function fill(now, next, key, names, put) {
  if (typeof next === "string" && WORDS.has(key)) return now instanceof Y.Text ? writeText(now, next) : put(new Y.Text(next));
  const fresh = (made, into) => { put(made); into(made); };
  if (Array.isArray(next)) {
    const ids = new Set(next.map(item => plain(item) ? item.id : undefined));
    const apart = next.length ? next.every(plain) && ids.size === next.length && [...ids].every(id => typeof id === "string") : NAMED.has(key) || isList(now);
    if (apart) return isList(now) ? fillList(now, next, names) : fresh(new Y.Map([[LIST, true]]), made => fillList(made, next, names));
    return now instanceof Y.Array ? fillArray(now, next, key, names) : fresh(new Y.Array(), made => fillArray(made, next, key, names));
  }
  if (plain(next)) return now instanceof Y.Map && !isList(now) ? fillMap(now, next, names) : fresh(new Y.Map(), made => fillMap(made, next, names));
  if (now !== next) put(next);
}

function fillList(list, next, names) {
  const before = itemsOf(list);
  const known = new Map(before.map((entry, index) => [names.get(entry.item), { ...entry, index }]));
  const kept = next.filter(({ id }) => known.has(id));
  const still = growing(kept.map(({ id }) => known.get(id).index));
  const stays = new Set(kept.filter((_, index) => still.has(index)).map(({ id }) => id));
  const stands = new Set(next.map(({ id }) => id));
  for (const { item, key } of before) if (!stands.has(names.get(item))) list.delete(key);
  const places = between(next.map(({ id }) => stays.has(id) ? known.get(id).at : undefined));
  next.forEach((value, index) => {
    let item = known.get(value.id)?.item;
    if (!item) list.set(crypto.randomUUID(), item = new Y.Map());
    if (item.get(AT) !== places[index]) item.set(AT, places[index]);
    fillMap(item, value, names);
  });
}

/** Places for the items that have none yet, between those around them. */
function between(places) {
  if (!places.includes(undefined)) return places;
  const all = [...places];
  for (let from = 0; from < all.length; from++) {
    if (all[from] !== undefined) continue;
    let to = from;
    while (to < all.length && places[to] === undefined) to++;
    const [low, high, count] = [all[from - 1], all[to], to - from];
    const step = low === undefined || high === undefined ? 1 : (high - low) / (count + 1);
    const start = low ?? (high === undefined ? -1 : high - count - 1);
    for (let i = 1; i <= count; i++) all[from + i - 1] = start + step * i;
    from = to;
  }
  // No room is left between two of them, as where two people put something in one place.
  return all.every((place, index) => !index || place > all[index - 1]) ? all : all.map((_, index) => index);
}

function fillArray(array, next, key, names) {
  const before = array.toArray().map(one => JSON.stringify(spell(valueOf(one, names))));
  // From the end, so that the places of the ones before stay right.
  for (const { from, to, put } of hunksOf(before, next.map(one => JSON.stringify(one))).reverse()) {
    const both = Math.min(to - from, put.length);
    if (to - from > both) array.delete(from + both, to - from - both);
    put.slice(both).forEach((index, i) => fill(undefined, next[index], key, names, made => array.insert(from + both + i, [made])));
    for (let i = 0; i < both; i++) fill(array.get(from + i), next[put[i]], key, names, made => { array.delete(from + i); array.insert(from + i, [made]); });
  }
}
