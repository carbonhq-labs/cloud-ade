import * as Y from "yjs";
import { inOrder, kindOf, NAMED, namer, OURS, plain, POINTERS, sound, spell, usable, WHOLE, whole, withIds, WORDS, wordsIn } from "./deckText.mjs";
import { growing, hunksOf } from "./documentMerge.mjs";
import { same } from "./jsonPatch.mjs";
import { writeText } from "./textForm.mjs";

/** A list whose items each have an id is kept by item, so that one can move while somebody else writes in it. */
const LIST = `${OURS}list`;
const AT = `${OURS}at`;

const isList = value => value instanceof Y.Map && value.has(LIST);
const itemsOf = list => [...list].filter(([key, item]) => key !== LIST && item instanceof Y.Map)
  .map(([key, item]) => ({ key, item, at: Number.isFinite(item.get(AT)) ? item.get(AT) : 0 }))
  .sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : 1));

/**
 * What two people may each be the first to put on a slide. A slide has these from the start, out of sight while they
 * are empty, since of two parts put in one place at once only one stays.
 */
const PARTS = { title: "", subtitle: "", notes: "", blocks: [], shapes: [] };
const IN = `${OURS}in `;
/** Stands in a slide for what its part of that name holds. */
const THERE = `${OURS}there`;
const empty = part => part instanceof Y.Text ? part.length === 0 : part.size < 2;
/** What a map shows, by key. */
function partsOf(map) {
  const parts = [...map].filter(([key, value]) => usable(key) && value !== THERE);
  if (!map.has(`${IN}title`)) return parts;
  const own = new Set(parts.map(([key]) => key));
  for (const key of Object.keys(PARTS)) {
    const part = map.get(IN + key);
    if (!own.has(key) && part && (map.get(key) === THERE || !empty(part))) parts.push([key, part]);
  }
  return parts;
}

/** What each item of a list goes by. Two people can add one of the same name at once, and the second is then shown under another. */
function namesOf(root) {
  const names = new Map();
  const used = new Set();
  const named = [];
  // By list and id, where more than one goes by that: who added each, so that a pointer finds its own.
  const doubles = new Map();
  const settle = (items, used, list) => {
    const another = namer(used);
    const first = new Map();
    for (const { item } of items.sort((a, b) => a.key < b.key ? -1 : 1)) {
      const id = typeof item.get("id") === "string" ? item.get("id") : "slide";
      const name = first.has(id) ? another(id) : id;
      names.set(item, name);
      if (!first.has(id)) { first.set(id, item); continue; }
      const key = `${list}\n${id}`;
      if (!doubles.has(key)) doubles.set(key, new Map([[first.get(id)._item.id.client, id]]));
      const by = doubles.get(key);
      if (!by.has(item._item.id.client)) by.set(item._item.id.client, name);
    }
  };
  const look = (value, key) => {
    if (value instanceof Y.Array) for (const one of value) look(one, key);
    if (!(value instanceof Y.Map)) return;
    if (typeof value.get("id") === "string") used.add(value.get("id"));
    if (isList(value)) {
      const items = itemsOf(value);
      if (NAMED.has(key)) for (const item of items) named.push(item);
      else settle(items, new Set(items.map(({ item }) => item.get("id"))), key);
    }
    for (const [inner, one] of value) look(one, isList(value) ? key : inner.startsWith(IN) ? inner.slice(IN.length) : inner);
  };
  look(root);
  settle(named, used, "");
  return { of: item => names.get(item), pointed: (list, id, client) => doubles.get(`${list}\n${id}`)?.get(client) ?? id };
}

function valueOf(value, names) {
  if (value instanceof Y.Text) return value.toString();
  if (value instanceof Y.Array) return value.toArray().map(one => valueOf(one, names));
  if (isList(value)) return itemsOf(value).map(({ item }) => valueOf(item, names));
  if (value instanceof Y.Map) {
    const shown = new Map(partsOf(value));
    const name = names.of(value);
    if (name !== undefined) shown.set("id", name);
    return Object.fromEntries(inOrder([...shown.keys()]).map(key => {
      const part = shown.get(key);
      return [key, typeof part === "string" && Object.hasOwn(POINTERS, key) ? names.pointed(POINTERS[key], part, value._map.get(key).id.client) : valueOf(part, names)];
    }));
  }
  return value === undefined || (value !== null && typeof value === "object") ? null : value;
}

/** The deck out of the room's shared document. */
export function readDeck(doc) {
  const root = doc.getMap("deck");
  return spell(sound(whole(valueOf(root, namesOf(root)))));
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
  fillMap(root, spell(withIds(deck)), "", namesOf(root));
}

/** Whether a list is kept by item. */
function byItem(next, key, now) {
  if (!next.length) return NAMED.has(key) || isList(now);
  const ids = new Set(next.map(item => plain(item) ? item.id : undefined));
  return next.every(plain) && ids.size === next.length && [...ids].every(id => typeof id === "string");
}

