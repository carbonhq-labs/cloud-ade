/**
 * Changes to one JSON document as people make them: `["s", path, value]` sets, `["d", path]` deletes, and
 * `["o", path, removed, placed]` edits a list of ids, where `placed` holds `[id, after, value?]`. A path names
 * an item of such a list by its id. `carbon-canvas` has the same in Rust (`patch.rs`), held to one set of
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

/** What turns `from` into `to`. */
export function diff(from, to, path = [], ops = []) {
  if (same(from, to)) return ops;
  if (plain(from) && plain(to)) {
    for (const key of Object.keys(from)) if (!Object.hasOwn(to, key)) ops.push(["d", [...path, key]]);
    for (const key of Object.keys(to)) {
      if (Object.hasOwn(from, key)) diff(from[key], to[key], [...path, key], ops);
      else ops.push(["s", [...path, key], to[key]]);
    }
    return ops;
  }
  const [before, after] = [idsOf(from), idsOf(to)];
  if (!before || !after || (before.length && after.length && typeof from[0] !== typeof to[0])) {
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
    : [at.has(id) || typeof to[index] === "string" ? [id, after[index - 1] ?? null] : [id, after[index - 1] ?? null, to[index]]]);
  if (removed.length || placed.length) ops.push(["o", path, removed, placed]);
  after.forEach((id, index) => { if (at.has(id)) diff(from[at.get(id)], to[index], [...path, id], ops); });
  return ops;
}

const step = (value, key) => Array.isArray(value) ? value.find(item => plain(item) && item.id === key) : plain(value) ? own(value, key) : undefined;
export const at = (value, path) => path.reduce((found, key) => found === undefined ? found : step(found, key), value);

const named = value => typeof value === "string" && value !== "__proto__";
const wellFormed = op => Array.isArray(op) && Array.isArray(op[1]) && op[1].length > 0 && op[1].length < 64 && op[1].every(named) &&
  (op[0] === "s" ? op.length === 3 && op[2] !== undefined : op[0] === "d" ? op.length === 2
    : op[0] === "o" && op.length === 4 && Array.isArray(op[2]) && op[2].every(named) && Array.isArray(op[3]) &&
      op[3].every(item => Array.isArray(item) && named(item[0]) && (item[1] === null || named(item[1])) && (item.length === 2 || (item.length === 3 && idOf(item[2]) === item[0]))));
export const patches = ops => Array.isArray(ops) && ops.every(wellFormed);

// A value in a change is never the one in the document: the change is still to be sent, and the document moves on.
const copy = value => value !== null && typeof value === "object" ? structuredClone(value) : value;

/** Changes `value` in place. Answers the changes that had somewhere to land: the rest were to something gone. */
export function apply(value, ops) {
  return ops.filter(([kind, path, ...rest]) => {
    const holder = kind === "o" ? at(value, path) : at(value, path.slice(0, -1));
    const key = path.at(-1);
    if (kind === "o") {
      if (!Array.isArray(holder)) return false;
      const [removed, placed] = rest;
      const moving = new Map(placed.map(([id]) => [id, holder.find(item => idOf(item) === id)]));
      const gone = new Set([...removed, ...moving.keys()]);
      const list = holder.filter(item => !gone.has(idOf(item)));
      for (const [id, after, fresh] of placed) {
        const item = moving.get(id) ?? copy(fresh) ?? (holder.some(plain) ? undefined : id);
        if (item === undefined) continue;
        const before = after === null ? -1 : list.findIndex(other => idOf(other) === after);
        list.splice(after !== null && before < 0 ? list.length : before + 1, 0, item);
      }
      holder.length = 0;
      for (const item of list) holder.push(item);
      return true;
    }
    if (Array.isArray(holder)) {
      const index = holder.findIndex(item => plain(item) && item.id === key);
      if (index < 0) return false;
      if (kind === "d") holder.splice(index, 1); else holder[index] = copy(rest[0]);
      return true;
    }
    if (!plain(holder)) return false;
    if (kind === "s") holder[key] = copy(rest[0]);
    else if (!Object.hasOwn(holder, key)) return false;
    else delete holder[key];
    return true;
  });
}

/** Times are kept by path, as one text. */
const keyOf = path => path.join("\n");
const within = (key, whole) => key.startsWith(whole) && (key.length === whole.length || key[whole.length] === "\n");
const most = 5000;
const month = 30 * 24 * 60 * 60 * 1000;

/** Notes in `times`, an object, when each thing in these changes was last written. The oldest are let go. */
export function stamp(times, ops, time, now = time) {
  const fresh = new Set(ops.flatMap(([kind, path, removed, placed]) => kind !== "o" ? [keyOf(path)]
    : [...removed, ...placed.filter(item => item.length === 3).map(([id]) => id)].map(id => keyOf([...path, id]))));
  for (const key of Object.keys(times)) {
    let end = key.length;
    while (end > 0 && !fresh.has(key.slice(0, end))) end = key.lastIndexOf("\n", end - 1);
    if (end > 0 || times[key] < now - month) delete times[key];
  }
  for (const key of fresh) times[key] = time;
  const keys = Object.keys(times);
  if (keys.length > most) for (const key of keys.sort((a, b) => times[a] - times[b]).slice(0, keys.length - most)) delete times[key];
  return times;
}

/** When something at this path was last written: it, what holds it, or anything in it. */
export function timeOf(times, path) {
  const key = keyOf(path);
  let latest = 0;
  for (const [other, time] of Object.entries(times)) if (time > latest && (within(other, key) || within(key, other))) latest = time;
  return latest;
}

/**
 * Two people's changes to `base` as one document. Where both changed one thing, what was written last stays.
 * `lost` says whose work that left out.
 */
export function joinLatest(base, mine, theirs, times) {
  const lost = { mine: false, theirs: false };
  const join = (path, was, ours, other) => {
    if (same(ours, was) || same(ours, other)) return other;
    if (same(other, was)) return ours;
    if (plain(ours) && plain(other)) {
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
    if (old && our && their && new Set(lists.filter(list => list.length).map(list => typeof list[0])).size < 2) {
      const order = [...their];
      // The places only: what an item holds is settled below.
      apply({ ids: order }, diff({ ids: old }, { ids: our }));
      const item = (list, ids) => { const found = new Map(ids.map((id, i) => [id, list[i]])); return id => found.get(id); };
      const [wasAt, oursAt, otherAt] = [item(lists[0], old), item(ours, our), item(other, their)];
      const values = new Map([...new Set([...their, ...our])].map(id => [id, join([...path, id], wasAt(id), oursAt(id), otherAt(id))]));
      for (const ids of [their, our]) ids.forEach((id, i) => {
        if (values.get(id) !== undefined && !order.includes(id)) order.splice(i ? order.indexOf(ids[i - 1]) + 1 || order.length : 0, 0, id);
      });
      return order.map(id => values.get(id)).filter(value => value !== undefined);
    }
    const ahead = timeOf(times.mine, path) >= timeOf(times.theirs, path);
    lost[ahead ? "theirs" : "mine"] = true;
    return ahead ? ours : other;
  };
  return { value: copy(join([], base, mine, theirs)), lost };
}
