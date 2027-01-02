/**
 * Changes to one JSON document as people make them: `["s", path, value]` sets, `["d", path]` deletes, and
 * `["o", path, removed, placed]` edits a list of ids, where `placed` holds `[id, after, value?]`. Without its value
 * an item only moves, and one that is gone by then stays gone. A path names an item of such a list by its id. `carbon-canvas` has the same in Rust (`patch.rs`), held to one set of
 * examples by `fixtures/json-patch.json`.
 */
import { growing } from "./documentMerge.mjs";

const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);
const own = (value, key) => Object.hasOwn(value, key) ? value[key] : undefined;
const idOf = value => typeof value === "string" ? value : plain(value) && typeof value.id === "string" ? value.id : undefined;

/** The ids of a list whose items can each be told apart, or null. */
function idsOf(list) {
  if (!Array.isArray(list) || !(list.every(item => typeof item === "string") || list.every(plain))) return null;
  const ids = list.map(idOf);
  return ids.includes(undefined) || new Set(ids).size !== ids.length ? null : ids;
}

export function same(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, i) => same(item, b[i]));
  if (!plain(a) || !plain(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && same(a[key], b[key]));
}

/** What turns `from` into `to`. With `whole`, a list of texts is one value rather than a list of ids. */
export function diff(from, to, path = [], ops = [], whole = false) {
  if (same(from, to)) return ops;
  if (plain(from) && plain(to)) {
    for (const key of Object.keys(from)) if (!Object.hasOwn(to, key)) ops.push(["d", [...path, key]]);
    for (const key of Object.keys(to)) {
      if (Object.hasOwn(from, key)) diff(from[key], to[key], [...path, key], ops, whole);
      else ops.push(["s", [...path, key], to[key]]);
    }
    return ops;
  }
  const [before, after] = [idsOf(from), idsOf(to)];
  if (!before || !after || (before.length && after.length && typeof from[0] !== typeof to[0]) || (whole && typeof (from[0] ?? to[0]) === "string")) {
    ops.push(["s", path, to]);
    return ops;
  }
  const at = new Map(before.map((id, index) => [id, index]));
  const kept = after.filter(id => at.has(id));
  const still = growing(kept.map(id => at.get(id)));
  const stays = new Set(kept.filter((_, index) => still.has(index)));
  const stands = new Set(after);
  const removed = before.filter(id => !stands.has(id));
  const placed = after.flatMap((id, index) => stays.has(id) ? []
    : [at.has(id) && typeof to[index] !== "string" ? [id, after[index - 1] ?? null] : [id, after[index - 1] ?? null, to[index]]]);
  if (removed.length || placed.length) ops.push(["o", path, removed, placed]);
  after.forEach((id, index) => { if (at.has(id)) diff(from[at.get(id)], to[index], [...path, id], ops, whole); });
  return ops;
}

function step(value, key, spend) {
  if (!Array.isArray(value)) return plain(value) ? own(value, key) : undefined;
  spend?.(value.length);
  return value.find(item => plain(item) && item.id === key);
}
/** What stands at a path. `spend` is told of every list looked through, and may throw. */
export const at = (value, path, spend) => path.reduce((found, key) => found === undefined ? found : step(found, key, spend), value);

const named = value => typeof value === "string" && value !== "__proto__";
const wellFormed = op => Array.isArray(op) && Array.isArray(op[1]) && op[1].length > 0 && op[1].length < 64 && op[1].every(named) &&
  (op[0] === "s" ? op.length === 3 && op[2] !== undefined : op[0] === "d" ? op.length === 2
    : op[0] === "o" && op.length === 4 && Array.isArray(op[2]) && op[2].every(named) && Array.isArray(op[3]) &&
      new Set(op[3].map(item => item?.[0])).size === op[3].length && op[3].every(item => Array.isArray(item) && named(item[0]) && (item[1] === null || named(item[1])) && (item.length === 2 || (item.length === 3 && idOf(item[2]) === item[0]))));
