/// The desktop takes precedence over the library, and the library over a guest.
export function planSkills(primary, other, base) {
  const keys = new Set([...Object.keys(primary.versions), ...Object.keys(other.versions), ...Object.keys(base)]);
  const blocked = new Set([...primary.blocked, ...other.blocked]);
  const changes = [];
  const agreed = { ...base };
  for (const key of keys) {
    if (blocked.has(key) || blocked.has(key.slice(0, key.lastIndexOf("/") + 1))) continue;
    const a = primary.versions[key] ?? null;
    const b = other.versions[key] ?? null;
    if (a === b) {
      if (a === null) delete agreed[key];
      else agreed[key] = a;
      continue;
    }
    const push = a !== (base[key] ?? null);
    changes.push({ key, push, version: push ? a : b, previous: push ? b : a });
  }
  // Remove links before their targets, install them after their targets.
  const rank = c => c.version === "link" ? 2 : c.previous === "link" ? 0 : 1;
  return { changes: changes.sort((a,b) => rank(a) - rank(b)), agreed, blocked: [...blocked] };
}
