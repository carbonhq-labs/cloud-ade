const idOf = (value: unknown) => (value as { id?: unknown } | null)?.id;

/**
 * `after` with every part equal to `before` swapped for the original, or `before` itself when
 * nothing differs. A canvas read again from disk then shares its untouched layers with the open
 * one, so an undo step costs what changed rather than a second copy of the file. Leaves both alone,
 * since a draft's document shares its lists with the saved one.
 */
export function reuseUnchanged<T>(before: T, after: T): T {
  // Equal text is still two strings in memory, and an embedded video is megabytes of it.
  if (before === after) return before;
  if (!before || !after || typeof before !== "object" || typeof after !== "object") return after;
  if (Array.isArray(before) !== Array.isArray(after)) return after;
  const old = before as Record<string, unknown>;
  const next = after as Record<string, unknown>;
  // A layer added below others shifts every index, so rows with ids are matched on them.
  const rows =
    Array.isArray(before) && typeof idOf(before[0]) === "string" ? new Map(before.map((row) => [idOf(row), row])) : null;
  const keys = Object.keys(next);
  // An edit can leave a key set to undefined, which a saved file never holds.
  let same = keys.length === Object.values(old).filter((value) => value !== undefined).length;
  let swapped: [string, unknown][] | undefined;
  for (const key of keys) {
    const value = reuseUnchanged(rows ? rows.get(idOf(next[key])) : old[key], next[key]);
    if (value !== next[key]) (swapped ??= []).push([key, value]);
    if (value !== old[key]) same = false;
  }
  if (same) return before;
  if (!swapped) return after;
  const out = (Array.isArray(after) ? [...after] : { ...after }) as Record<string, unknown>;
  for (const [key, value] of swapped) out[key] = value;
  return out as T;
}