export const patches = ops => Array.isArray(ops) && ops.every(wellFormed);

// A value in a change is never the one in the document: the change is still to be sent, and the document moves on.
const copy = value => value !== null && typeof value === "object" ? structuredClone(value) : value;

/** A list without `removed`, and with each of `placed` after the one it names. */
function rearranged(list, removed, placed) {
  const moving = new Map(placed.map(([id]) => [id, undefined]));
  const gone = new Set(removed);
  const first = { next: null };
  const links = new Map();
  let last = first;
  const link = (item, before) => {
    before.next = { item, next: before.next };
    if (before === last) last = before.next;
    const id = idOf(item);
    if (id !== undefined && !links.has(id)) links.set(id, before.next);
  };
  for (const item of list) {
    const id = idOf(item);
    if (moving.has(id)) moving.set(id, moving.get(id) ?? item);
    else if (!gone.has(id)) link(item, last);
  }
  for (const [id, after, fresh] of placed) {
    const item = moving.get(id) ?? copy(fresh);
    if (item !== undefined) link(item, after === null ? first : links.get(after) ?? last);
  }
  const items = [];
  for (let one = first.next; one; one = one.next) items.push(one.item);
  return items;
}
function fill(list, items) {
  list.length = 0;
  for (const item of items) list.push(item);
}

/** Makes one change in place and answers what takes it back, or null where it had nowhere to land. */
export function change(value, [kind, path, ...rest], spend) {
  const holder = at(value, kind === "o" ? path : path.slice(0, -1), spend);
  const key = path.at(-1);
  if (kind === "o") {
    if (!Array.isArray(holder)) return null;
    spend?.(holder.length);
    const before = [...holder];
    fill(holder, rearranged(before, ...rest));
    return () => fill(holder, before);
  }
  if (Array.isArray(holder)) {
    spend?.(holder.length);
    const index = holder.findIndex(item => plain(item) && item.id === key);
    if (index < 0) return null;
    const before = holder[index];
    if (kind === "d") { holder.splice(index, 1); return () => { holder.splice(index, 0, before); }; }
    holder[index] = copy(rest[0]);
    return () => { holder[index] = before; };
  }
  if (!plain(holder)) return null;
  const had = Object.hasOwn(holder, key);
  const before = holder[key];
  if (kind === "s") holder[key] = copy(rest[0]);
  else if (!had) return null;
  else delete holder[key];
  return () => { if (had) holder[key] = before; else delete holder[key]; };
}

/** Changes `value` in place. Answers the changes that had somewhere to land: the rest were to something gone. */
export const apply = (value, ops) => ops.filter(op => change(value, op));

/** Times are kept by path, as one text. */
const keyOf = path => path.join("\n");
const most = 5000;
const month = 30 * 24 * 60 * 60 * 1000;
/** No real path is this long, and each step up one costs a copy of it. */
const tooLong = path => path.reduce((length, key) => length + key.length + 1, 0) > 4096;

/** Times by the steps of their paths: going up a long path one text at a time would take for ever. */
function tree(times) {
  const top = { own: 0, latest: 0, next: new Map() };
  for (const [key, time] of times) {
    let one = top;
    for (const part of key.split("\n")) {
      if (!one.next.has(part)) one.next.set(part, { own: 0, latest: 0, next: new Map() });
      one = one.next.get(part);
      one.latest = Math.max(one.latest, time);
    }
    one.own = time;
  }
  return top;
}
/** What is known on the way to a path, as far as there is anything. */
function stepsTo(top, key) {
  const found = [];
  let one = top;
  for (const part of key.split("\n")) {
    one = one.next.get(part);
    if (!one) break;
    found.push(one);
  }
  return found;
}

