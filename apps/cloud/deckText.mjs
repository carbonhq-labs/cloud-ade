import { hunksOf, mergeTyped, pick } from "./documentMerge.mjs";
import { diff, joinLatest, same, stamp } from "./jsonPatch.mjs";

/** Slides and what is on them, whose ids no two of a deck may share: the editor refuses every edit of a deck where they do. */
export const NAMED = new Set(["slides", "blocks", "shapes"]);
/** What names something else by its id, and the list that is in. Anything else that reads like an id is no pointer. */
export const POINTERS = { from: "", to: "", block: "", cite: "references", organizationId: "organization" };
const listOf = key => NAMED.has(key) ? "" : key;
/** What people write, where two typing in one field both keep their letters. Anything else is a choice, and the last one stays. */
export const WORDS = new Set(["alt", "attribution", "beat", "bio", "body", "bullets", "caption", "code", "description", "diagram", "footnote", "heading", "items",
  "label", "name", "notes", "outcome", "point", "quote", "rows", "subtitle", "summary", "tagline", "takeaway", "text", "title", "what", "when"]);
/** Under these a word is a choice or a reference, whatever it goes by: a colour scheme calls one of its colours `text`. */
const CHOICES = new Set(["design", "catalogs"]);
export const wordsIn = (outer, key) => CHOICES.has(outer) ? outer : key;
const keyAt = path => path.find(key => CHOICES.has(key)) ?? path.at(-1);
/** What only reads as a whole: half of a picture's background with half of a gradient's is neither. */
export const WHOLE = new Set(["background", "fill"]);
const CONTENT = ["blocks", "image", "video", "chart", "table", "code", "metric", "quote", "timeline", "diagram", "items", "shape", "path", "text", "bullets"];
/** What a block is. It holds one kind of content, so one that became something else is replaced rather than joined. */
export const kindOf = has => { const kind = CONTENT.find(has); return kind === "path" ? "shape" : kind === "bullets" ? "text" : kind; };
const kindIn = block => plain(block) ? kindOf(key => Object.hasOwn(block, key)) : undefined;
/** A key starting like this is the shared document's own, never the deck's. */
export const OURS = "\0";

export const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);
export const usable = key => !key.startsWith(OURS) && key !== "__proto__";
const ahead = ["$schema", "id", "name", "type", "title", "subtitle", "text"];
const behind = ["blocks", "notes", "catalogs", "slides"];
const rank = key => ahead.includes(key) ? ahead.indexOf(key) - ahead.length : behind.indexOf(key) + 1;
export const inOrder = keys => keys.filter(usable).sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1));
/** The same value written the same way, whatever order its parts came in. */
export const spell = value => Array.isArray(value) ? value.map(spell)
  : plain(value) ? Object.fromEntries(inOrder(Object.keys(value)).filter(key => value[key] !== undefined).map(key => [key, spell(value[key])])) : value;

const blank = () => [{ id: "slide-1", title: "Untitled slide" }];
/** A deck the editor opens. Two people can each delete the slide the other left. */
export const whole = deck => {
  const slides = Array.isArray(deck?.slides) ? deck.slides.filter(plain) : [];
  return { ...(plain(deck) ? deck : {}), slides: slides.length ? slides : blank() };
};

const idsIn = (value, found = new Set()) => {
  if (Array.isArray(value)) for (const one of value) idsIn(one, found);
  else if (plain(value)) {
    if (typeof value.id === "string") found.add(value.id);
    for (const one of Object.values(value)) idsIn(one, found);
  }
  return found;
};
/** Gives ids that nothing in `used` has, like the one asked for. */
export const namer = used => {
  const numbers = new Map();
  return (like, from = 2) => {
    let number = numbers.get(like) ?? from;
    while (used.has(`${like}-${number}`)) number++;
    numbers.set(like, number + 1);
    used.add(`${like}-${number}`);
    return `${like}-${number}`;
  };
};
/** The deck with every slide, block and shape told apart, by none of the ids in `taken`. The same deck always gets the same ids. */
export function withIds(deck, taken = []) {
  const made = whole(deck);
  const used = idsIn(made.slides);
  for (const id of taken) used.add(id);
  const another = namer(used);
  const seen = new Set();
  const named = (item, kind) => {
    let { id } = item;
    if (typeof id !== "string") id = another(kind, 1);
    else if (seen.has(id)) id = another(id);
    seen.add(id);
    return { ...inside(item), id };
  };
  const inside = item => Object.fromEntries(Object.entries(item).map(([key, value]) => [key, walk(value, key)]));
  const walk = (value, key) => Array.isArray(value)
    ? NAMED.has(key) && value.every(plain) ? value.map(item => named(item, key.slice(0, -1))) : value.map(item => walk(item, key))
    : plain(value) ? inside(value) : value;
  return { ...made, slides: walk(made.slides, "slides") };
}

