import * as Y from "yjs";
import { inOrder, kindOf, NAMED, namer, OURS, plain, sound, spell, usable, WHOLE, whole, withIds, WORDS, wordsIn } from "./deckText.mjs";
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
 * What two people may each be the first to put in a deck or on a slide. It has these from the start, out of sight while
 * they are empty, since of two parts put in one place at once only one stays.
 */
const PARTS = {
  "": { references: [], speaker: [], organization: [], design: {} },
  slides: { title: "", subtitle: "", notes: "", blocks: [], shapes: [], design: {} },
};
const lists = new Set(Object.values(PARTS).flatMap(parts => Object.keys(parts).filter(key => Array.isArray(parts[key]))));
const IN = `${OURS}in `;
/** Stands in a slide for what its part of that name holds. */
const THERE = `${OURS}there`;
const nothing = part => part instanceof Y.Text ? "" : isList(part) ? [] : {};
const empty = part => part instanceof Y.Text ? part.length === 0 : part.size < (isList(part) ? 2 : 1);
const fitting = (none, value, key) => typeof none === "string" ? typeof value === "string" : Array.isArray(none) ? Array.isArray(value) && byItem(value, key) : plain(value);
/** What a map shows, by key. */
function partsOf(map) {
  const parts = [...map].filter(([key, value]) => usable(key) && value !== THERE);
  const own = new Set(parts.map(([key]) => key));
  for (const [inner, part] of map) if (inner.startsWith(IN)) {
    const key = inner.slice(IN.length);
    if (!own.has(key) && (map.get(key) === THERE || !empty(part))) parts.push([key, part]);
  }
  return parts;
}

/**
 * The items of a list and what each goes by. Slides and what is on them are given ids nobody else gives, so of two that
 * go by one the second is the same thing put there twice. Others can be two things, and the second is shown under another.
 */
function shownIn(list, key) {
  const items = itemsOf(list).map(entry => ({ ...entry, id: typeof entry.item.get("id") === "string" ? entry.item.get("id") : entry.key }));
  const seen = new Set();
  if (NAMED.has(key)) return items.filter(({ id }) => !seen.has(id) && seen.add(id));
  const another = namer(new Set(items.map(({ id }) => id)));
  for (const one of [...items].sort((a, b) => a.key < b.key ? -1 : 1)) {
    if (seen.has(one.id)) one.id = another(one.id);
    seen.add(one.id);
  }
  return items;
}

function valueOf(value, key) {
  if (value instanceof Y.Text) return value.toString();
  if (value instanceof Y.Array) return value.toArray().map(one => valueOf(one, key));
  if (isList(value)) return shownIn(value, key).map(({ item, id }) => ({ ...valueOf(item, key), id }));
  if (value instanceof Y.Map) {
    const shown = new Map(partsOf(value));
    return Object.fromEntries(inOrder([...shown.keys()]).map(inner => [inner, valueOf(shown.get(inner), wordsIn(key, inner))]));
  }
  return value === undefined || (value !== null && typeof value === "object") ? null : value;
}

/** The deck out of the room's shared document. */
export function readDeck(doc) {
  return spell(sound(whole(valueOf(doc.getMap("deck"), ""))));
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
  return shownIn(list, "slides").find(({ item }) => on.has(item))?.id;
}

/** Makes the shared document say this deck, touching only what differs so what others do elsewhere stays. */
export function writeDeck(doc, deck) {
  const root = doc.getMap("deck");
  if (!root.size) for (const [part, none] of Object.entries(PARTS[""])) root.set(IN + part, made(none, part));
  fillMap(root, spell(withIds(deck)), "");
}

