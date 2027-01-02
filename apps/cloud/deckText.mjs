import { mergeOrder, mergeTyped, pick } from "./documentMerge.mjs";
import { diff, joinLatest, same, stamp } from "./jsonPatch.mjs";

/** Slides and the blocks on them, whose ids no two of a deck may share: the editor refuses every edit of a deck where they do. */
export const NAMED = new Set(["slides", "blocks"]);
/** What people write, where two typing in one field both keep their letters. Anything else is a choice, and the last one stays. */
export const WORDS = new Set(["alt", "attribution", "beat", "bio", "body", "bullets", "caption", "code", "description", "diagram", "footnote", "heading", "items",
  "label", "name", "notes", "outcome", "point", "quote", "rows", "subtitle", "summary", "tagline", "takeaway", "text", "title", "what", "when"]);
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
/** An id like this one that nothing uses yet. */
export const another = (id, used) => {
  let number = 2;
  while (used.has(`${id}-${number}`)) number++;
  used.add(`${id}-${number}`);
  return `${id}-${number}`;
};
/** The deck with every slide and block told apart. The same deck always gets the same ids. */
export function withIds(deck) {
  const made = whole(deck);
  const used = idsIn(made.slides);
  const seen = new Set();
  const named = (item, kind) => {
    let { id } = item;
    if (typeof id !== "string") {
      let number = 1;
      while (used.has(`${kind}-${number}`)) number++;
      used.add(id = `${kind}-${number}`);
    } else if (seen.has(id)) id = another(id, used);
    seen.add(id);
    return { ...inside(item), id };
  };
  const inside = item => Object.fromEntries(Object.entries(item).map(([key, value]) => [key, walk(value, key)]));
  const walk = (value, key) => Array.isArray(value)
    ? NAMED.has(key) && value.every(plain) ? value.map(item => named(item, key.slice(0, -1))) : value.map(item => walk(item, key))
    : plain(value) ? inside(value) : value;
  return { ...made, slides: walk(made.slides, "slides") };
}

/** Every item with an id, under what tells it apart: slides and blocks by that alone, any other by the list it is in. */
function itemsIn(deck) {
  const found = new Map();
  const look = (value, key, place, holder) => {
    if (Array.isArray(value)) for (const one of value) {
      const known = plain(one) && typeof one.id === "string";
      const at = known ? NAMED.has(key) ? `${OURS}${one.id}` : `${place}/${one.id}` : place;
      if (known) found.set(at, { id: one.id, item: one, holder: NAMED.has(key) ? deck.slides : holder });
      look(one, key, at, holder);
    } else if (plain(value)) for (const [inner, one] of Object.entries(value)) look(one, inner, `${place}/${inner}`, value);
  };
  look(deck, "", "", deck);
  return found;
}
/** The deck with some of its items under other ids, and so what points at them. `names` is by what tells an item apart. */
export function renamed(deck, names) {
  if (!names.size) return deck;
  const made = structuredClone(deck);
  for (const [key, { id, holder }] of itemsIn(made)) {
    if (!names.has(key)) continue;
    const walk = (value, within) => {
      for (const [at, one] of Object.entries(value)) {
        const inner = Array.isArray(value) ? within : at;
        if (one === id && !WORDS.has(inner)) value[at] = names.get(key);
        else if (one !== null && typeof one === "object") walk(one, inner);
      }
    };
    walk(holder, "");
  }
  return made;
}
/** Two people who each add something at once get the same next id for it, so mine goes by another. */
function apart(base, mine, theirs, alike) {
  const [was, other] = [base, theirs].map(itemsIn);
  const used = idsIn([mine, theirs]);
  const names = new Map();
  for (const [key, { id, item }] of itemsIn(mine)) if (!was.has(key) && other.has(key) && !(alike && same(item, other.get(key).item))) names.set(key, another(id, used));
  return names;
}

/**
 * Two people's changes to `base` as one deck. Where both changed one thing, `times` says whose came last, and that
 * stays. Without `times` mine does, and two who wrote in one text both keep their words. `clashed` is whether
 * anything was left out.
 */
function joined(base, mine, theirs, times) {
  let clashed = false;
  const settle = (was, ours, other, last, key) => {
    if (!times && WORDS.has(key) && [was, ours, other].every(value => typeof value === "string")) return mergeTyped(was, ours, other);
    if ([was, ours, other].every(Array.isArray)) {
      if (was.length === ours.length && ours.length === other.length) {
        const inside = (a, b, c, _, path) => settle(a, b, c, last, path.at(-1) ?? key);
        return ours.map((value, index) => joinLatest(was[index], value, other[index], { mine: {}, theirs: {} }, inside).value);
      }
      const sides = { base: was, mine: ours, theirs: other };
      const [a, b, c] = [was, ours, other].map(list => list.map(one => JSON.stringify(spell(one))));
      return mergeOrder(a, b, c, () => { clashed = true; return last ? "mine" : "theirs"; }).map(({ side, at }) => sides[side][at]);
    }
    clashed = true;
    return last ? ours : other;
  };
  const [was, ours, other] = [base, mine, theirs].map(withIds);
  // Without `times` these are edits made in an open editor, which never holds the same item twice.
  const names = apart(was, ours, other, !!times);
  const { value } = joinLatest(was, renamed(ours, names), other, times ?? { mine: {}, theirs: {} },
    (was, ours, other, last, path) => settle(was, ours, other, last, path.at(-1)));
  return { deck: spell(withIds(value)), clashed, names };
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
    const ops = diff(withIds(JSON.parse(before)), withIds(JSON.parse(after)));
    if (!ops.length) return times;
    const noted = Object.entries(stamp(Object.fromEntries(times), ops, at)).sort(([, a], [, b]) => a - b);
    times.clear();
    for (const [key, time] of noted) times.set(key, time);
    return times;
  },
  keepWritten: times => times,
};