/** For each item of `next`, which one of `before` it was: what stayed or only moved, and then what was rewritten where it stood. */
function matched(before, next) {
  const [old, now] = [before, next].map(list => list.map(one => JSON.stringify(spell(one))));
  const was = new Array(next.length).fill(undefined);
  const hunks = hunksOf(old, now);
  let [from, at] = [0, 0];
  const stays = to => { while (from < to) was[at++] = from++; };
  const gone = queues();
  for (const hunk of hunks) {
    stays(hunk.from);
    for (; from < hunk.to; from++) gone.put(old[from], from);
    at += hunk.put.length;
  }
  stays(old.length);
  const moved = new Set();
  for (const { put } of hunks) for (const index of put) {
    const one = gone.take(now[index]);
    if (one !== undefined) { was[index] = one; moved.add(one); }
  }
  for (const { from, to, put } of hunks) {
    let one = from;
    for (const index of put) {
      if (was[index] !== undefined) continue;
      while (moved.has(one)) one++;
      if (one < to) was[index] = one++;
    }
  }
  return was;
}
/** Values by text, each text's taken in the order they were put. */
function queues() {
  const kept = new Map();
  return {
    put(text, value) { if (!kept.has(text)) kept.set(text, { values: [], next: 0 }); kept.get(text).values.push(value); },
    take(text) { const queue = kept.get(text); return queue?.values[queue.next++]; },
  };
}

/** What was made of `base`, where a slide that came without an id goes by the one it has in `named`, which is `base` with ids. */
function withIdsOf(base, named, next) {
  const taken = idsIn(next);
  const walk = (was, known, now, key) => {
    if (plain(was) && plain(now)) return Object.fromEntries(Object.entries(now).map(([inner, value]) => [inner, Object.hasOwn(was, inner) ? walk(was[inner], known[inner], value, inner) : value]));
    if (!NAMED.has(key) || ![was, now].every(list => Array.isArray(list) && list.every(plain))) return now;
    const from = matched(was, now);
    const at = new Map(known.map(({ id }, index) => [id, index]));
    return now.map((item, index) => {
      const one = typeof item.id === "string" ? at.get(item.id) : from[index];
      if (one === undefined) return item;
      const made = walk(was[one], known[one], item);
      if (typeof item.id === "string" || taken.has(known[one].id)) return made;
      taken.add(known[one].id);
      return { ...made, id: known[one].id };
    });
  };
  return withIds(walk(base, named, whole(next)), idsIn(named));
}

/** Every item with an id, under what tells it apart: slides and what is on them by that alone, any other by the list it is in. */
function itemsIn(deck) {
  const found = new Map();
  const look = (value, key, place, within) => {
    if (Array.isArray(value)) for (const one of value) {
      const known = plain(one) && typeof one.id === "string";
      const at = known ? NAMED.has(key) ? `${OURS}${one.id}` : `${place}/${one.id}` : place;
      if (known) found.set(at, { id: one.id, item: one, list: listOf(key), within });
      look(one, key, at, known ? at : within);
    } else if (plain(value)) for (const [inner, one] of Object.entries(value)) look(one, inner, `${place}/${inner}`, within);
  };
  look(deck, "", "");
  return found;
}
/** The deck with some of its items under other ids, and so what points at them. `names` is by what tells an item apart. */
export function renamed(deck, names) {
  if (!names.size) return deck;
  const made = structuredClone(deck);
  const now = new Map();
  for (const [key, { id, item, list }] of itemsIn(made)) if (names.has(key)) {
    item.id = names.get(key);
    now.set(list, (now.get(list) ?? new Map()).set(id, item.id));
  }
  const point = (value, key) => {
    for (const [at, one] of Object.entries(value)) {
      const inner = Array.isArray(value) ? key : at;
      if (typeof one === "string") value[at] = (Object.hasOwn(POINTERS, inner) && now.get(POINTERS[inner])?.get(one)) || one;
      else if (one !== null && typeof one === "object") point(one, inner);
    }
  };
  point(made, "");
  return made;
}
/** Two people who each add something at once get the same next id for it, so mine goes by another. */
function apart(base, mine, theirs, alike) {
  const [was, other] = [base, theirs].map(itemsIn);
  const another = namer(idsIn([mine, theirs]));
  const names = new Map();
  for (const [key, { id, item, within }] of itemsIn(mine)) {
    if (was.has(key) || !other.has(key)) continue;
    // Both may have taken in the same change. What only looks alike inside two different things is still two.
    if (!alike || names.has(within) || !same(item, other.get(key).item)) names.set(key, another(id));
  }
  return names;
}

