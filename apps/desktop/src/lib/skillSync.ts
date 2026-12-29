import { linkTarget, planSkills, type Manifest, type Versions } from "../../../cloud/skillPlan.mjs";

type Bundle = { version: string; data: string };
type Write = { key: string; previous: string | null; value: Bundle | null };
export type SkillPeer = {
  list(): Promise<Manifest & { enabled?: boolean }>;
  read(keys: string[], versions: Versions): Promise<Record<string, Bundle>>;
  /** `failed` holds what the peer refused, by key. A server from before it stops at the first. */
  apply(changes: Write[]): Promise<{ failed?: Record<string, string> } | null | void>;
};

export function serverSkills(call: <T>(request: object) => Promise<T>): SkillPeer {
  return {
    list: () => call({ op: "list" }),
    async read(keys, versions) {
      const key = keys[0];
      return { [key]: await call<Bundle>({ op: "read", key, version: versions[key] }) };
    },
    apply: changes => call({ op: "applyMany", changes, partial: true }),
  };
}

export async function syncPair(local: SkillPeer, remote: SkillPeer, base: Versions,
  save: (agreed: Versions) => void, active: () => boolean) {
  const [a, b] = await Promise.all([local.list(), remote.list()]);
  const { changes, agreed, blocked } = planSkills(a, b, base);
  let pulled = false;
  let enable = b.enabled === false;
  const covered = new Set([...a.covered ?? [], ...b.covered ?? []]);
  const errors = blocked.filter(key => !covered.has(key));
  const tooLarge: string[] = [];
  for (const push of [false, true]) {
    const source = push ? local : remote;
    const target = push ? remote : local;
    const versions = push ? a.versions : b.versions;
    const queue = changes.filter(c => c.push === push);
    let writes: Write[] = [];
    let bytes = 0;
    async function flush() {
      if (!active() || (!writes.length && !(enable && push))) return;
      const failed = (await target.apply(writes))?.failed ?? {};
      if (push) enable = false;
      else pulled = true;
      for (const { key, value } of writes) {
        if (key in failed) errors.push(key);
        else if (value) agreed[key] = value.version;
        else delete agreed[key];
      }
      save(agreed);
      writes = [];
      bytes = 0;
    }
    let incoming: Record<string, Bundle> = {};
    for (const [i, change] of queue.entries()) {
      if (!active()) return { pulled, errors, tooLarge };
      const { key, previous, version } = change;
      // Links come after their targets, so a target that failed is already known.
      const shared = linkTarget(key);
      if (version === "link" && errors.includes(shared) && !(push ? b : a).versions[shared]) continue;
      if (version && !incoming[key]) {
        try {
          incoming = await source.read(queue.slice(i, i + 256).filter(c => c.version).map(c => c.key), versions);
        } catch (error) {
          errors.push(key);
          if (/exceeds/.test(String(error))) tooLarge.push(key);
          continue;
        }
      }
      const value = version ? incoming[key] : null;
      if ((value?.version ?? null) !== version) {
        errors.push(key);
        continue;
      }
      const size = value?.data.length ?? 0;
      if (bytes + size > 15 << 20 || writes.length >= 256) await flush();
      writes.push({ key, previous, value });
      bytes += size;
    }
    await flush();
  }
  save(agreed);
  return { pulled, errors, tooLarge };
}

/** One short sentence, naming a skill once however many folders hold it. */
export function skippedSkills(where: string, errors: string[], tooLarge: string[]) {
  const name = (key: string) => key.endsWith("/") ? `the ${key.slice("personal/".length, -1)} folder` : key.slice(key.lastIndexOf("/") + 1);
  const names = [...new Set(errors.map(name))];
  const large = new Set(tooLarge.map(name));
  const shown = names.slice(0, 3).map(n => large.has(n) ? `${n} (too large)` : n);
  const more = names.length - shown.length;
  return `Couldn’t sync to ${where}: ${shown.join(", ")}${more ? ` and ${more} more` : ""}.`;
}