/** Whether a list is kept by item. */
function byItem(next, key, now) {
  if (!next.length) return NAMED.has(key) || lists.has(key) || isList(now);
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
function madeItem(item, key, at) {
  const parts = PARTS[key] ?? {};
  const held = Object.keys(parts).filter(part => Object.hasOwn(item, part) && fitting(parts[part], item[part], part));
  return new Y.Map([[AT, at], ...Object.entries(parts).map(([part, none]) => [IN + part, made(held.includes(part) ? item[part] : none, part)]),
    ...Object.entries(item).map(([part, value]) => [part, held.includes(part) ? THERE : made(value, wordsIn(key, part))])]);
}

function fillMap(map, next, key) {
  for (const inner of [...map.keys()]) {
    if (usable(inner) && !Object.hasOwn(next, inner)) map.delete(inner);
    if (!inner.startsWith(IN)) continue;
    const [part, now] = [inner.slice(IN.length), map.get(inner)];
    if (!fitting(nothing(now), Object.hasOwn(next, part) ? next[part] : undefined, part) && !empty(now)) fill(now, nothing(now), part);
  }
  for (const [inner, value] of Object.entries(next)) {
    const part = map.get(IN + inner);
    if (part && fitting(nothing(part), value, inner)) {
      if (map.get(inner) !== THERE) map.set(inner, THERE);
      fill(part, value, inner);
    } else if (!fill(map.get(inner), value, wordsIn(key, inner))) map.set(inner, made(value, wordsIn(key, inner)));
  }
}

const sameKind = (now, next) => kindOf(part => now.has(part)) === kindOf(part => Object.hasOwn(next, part));
/** Brings one value to what it should be, and answers whether it could: it may have to be another one in its stead. */
function fill(now, next, key) {
  if (now instanceof Y.Text) {
    if (typeof next !== "string" || !WORDS.has(key)) return false;
    writeText(now, next);
  } else if (isList(now)) {
    if (!Array.isArray(next) || !byItem(next, key, now)) return false;
    fillList(now, next, key);
  } else if (now instanceof Y.Array) {
    if (!Array.isArray(next) || byItem(next, key)) return false;
    fillArray(now, next, key);
  } else if (now instanceof Y.Map) {
    if (!plain(next)) return false;
    if (WHOLE.has(key)) return same(spell(valueOf(now, key)), next);
    // A block that became something else is another one in its place, or two people's would be half of each.
    if (key === "blocks" && !sameKind(now, next)) return false;
    fillMap(now, next, key);
  } else return now === next && !(typeof next === "string" && WORDS.has(key));
  return true;
}

function fillList(list, next, key) {
  const before = shownIn(list, key);
  const known = new Map(before.map((entry, index) => [entry.id, { ...entry, index }]));
  const kept = next.filter(({ id }) => known.has(id));
  const still = growing(kept.map(({ id }) => known.get(id).index));
  const stays = new Set(kept.filter((_, index) => still.has(index)).map(({ id }) => id));
  const stands = new Set(kept.map(({ id }) => known.get(id).key));
  for (const { key } of itemsOf(list)) if (!stands.has(key)) list.delete(key);
  const places = between(next.map(({ id }) => stays.has(id) ? known.get(id).at : undefined));
  next.forEach((value, index) => {
    const now = known.get(value.id);
    if (!now || (key === "blocks" && !sameKind(now.item, value))) return void list.set(now?.key ?? crypto.randomUUID(), madeItem(value, key, places[index]));
    if (now.item.get(AT) !== places[index]) now.item.set(AT, places[index]);
    fillMap(now.item, value, key);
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

function fillArray(array, next, key) {
  const now = array.toArray();
  const before = now.map(one => JSON.stringify(spell(valueOf(one, key))));
  const replace = (at, count, values) => {
    if (count) array.delete(at, count);
    if (values.length) array.insert(at, values.map(value => made(value, key)));
  };
  // From the end, so that the places of the ones before stay right.
  for (const { from, to, put } of hunksOf(before, next.map(one => JSON.stringify(one))).reverse()) {
    const both = Math.min(to - from, put.length);
    let [end, last] = [to, put.length];
    for (let i = both - 1; i >= 0; i--) {
      if (!fill(now[from + i], next[put[i]], key)) continue;
      replace(from + i + 1, end - from - i - 1, put.slice(i + 1, last).map(index => next[index]));
      [end, last] = [from + i, i];
    }
    replace(from, end - from, put.slice(0, last).map(index => next[index]));
  }
}