const some = list => Array.isArray(list) ? list.filter(plain) : [];
/** The slide without lines and shapes held by something no longer on it, and without groups of nothing. */
function held(slide) {
  let { blocks, shapes } = slide;
  const groups = list => list.map(one => plain(one) && Array.isArray(one.blocks) ? { ...one, blocks: groups(one.blocks) } : one)
    .filter(one => !(plain(one) && Array.isArray(one.blocks) && !one.blocks.length));
  if (some(blocks).some(one => Array.isArray(one.blocks))) blocks = groups(blocks);
  if (Array.isArray(shapes)) {
    const on = new Set();
    const look = list => { for (const one of some(list)) { on.add(one.id); look(one.blocks); } };
    look(blocks);
    const inPlace = new Set(on);
    const gone = (ends, id) => typeof id === "string" && !ends.has(id);
    shapes = shapes.filter(one => !gone(inPlace, one?.at?.block));
    for (const one of some(shapes)) if (!one.connector) on.add(one.id);
    shapes = shapes.filter(one => !gone(on, one?.connector?.from) && !gone(on, one?.connector?.to));
  }
  const made = { ...slide };
  for (const [key, list] of [["blocks", blocks], ["shapes", shapes]]) {
    if (!Array.isArray(list)) continue;
    if (!list.length && slide[key].length) delete made[key];
    else made[key] = list;
  }
  return made;
}
/**
 * The deck without what points at something gone. One person can delete a block while another draws a line to it, and the
 * editor refuses every edit of a deck with a line to nothing.
 */
export function sound(deck) {
  const ids = new Set(some(deck.references).map(({ id }) => id));
  const cited = value => {
    if (Array.isArray(value)) return value.map(cited);
    if (!plain(value)) return value;
    const made = Object.fromEntries(Object.entries(value).map(([key, one]) => [key, key === "cite" ? one : cited(one)]));
    const all = [value.cite].flat();
    if (!Object.hasOwn(value, "cite") || all.some(id => typeof id !== "string") || all.every(id => ids.has(id))) return made;
    const left = all.filter(id => ids.has(id));
    if (left.length) made.cite = left; else delete made.cite;
    return made;
  };
  const companies = new Set(some(deck.organization).map(({ id }) => id));
  const speaker = Array.isArray(deck.speaker) ? { speaker: deck.speaker.map(one => {
    if (typeof one?.organizationId !== "string" || companies.has(one.organizationId)) return one;
    const { organizationId: _, ...rest } = one;
    return rest;
  }) } : {};
  return { ...deck, ...speaker, slides: cited(deck.slides).map(held) };
}

const LISTS = ["blocks", "shapes"];
/** Lists taken off a slide whole, emptied instead: what somebody else put in one meanwhile then stays. Answers where. */
function emptied(was, decks) {
  const had = new Map(was.slides.map(one => [one.id, one]));
  const gone = new Set();
  const made = decks.map(deck => ({ ...deck, slides: deck.slides.map(one => {
    const keys = LISTS.filter(key => Array.isArray(had.get(one.id)?.[key]) && !Object.hasOwn(one, key));
    for (const key of keys) gone.add(`${one.id}\n${key}`);
    return keys.length ? { ...one, ...Object.fromEntries(keys.map(key => [key, []])) } : one;
  }) }));
  const without = deck => ({ ...deck, slides: deck.slides.map(one => Object.fromEntries(Object.entries(one)
    .filter(([key, value]) => !(gone.has(`${one.id}\n${key}`) && Array.isArray(value) && !value.length)))) });
  return [...made, without];
}