/** A value as the document holds it, made in one piece: put in bit by bit, a long list would take for ever. */
function made(value, key) {
  if (typeof value === "string") return WORDS.has(key) ? new Y.Text(value) : value;
  if (Array.isArray(value)) return byItem(value, key) ? new Y.Map([[LIST, true], ...value.map((item, at) => [crypto.randomUUID(), madeItem(item, key, at)])])
    : Y.Array.from(value.map(one => made(one, key)));
  return plain(value) ? new Y.Map(entries(value, key)) : value;
}
const entries = (value, key) => Object.entries(value).map(([inner, one]) => [inner, made(one, wordsIn(key, inner))]);
const fitting = (value, key) => Array.isArray(PARTS[key]) ? Array.isArray(value) && byItem(value, key) : typeof value === "string";
function madeItem(item, key, at) {
  if (key !== "slides") return new Y.Map([[AT, at], ...entries(item, key)]);
  const held = Object.keys(PARTS).filter(part => fitting(item[part], part));
  return new Y.Map([[AT, at], ...Object.entries(PARTS).map(([part, none]) => [IN + part, made(held.includes(part) ? item[part] : none, part)]),
    ...entries(item, key).map(([part, value]) => [part, held.includes(part) ? THERE : value])]);
}

function fillMap(map, next, key, names) {
  for (const inner of [...map.keys()]) {
    if (usable(inner) && !Object.hasOwn(next, inner)) map.delete(inner);
    const part = inner.startsWith(IN) ? inner.slice(IN.length) : undefined;
    if (part && !fitting(next[part], part) && !empty(map.get(inner))) fill(map.get(inner), PARTS[part], part, names);
  }
  for (const [inner, value] of Object.entries(next)) {
    const part = map.get(IN + inner);
    if (part && fitting(value, inner)) {
      if (map.get(inner) !== THERE) map.set(inner, THERE);
      fill(part, value, inner, names);
    } else if (!fill(map.get(inner), value, wordsIn(key, inner), names)) map.set(inner, made(value, wordsIn(key, inner)));
  }
}

/** Brings one value to what it should be, and answers whether it could: it may have to be another one in its stead. */
function fill(now, next, key, names) {
  if (now instanceof Y.Text) {
    if (typeof next !== "string" || !WORDS.has(key)) return false;
    writeText(now, next);
  } else if (isList(now)) {
    if (!Array.isArray(next) || !byItem(next, key, now)) return false;
    fillList(now, next, key, names);
  } else if (now instanceof Y.Array) {
    if (!Array.isArray(next) || byItem(next, key)) return false;
    fillArray(now, next, key, names);
  } else if (now instanceof Y.Map) {
    if (!plain(next)) return false;
    if (WHOLE.has(key)) return same(spell(valueOf(now, names)), next);
    fillMap(now, next, key, names);
  } else return now === next && !(typeof next === "string" && WORDS.has(key));
  return true;
}

function fillList(list, next, key, names) {
  const before = itemsOf(list);
  const known = new Map(before.map((entry, index) => [names.of(entry.item), { ...entry, index }]));
  const kept = next.filter(({ id }) => known.has(id));
  const still = growing(kept.map(({ id }) => known.get(id).index));
  const stays = new Set(kept.filter((_, index) => still.has(index)).map(({ id }) => id));
  const stands = new Set(next.map(({ id }) => id));
  for (const { item, key } of before) if (!stands.has(names.of(item))) list.delete(key);
  const places = between(next.map(({ id }) => stays.has(id) ? known.get(id).at : undefined));
  next.forEach((value, index) => {
    const now = known.get(value.id);
    // A block that became something else is another one in its place, or two people's would be half of each.
    const other = now && key === "blocks" && kindOf(part => now.item.has(part)) !== kindOf(part => Object.hasOwn(value, part));
    if (!now || other) return void list.set(now?.key ?? crypto.randomUUID(), madeItem(value, key, places[index]));
    if (now.item.get(AT) !== places[index]) now.item.set(AT, places[index]);
    fillMap(now.item, value, key, names);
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
  const now = array.toArray();
  const before = now.map(one => JSON.stringify(spell(valueOf(one, names))));
  const replace = (at, count, values) => {
    if (count) array.delete(at, count);
    if (values.length) array.insert(at, values.map(value => made(value, key)));
  };
  // From the end, so that the places of the ones before stay right.
  for (const { from, to, put } of hunksOf(before, next.map(one => JSON.stringify(one))).reverse()) {
    const both = Math.min(to - from, put.length);
    let [end, last] = [to, put.length];
    for (let i = both - 1; i >= 0; i--) {
      if (!fill(now[from + i], next[put[i]], key, names)) continue;
      replace(from + i + 1, end - from - i - 1, put.slice(i + 1, last).map(index => next[index]));
      [end, last] = [from + i, i];
    }
    replace(from, end - from, put.slice(0, last).map(index => next[index]));
  }
}
