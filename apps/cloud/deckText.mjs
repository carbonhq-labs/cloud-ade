import { hunksOf, mergeTyped, pick } from "./documentMerge.mjs";
import { diff, joinLatest, same, stamp, timesIn } from "./jsonPatch.mjs";

/** Slides and what is on them, whose ids no two of a deck may share: the editor refuses every edit of a deck where they do. */
export const NAMED = new Set(["slides", "blocks", "shapes"]);
const LISTS = ["blocks", "shapes"];
const COLUMNS = "start\\+center\\+end|start\\+center|center\\+end|start|center|end";
const ROWS = "top\\+middle\\+bottom|top\\+middle|middle\\+bottom|top|middle|bottom";
const REGION = new RegExp(`^(?:(${ROWS})(?::(${COLUMNS}))?|(${COLUMNS}))$`);
/** A slide can hold a block by where it stands, in place of a list of them. */
export const isRegion = (outer, key) => outer === "slides" && REGION.test(key);
/** What names something else by its id, and the list that is in. Anything else that reads like an id is no pointer. */
export const POINTERS = { from: "", to: "", block: "", cite: "references", organizationId: "organization" };
const listOf = key => NAMED.has(key) ? "" : key;
/** What people write, where two typing in one field both keep their letters. Anything else is a choice, and the last one stays. */
export const WORDS = new Set(["alt", "attribution", "beat", "bio", "body", "bullets", "caption", "code", "description", "diagram", "footnote", "heading", "items",
  "label", "name", "notes", "outcome", "point", "quote", "rows", "subtitle", "summary", "tagline", "takeaway", "text", "title", "what", "when"]);