/**
 * Two people's changes to `base` as one deck. Where both changed one thing, `times` says whose came last, and that
 * stays. Without `times` mine does, and two who wrote in one text both keep their words. `clashed` is whether
 * anything was left out.
 */
function joined(base, mine, theirs, times) {
  let clashed = false;
  const both = (was, ours, other, is) => is(ours) && is(other) && (was === undefined || is(was));
  const settle = (was, ours, other, last, key, block) => {
    if (!times && WORDS.has(key) && both(was, ours, other, value => typeof value === "string")) return mergeTyped(was ?? "", ours, other);
    if (both(was, ours, other, Array.isArray)) return listed(was ?? [], ours, other, last, key);
    clashed = true;
    if (block && plain(ours) && plain(other)) {
      const [before, kind, another] = [was, ours, other].map(kindIn);
      if (kind !== another && (before === kind || before === another)) return before === kind ? other : ours;
    }
    return last ? ours : other;
  };
  // Items without ids are first told apart by what became of each, so one can move while somebody else writes in it.
  const listed = (was, ours, other, last, key) => {
    const fresh = queues();
    const told = (list, side) => matched(was, list).map((from, at) => {
      const value = list[at];
      if (from !== undefined) return { id: `${from}`, value };
      const text = JSON.stringify(spell(value));
      if (side === "theirs") fresh.put(text, `theirs ${at}`);
      return { id: side === "mine" && times && fresh.take(text) || `${side} ${at}`, value };
    });
    const theirs = told(other, "theirs");
    const inside = (a, b, c, _, path) => settle(a, b, c, last, path.length > 2 ? wordsIn(key, keyAt(path)) : key, onBlock(path));
    return joinLatest(was.map((value, at) => ({ id: `${at}`, value })), told(ours, "mine"), theirs, { mine: {}, theirs: {} }, inside, single).value.map(({ value }) => value);
  };
  const onBlock = path => path.at(-2) === "blocks";
  const single = (path, ours, other) => WHOLE.has(path.at(-1)) || (onBlock(path) && kindIn(ours) !== kindIn(other));
  const before = whole(base);
  const was = withIds(before);
  const [ours, other, without] = emptied(was, [mine, theirs].map(deck => withIdsOf(before, was, deck)));
  // Without `times` these are edits made in an open editor, which never holds the same item twice.
  const names = apart(was, ours, other, !!times);
  const { value } = joinLatest(was, renamed(ours, names), other, times ?? { mine: {}, theirs: {} },
    (was, ours, other, last, path) => settle(was, ours, other, last, keyAt(path), onBlock(path)), single);
  return { deck: spell(sound(withIds(without(value)))), clashed, names };
}

/** A change made to `from` in an editor that had not heard everything, put into the deck as it is now. `names` are the ids it got there. */
export const carry = (from, to, now) => same(from, now) ? { deck: to, names: new Map() } : joined(from, to, now);

/** The same for decks as JSON. Where only one side changed anything, its own text. */
function texts(base, mine, theirs, times) {
  const whole = pick(base, mine, theirs);
  if (whole) return { text: whole.value, clashed: false };
  const { deck, clashed } = joined(JSON.parse(base), JSON.parse(mine), JSON.parse(theirs), times);
  return { text: JSON.stringify(deck), clashed };
}
/** How decks are joined, told from text like a page's. The times are by place in the deck rather than by paragraph. */
export const deckText = {
  formOf: () => "deck",
  merge(base, mine, theirs) {
    const { text, clashed } = texts(base, mine, theirs, { mine: {}, theirs: {} });
    return clashed ? null : text;
  },
  mergeLatest: (base, mine, theirs, { mine: ours, theirs: other }) => texts(base, mine, theirs, { mine: Object.fromEntries(ours), theirs: Object.fromEntries(other) }).text,
  mergeTyped: (base, mine, theirs) => texts(base, mine, theirs).text,
  noteWritten(times, before, after, at) {
    if (before === after) return times;
    const was = whole(JSON.parse(before));
    const ops = diff(withIds(was), withIdsOf(was, withIds(was), JSON.parse(after)));
    if (!ops.length) return times;
    const noted = Object.entries(stamp(Object.fromEntries(times), ops, at)).sort(([, a], [, b]) => a - b);
    times.clear();
    for (const [key, time] of noted) times.set(key, time);
    return times;
  },
  keepWritten: times => times,
};