/** Notes in `times`, an object, when each thing in these changes was last written. The oldest are let go. */
export function stamp(times, ops, time, now = time) {
  const fresh = ops.flatMap(([kind, path, removed, placed]) => kind !== "o" ? [path]
    : [...removed, ...placed.filter(item => plain(item[2])).map(([id]) => id)].map(id => [...path, id])).filter(path => !tooLong(path)).map(keyOf);
  const written = tree(fresh.map(key => [key, 1]));
  for (const key of Object.keys(times)) if (times[key] < now - month || stepsTo(written, key).some(({ own }) => own)) delete times[key];
  for (const key of fresh) times[key] = time;
  const keys = Object.keys(times);
  if (keys.length > most) for (const key of keys.sort((a, b) => times[a] - times[b]).slice(0, keys.length - most)) delete times[key];
  return times;
}

/** Answers when something at a path was last written: it, what holds it, or anything in it. */
export function timesIn(times) {
  let top;
  return path => {
    top ??= tree(Object.entries(times).filter(([key]) => !tooLong([key])));
    if (tooLong(path)) return 0;
    const key = keyOf(path);
    const steps = stepsTo(top, key);
    const there = steps.length === key.split("\n").length ? steps.pop().latest : 0;
    return steps.reduce((latest, { own }) => Math.max(latest, own), there);
  };
}
export const timeOf = (times, path) => timesIn(times)(path);

/**
 * Two people's changes to `base` as one document. Where both changed one thing, what was written last stays.
 * `lost` says whose work that left out. With `clash`, that settles what both changed, told whose is later and where, and a
 * list of texts is one thing rather than a list of ids. `single` says which objects are one thing too. `times` may also be
 * what answers the time of a path, and `start` is where in the document these stand.
 */
export function joinLatest(base, mine, theirs, times, clash, single, start = []) {
  const lost = { mine: false, theirs: false };
  const [mineAt, theirsAt] = [times.mine, times.theirs].map(one => typeof one === "function" ? one : timesIn(one));
  const join = (path, was, ours, other) => {
    if (same(ours, was) || same(ours, other)) return other;
    if (same(other, was)) return ours;
    if (plain(ours) && plain(other) && !single?.(path, ours, other)) {
      const before = plain(was) ? was : {};
      const joined = {};
      for (const key of new Set([...Object.keys(other), ...Object.keys(ours)])) {
        const value = join([...path, key], own(before, key), own(ours, key), own(other, key));
        if (value !== undefined) joined[key] = value;
      }
      return joined;
    }
    const lists = [was ?? [], ours, other];
    const [old, our, their] = lists.map(idsOf);
    if (old && our && their && new Set(lists.filter(list => list.length).map(list => typeof list[0])).size < 2 &&
      !(clash && lists.some(list => typeof list[0] === "string"))) {
      const order = [...their];
      // The places only: what an item holds is settled below.
      apply({ ids: order }, diff({ ids: old }, { ids: our }));
      const item = (list, ids) => { const found = new Map(ids.map((id, i) => [id, list[i]])); return id => found.get(id); };
      const [wasAt, oursAt, otherAt] = [item(lists[0], old), item(ours, our), item(other, their)];
      const values = new Map([...new Set([...their, ...our])].map(id => [id, join([...path, id], wasAt(id), oursAt(id), otherAt(id))]));
      const stands = new Set(order);
      const back = [their, our].flatMap(ids => ids.flatMap((id, i) => values.get(id) === undefined || stands.has(id) || !stands.add(id) ? [] : [[id, ids[i - 1] ?? null, id]]));
      return rearranged(order, [], back).map(id => values.get(id)).filter(value => value !== undefined);
    }
    const ahead = mineAt(path) >= theirsAt(path);
    if (clash) return clash(was, ours, other, ahead, path);
    lost[ahead ? "theirs" : "mine"] = true;
    return ahead ? ours : other;
  };
  return { value: copy(join(start, base, mine, theirs)), lost };
}