/** Under these a word is a choice or a reference, whatever it goes by: a colour scheme calls one of its colours `text`. */
const CHOICES = new Set(["design", "catalogs"]);
export const wordsIn = (outer, key) => CHOICES.has(outer) ? outer : isRegion(outer, key) ? "blocks" : key;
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
/** Whether every slide, block and shape of a deck has an id of its own. */
function named(deck) {
  const seen = new Set();
  const own = item => typeof item.id === "string" && !seen.has(item.id) && !!seen.add(item.id);
  const walk = (value, key) => Array.isArray(value) ? value.every(one => (!NAMED.has(key) || (plain(one) && own(one))) && walk(one, key))
    : !plain(value) || Object.entries(value).every(([inner, one]) => (!(isRegion(key, inner) && plain(one)) || own(one)) && walk(one, wordsIn(key, inner)));
  return walk(deck?.slides, "slides");
}
/** The deck with every slide, block and shape told apart, by none of the ids in `taken`. The same deck always gets the same ids. */
export function withIds(deck, taken = new Set()) {
  const made = whole(deck);
  if (!taken.size && named(made)) return made;
  const used = idsIn(made.slides);
  for (const id of taken) used.add(id);
  const another = namer(used);
  const seen = new Set();
  const give = (item, kind) => {
    let { id } = item;
    if (typeof id !== "string") id = another(kind, 1);
    else if (seen.has(id)) id = another(id);
    seen.add(id);
    return { ...inside(item, kind), id };
  };
  const inside = (item, kind) => Object.fromEntries(Object.entries(item).map(([key, value]) =>
    [key, kind === "slide" && isRegion("slides", key) && plain(value) ? give(value, "block") : walk(value, key)]));
  const walk = (value, key) => Array.isArray(value)
    ? NAMED.has(key) && value.every(plain) ? value.map(item => give(item, key.slice(0, -1))) : value.map(item => walk(item, key))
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

/** What was made of `base`, where a slide that came without an id goes by the one it has in `known`, which is `base` with ids. */
function withIdsOf(base, known, next) {
  if (named(next)) return whole(next);
  const taken = idsIn(next);
  const same = (known, now, made) => {
    if (typeof now.id === "string" || taken.has(known.id)) return made;
    taken.add(known.id);
    return { ...made, id: known.id };
  };
  const walk = (was, known, now, key) => {
    if (plain(was) && plain(now)) return Object.fromEntries(Object.entries(now).map(([inner, value]) => {
      if (!Object.hasOwn(was, inner)) return [inner, value];
      const made = walk(was[inner], known[inner], value, inner);
      return [inner, isRegion(key, inner) && plain(was[inner]) && plain(value) ? same(known[inner], value, made) : made];
    }));
    if (!NAMED.has(key) || ![was, now].every(list => Array.isArray(list) && list.every(plain))) return now;
    const from = matched(was, now);
    const at = new Map(known.map(({ id }, index) => [id, index]));
    return now.map((item, index) => {
      const one = typeof item.id === "string" ? at.get(item.id) : from[index];
      return one === undefined ? item : same(known[one], item, walk(was[one], known[one], item, key));
    });
  };
  return withIds(walk(base, known, whole(next)), idsIn(known));
}

/** Every item with an id, under what tells it apart: slides and what is on them by that alone, any other by the list it is in. */
function itemsIn(deck) {
  const found = new Map();
  const look = (value, key, place, within) => {
    if (Array.isArray(value)) for (const one of value) {
      // No real place is this long, and every item in one has a copy of it.
      const known = plain(one) && typeof one.id === "string" && (NAMED.has(key) || place.length + one.id.length < 1000);
      const at = known ? NAMED.has(key) ? `${OURS}${one.id}` : `${place}/${one.id}` : place;
      if (known) found.set(at, { id: one.id, item: one, list: listOf(key), within });
      look(one, key, known && NAMED.has(key) ? at + OURS : at, known ? at : within);
    } else if (plain(value)) for (const [inner, one] of Object.entries(value)) {
      const known = isRegion(key, inner) && plain(one) && typeof one.id === "string";
      const at = known ? `${OURS}${one.id}` : `${place}/${inner}`;
      if (known) found.set(at, { id: one.id, item: one, list: "", within });
      look(one, known ? "blocks" : inner, known ? at + OURS : at, known ? at : within);
    }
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
/** The id in what tells an item apart, where that is all there is to it or it stands in a list of the deck itself. */
const idIn = key => key.startsWith(OURS) ? key.includes(OURS, 1) ? null : key.slice(1) : /^\/[^/]*\//.test(key) ? key.slice(key.indexOf("/", 1) + 1) : null;
/**
 * What an open editor calls things, beside what the deck does. It numbers what it adds and goes by that from then on,
 * so it keeps its own ids as long as it is open.
 */
export function aliases() {
  const [inEditor, inDeck] = [new Map(), new Map()];
  const pair = (key, id, shown) => {
    const place = key.slice(0, key.length - idIn(key).length);
    inEditor.set(place + id, shown);
    inDeck.set(place + shown, id);
  };
  return {
    /** Takes in `names` from `carry`: what was new in the editor, and its id in the deck. */
    add(names) {
      for (const [key, id] of names) {
        if (idIn(key) === null) continue;
        const shown = inEditor.get(key) ?? idIn(key);
        inEditor.delete(key);
        pair(key, id, shown);
      }
    },
    toDeck: deck => renamed(deck, inDeck),
    toEditor(deck) {
      if (!inDeck.size) return deck;
      let another;
      for (const [key, { id }] of itemsIn(deck)) if (!inEditor.has(key) && inDeck.has(key) && idIn(key) !== null) {
        another ??= namer(idsIn([deck, [...inEditor.values()].map(id => ({ id }))]));
        pair(key, id, another(id));
      }
      return renamed(deck, inEditor);
    },
  };
}
/**
 * An id nobody else can be giving something at this moment. An editor numbers what it adds, so two people who add
 * something at once would both call theirs the same.
 */
const coined = id => `${id.replace(/(?:-x[0-9a-f]{8}(?:-\d+)?)+$/, "").slice(0, 60)}-x${crypto.randomUUID().slice(0, 8)}`;
/** What the things I added go by from now on. With `alike`, those that both added are one thing. */
function apart(base, mine, theirs, alike) {
  const [was, other] = [base, theirs].map(itemsIn);
  const another = namer(idsIn([mine, theirs]));
  const names = new Map();
  for (const [key, { id, item, list, within }] of itemsIn(mine)) {
    if (was.has(key)) continue;
    const theirs = other.get(key);
    if (!alike && !list) names.set(key, coined(id));
    // What only looks alike in two different places is still two.
    else if (theirs && (!alike || names.has(within) || within !== theirs.within || !same(item, theirs.item))) names.set(key, another(id));
  }
  return names;
}

const some = list => Array.isArray(list) ? list.filter(plain) : [];
/** The slides with each thing on them once: two people can move one to different places. `seen` is every id there is. */
function once(slides) {
  const seen = new Set();
  const first = item => !plain(item) || typeof item.id !== "string" || (!seen.has(item.id) && !!seen.add(item.id));
  const inside = (item, slide) => {
    if (!plain(item)) return item;
    const made = { ...item };
    for (const key of LISTS) if (Array.isArray(item[key])) {
      made[key] = item[key].filter(first).map(one => inside(one));
      if (slide && !made[key].length && item[key].length) delete made[key];
    }
    if (slide) for (const key of Object.keys(item)) if (REGION.test(key)) {
      if (first(item[key])) made[key] = inside(item[key]); else delete made[key];
    }
    return made;
  };
  return { slides: slides.filter(first).map(one => inside(one, true)), seen };
}
/** What goes with each kind of content. */
const IMAGE = ["fit", "focus", "aspectRatio", "adjust", "stroke", "opacity", "recolor", "overlay", "placement", "portrait"];
const SHAPE = ["fill", "style", "rotate", "flip", "anchor", "padding", "textDirection", "alt", "decorative", "link"];
const PARTS = { shape: ["shape", "path", "text", ...SHAPE, "aspectRatio", "adjust", "stroke", "opacity"], text: ["text", "bullets"], list: ["items", "numbering"], image: ["image", "shape", ...IMAGE],
  ...Object.fromEntries(["video", "chart", "table", "code", "metric", "quote", "timeline", "diagram"].map(kind => [kind, [kind]])) };
const CAPTIONED = new Set(["image", "chart", "table", "video", "diagram"]);
/** The kinds of content a slide holds by itself. */
function kindsOn(slide) {
  const has = key => Object.hasOwn(slide, key);
  const shape = !has("image") && (has("shape") || has("path"));
  return Object.keys(PARTS).filter(kind => kind === "shape" ? shape : kind === "text" ? has("bullets") || (has("text") && !shape) : has(PARTS[kind][0]));
}
const covers = key => {
  const [, rows = ROWS, columns = "", alone = ""] = REGION.exec(key);
  const spans = (alone ? "top+middle+bottom" : rows).split("+");
  return spans.flatMap(row => (columns || alone || "start+center+end").split("+").map(column => `${row} ${column}`));
};
/** A slide holds content by itself, or by region, or as a list of blocks. Of two people each can pick another: then all of it is in the list. */
function arranged(slide, seen) {
  const regions = Object.keys(slide).filter(key => REGION.test(key) && plain(slide[key]));
  const kinds = kindsOn(slide);
  const listed = Array.isArray(slide.blocks);
  const taken = regions.flatMap(covers);
  const captioned = !Object.hasOwn(slide, "caption") || !kinds.length || (kinds.length === 1 && CAPTIONED.has(kinds[0]));
  let made = { ...slide };
  const drop = keys => { for (const key of keys) delete made[key]; };
  const ways = (kinds.length ? 1 : 0) + (regions.length ? 1 : 0) + (listed && slide.blocks.length ? 1 : 0);
  if (ways > 1 || new Set(taken).size < taken.length || !captioned) {
    const left = { ...slide };
    const block = (kind, keys) => {
      let id = `${slide.id}-${kind}`;
      while (seen.has(id)) id += "-2";
      seen.add(id);
      const own = { id };
      for (const key of keys) if (Object.hasOwn(left, key)) { own[key] = left[key]; delete left[key]; }
      return own;
    };
    const own = kinds.map(kind => block(kind, CAPTIONED.has(kind) ? [...PARTS[kind], "caption"] : PARTS[kind]));
    if (kinds.length && Object.hasOwn(left, "caption")) own.push({ ...block("caption", []), text: left.caption });
    made.blocks = [...own, ...regions.map(key => slide[key]), ...(listed ? slide.blocks : [])];
    drop([...regions, ...kinds.flatMap(kind => PARTS[kind]), ...(kinds.length ? ["caption"] : []), "type"]);
    made = held(made);
  } else if (listed && ways && !slide.blocks.length) drop(["blocks"]);
  const now = kindsOn(made);
  // A diagram can stand beside something else, and that is then what the slide says it is.
  const said = now.length > 1 ? now.filter(kind => kind !== "diagram") : now;
  if (typeof made.type === "string" && made.type !== (Array.isArray(made.blocks) ? "group" : said.length === 1 ? said[0] : "")) drop(["type"]);
  if (now.length === 1) drop([...IMAGE, ...SHAPE].filter(key => !PARTS[now[0]].includes(key)));
  return made;
}
/** The slide without lines and shapes held by something no longer on it, and without groups of nothing. */
function held(slide) {
  const made = { ...slide };
  const edges = new Set();
  const placed = (block, top) => {
    const edge = plain(block) && block.placement?.edge;
    if (!edge || (top && !edges.has(edge) && edges.add(edge))) return block;
    const { placement: _, ...rest } = block;
    return rest;
  };
  const empty = one => plain(one) && Array.isArray(one.blocks) && !one.blocks.length;
  const group = one => plain(one) && Array.isArray(one.blocks) ? { ...one, blocks: groups(one.blocks) } : one;
  const groups = (list, top) => list.map(one => group(placed(one, top))).filter(one => !empty(one));
  const keep = (key, list) => { if (list.length || !slide[key].length) made[key] = list; else delete made[key]; };
  const on = new Set();
  const look = one => { if (plain(one)) { on.add(one.id); some(one.blocks).forEach(look); } };
  if (Array.isArray(slide.blocks)) keep("blocks", groups(slide.blocks, true));
  for (const key of Object.keys(slide)) if (REGION.test(key) && plain(slide[key])) {
    made[key] = group(placed(slide[key]));
    if (empty(made[key])) delete made[key]; else look(made[key]);
  }
  some(made.blocks).forEach(look);
  if (!Array.isArray(slide.shapes)) return made;
  const gone = (ends, id) => typeof id === "string" && !ends.has(id);
  const stands = slide.shapes.filter(one => !gone(on, one?.at?.block));
  const ends = new Set([...on, ...some(stands).filter(one => !one.connector).map(({ id }) => id)]);
  keep("shapes", stands.filter(one => !gone(ends, one?.connector?.from) && !gone(ends, one?.connector?.to)));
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
  const { slides, seen } = once(deck.slides);
  return { ...deck, ...speaker, slides: cited(slides).map(slide => arranged(held(slide), seen)) };
}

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

/** Where each slide, block and shape is held, by id. */
function homes(deck) {
  const found = new Map();
  const add = (item, path, holder, key, outer) => {
    if (!plain(item) || typeof item.id !== "string") return;
    const list = Array.isArray(holder[key]) && holder[key];
    const one = { item, path, outer, gone: false, holder: holder.id, key,
      put(next) { if (list) list[list.indexOf(one.item)] = next; else holder[key] = next; one.item = next; },
      drop() { if (list) list.splice(list.indexOf(one.item), 1); else delete holder[key]; one.gone = true; } };
    found.set(item.id, one);
    for (const inner of LISTS) if (Array.isArray(item[inner])) for (const part of item[inner]) add(part, [...path, inner, part?.id], item, inner, one);
    if (!outer) for (const inner of Object.keys(item)) if (REGION.test(inner)) add(item[inner], [...path, inner], item, inner, one);
  };
  for (const slide of deck.slides) add(slide, ["slides", slide.id], deck, "slides");
  return found;
}
const left = (was, now) => was.key !== now.key || was.holder !== now.holder;
/** Whether anything in both decks is held somewhere else in the second. */
export function rehouses(from, to) {
  const now = homes(to);
  return [...homes(from)].some(([id, one]) => now.has(id) && left(one, now.get(id)));
}
/** Three decks where what one person moved to another list, and another wrote in, is joined at its new place alone. */
function rehomed(decks, [mineAt, theirsAt], join) {
  const moved = ([was, ours, other]) => [...was].filter(([id, one]) => ours.has(id) && other.has(id) && (left(one, ours.get(id)) || left(one, other.get(id))));
  if (!moved(decks.map(homes)).length) return decks;
  const made = decks.map(deck => structuredClone(deck));
  const all = made.map(homes);
  const moves = moved(all).map(([id, was]) => {
    const [ours, other] = [all[1].get(id), all[2].get(id)];
    const mine = left(was, ours) && (!left(was, other) || mineAt(ours.path) >= theirsAt(other.path));
    return { was, ours, other, to: mine ? ours : other };
  });
  const stands = one => { for (let at = one; at; at = at.outer) if (at.gone) return false; return true; };
  // What is inside goes first, whichever deck has it there: what holds it may be moving too.
  const moving = new Map(moves.map(move => [move.was.item.id, move]));
  const inside = new Map();
  for (const move of moves) for (const one of [move.was, move.ours, move.other]) {
    for (let up = one.outer; up; up = up.outer) if (moving.has(up.item.id)) inside.set(up.item.id, (inside.get(up.item.id) ?? new Set()).add(move));
  }
  const ordered = new Set();
  const asked = new Set();
  const order = move => {
    if (asked.has(move)) return;
    asked.add(move);
    inside.get(move.was.item.id)?.forEach(order);
    ordered.add(move);
  };
  moves.sort((a, b) => b.to.path.length - a.to.path.length).forEach(order);
  for (const { was, ours, other, to } of ordered) {
    const away = to === ours ? other : ours;
    const [stays, leaves] = stands(to) ? [to, away] : [away, to];
    if (!stands(stays)) continue;
    const from = (one, time) => path => time([...one.path, ...path.slice(was.path.length)]);
    stays.put(join(was.item, ours.item, other.item, { mine: from(ours, mineAt), theirs: from(other, theirsAt) }, was.path));
    leaves.drop();
    was.drop();
  }
  return made;
}

/**
 * Two people's changes to `base` as one deck. Where both changed one thing, `times` says whose came last, and that
 * stays. Without `times` mine does, and two who wrote in one text both keep their words. `clashed` is whether
 * anything was left out, and `mine` is my deck with every id as it is from now on.
 */
function joined(base, mine, theirs, times, back = !!times) {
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
  const onBlock = path => path.at(-2) === "blocks" || (path.length === 3 && isRegion(path[0], path[2]));
  const single = (path, ours, other) => WHOLE.has(path.at(-1)) || (onBlock(path) && kindIn(ours) !== kindIn(other));
  const before = whole(base);
  const was = withIds(before);
  const [ours, other] = [mine, theirs].map(deck => withIdsOf(before, was, deck));
  const names = apart(was, ours, other, back);
  const made = renamed(ours, names);
  const [one, two, without] = emptied(was, [made, other]);
  const at = [times?.mine ?? {}, times?.theirs ?? {}].map(timesIn);
  const join = (was, ours, other, [mine, theirs], start) => joinLatest(was, ours, other, { mine, theirs },
    (was, ours, other, last, path) => settle(was, ours, other, last, keyAt(path), onBlock(path)), single, start).value;
  const value = join(...rehomed([was, one, two], at, (was, ours, other, { mine, theirs }, path) => join(was, ours, other, [mine, theirs], path)), at);
  return { deck: spell(sound(whole(without(value)))), clashed, names, mine: made };
}

/**
 * A change made to `from` in an editor that had not heard everything, put into the deck as it is now. `names` are the
 * ids that what it added got there, and `mine` is its own deck with those. With `back` it takes an edit back, and
 * what comes with that goes by the id it had.
 */
export function carry(from, to, now, back) {
  if (!same(from, now)) return joined(from, to, now, undefined, back);
  const was = withIds(from);
  const ours = withIdsOf(from, was, to);
  const names = apart(was, ours, was, back);
  const mine = renamed(ours, names);
  return { deck: mine, names, mine };
}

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
    const ops = diff(withIds(was), withIdsOf(was, withIds(was), JSON.parse(after)), [], [], true);
    if (!ops.length) return times;
    const noted = Object.entries(stamp(Object.fromEntries(times), ops, at)).sort(([, a], [, b]) => a - b);
    times.clear();
    for (const [key, time] of noted) times.set(key, time);
    return times;
  },
  keepWritten: times => times,
};
