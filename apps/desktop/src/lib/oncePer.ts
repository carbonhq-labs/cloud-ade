/// `read`, answered from memory for an object it has already been given.
///
/// For what a scan of the whole session reads out of one event: a committed
/// payload never changes, and the scan runs again on every event that follows.
export function oncePer<K extends object, V>(read: (key: K) => V): (key: K) => V {
  const held = new WeakMap<K, { value: V }>();
  return (key) => {
    let entry = held.get(key);
    if (!entry) held.set(key, (entry = { value: read(key) }));
    return entry.value;
  };
}
