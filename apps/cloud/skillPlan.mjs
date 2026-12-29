/// The key a link stands for: the same name in the other shared folder.
export const linkTarget = key => key.replace(/^personal\/\.(agents|claude)\//, (_, root) =>
  root === "agents" ? "personal/.claude/" : "personal/.agents/");

/// The desktop takes precedence over the library, and the library over a guest.
export function planSkills(primary, other, base) {
  const keys = new Set([...Object.keys(primary.versions), ...Object.keys(other.versions), ...Object.keys(base)]);
  const blocked = new Set([...primary.blocked, ...other.blocked]);
  const changes = [];
  const agreed = { ...base };
  const unavailable = key => blocked.has(key) || blocked.has(key.slice(0, key.lastIndexOf("/") + 1));
  const changedHere = key => primary.versions[key] !== base[key];
  const winner = key => (changedHere(key) ? primary : other).versions[key];
  const conflicts = new Set();
  for (const key of keys) {
    if (winner(key) !== "link") continue;
    const target = linkTarget(key);
    const real = version => version && version !== "link";
    // A library can hold a link to a skill too large for it, which nothing can install.
    const dangling = primary.versions[key] === "link" && !real(primary.versions[target]);
    if (unavailable(key) || unavailable(target) || dangling) {
      blocked.add(key);
      blocked.add(target);
    } else if (!winner(target) || winner(target) === "link") {
      // Choosing each path separately would leave a dangling link or a cycle.
      conflicts.add(key);
      conflicts.add(target);
    }
  }
  for (const key of keys) {
    if (unavailable(key)) continue;
    const a = primary.versions[key] ?? null;
    const b = other.versions[key] ?? null;
    if (a === b) {
      if (a === null) delete agreed[key];
      else agreed[key] = a;
      continue;
    }
    const push = conflicts.has(key) || changedHere(key);
    changes.push({ key, push, version: push ? a : b, previous: push ? b : a });
  }
  // Remove links before their targets, install them after their targets.
  const rank = c => c.version === "link" ? 2 : c.previous === "link" ? 0 : 1;
  return { changes: changes.sort((a,b) => rank(a) - rank(b)), agreed, blocked: [...blocked] };
}
