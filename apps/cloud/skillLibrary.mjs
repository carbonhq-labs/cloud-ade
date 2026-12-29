import { createHash, randomUUID } from "node:crypto";
import { sealSettings, unsealSettings } from "./modelSettings.mjs";
import { planSkills } from "./skillPlan.mjs";
import { requireThat } from "./plans.mjs";

const validKey = key => typeof key === "string" &&
  /^personal\/\.(agents|claude|vibe|codex|grok|pi\/agent|fx|cursor|config\/opencode|claw)\/skills\/[^./\\:\0][^/\\:\0]{0,254}$/.test(key);
const scopeFor = key => "skill/" + createHash("sha256").update(key).digest("hex");
const changed = "Skills changed. Sync again.";
const index = "skills";
const maxData = 15 << 20;

/// Use the same member-bound encryption and lifetime as private thread imports.
export function skillLibrary(store, secret, workspace, member) {
  async function get(scope) {
    const row = await store.one("SELECT * FROM workspace_threads WHERE workspace=? AND member=? AND scope=?", workspace, member, scope);
    return row && unsealSettings(secret, row);
  }
  async function put(scope, data) {
    const row = { workspace, member, scope, version: randomUUID(), catalog: "{}" };
    await store.run(`INSERT INTO workspace_threads VALUES(?,?,?,?,?,?,0) ON CONFLICT(workspace,member,scope)
      DO UPDATE SET version=excluded.version,sealed=excluded.sealed`,
      workspace, member, scope, row.version, row.catalog, sealSettings(secret, row, data));
  }
  const remove = scope => store.run("DELETE FROM workspace_threads WHERE workspace=? AND member=? AND scope=?", workspace, member, scope);
  const manifest = async () => await get(index) ?? { enabled: false, versions: {}, sizes: {} };
  async function read(keys) {
    requireThat(Array.isArray(keys) && keys.length <= 2048, "Invalid skills.");
    const values = {};
    let size = 0;
    for (const key of keys) {
      requireThat(validKey(key), "Invalid skill.");
      const value = await get(scopeFor(key));
      requireThat(value, changed, 409);
      if ((size += value.data.length) > maxData) break;
      values[key] = value;
    }
    return values;
  }
  async function write(changes, enabled) {
    requireThat(Array.isArray(changes) && changes.length <= 2048, "Invalid changes.");
    // Serialize the manifest with the blobs, including two devices uploading their first skill.
    if (store.postgres) await store.one("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", JSON.stringify([workspace, member, index]));
    const state = await manifest();
    if (enabled === undefined) requireThat(state.enabled, "Skill sync is off.", 409);
    else state.enabled = enabled;
    for (const { key, previous, value } of changes) {
      requireThat(validKey(key), "Invalid skill.");
      requireThat((state.versions[key] ?? null) === previous, changed, 409);
      if (value === null) {
        delete state.versions[key];
        delete state.sizes[key];
        await remove(scopeFor(key));
      } else {
        requireThat(typeof value?.version === "string" && /^(link|[a-f0-9]{64})$/.test(value.version)
          && typeof value.data === "string" && value.data.length <= maxData && /^[A-Za-z0-9+/]+=*$/.test(value.data), "Invalid skill data.");
        state.versions[key] = value.version;
        state.sizes[key] = value.data.length;
        await put(scopeFor(key), { version: value.version, data: value.data });
      }
    }
    const sizes = Object.values(state.sizes);
    requireThat(sizes.length <= 2048 && sizes.reduce((n, size) => n + size, 0) <= 256 << 20, "Skill library is full.", 413);
    await put(index, state);
    return {};
  }
  async function desktop(request) {
    switch (request?.op) {
      case "list": {
        const { versions, enabled } = await manifest();
        return { versions, blocked: [], enabled };
      }
      case "read": return read(request.keys);
      case "apply": return write(request.changes, true);
      case "pause": return write([], false);
      default: requireThat(false, "Unknown skill operation.");
    }
  }
  async function machine(id, rpc) {
    const state = await manifest();
    if (!state.enabled) return;
    const scope = "skill-base/" + id;
    const base = await get(scope) ?? {};
    const guest = await rpc({ op: "list" });
    const { changes, agreed } = planSkills({ versions: state.versions, blocked: [] }, guest, base);
    if (!changes.length && JSON.stringify(base) === JSON.stringify(agreed)) return;
    let batch = [];
    let bytes = 0;
    async function flush() {
      if (!batch.length) return;
      const { failed } = await rpc({ op: "applyMany", changes: batch, partial: true }) ?? {};
      for (const key of Object.keys(failed ?? {})) {
        if (base[key]) agreed[key] = base[key];
        else delete agreed[key];
      }
      batch = [];
      bytes = 0;
    }
    for (const { key, previous, version, push } of changes) {
      if (push) {
        const value = version && await get(scopeFor(key));
        requireThat(!version || value?.version === version, changed, 409);
        const size = value?.data.length ?? 0;
        if (batch.length >= 256 || bytes + size > maxData) await flush();
        batch.push({ key, previous, value });
        bytes += size;
      } else {
        const value = version && await rpc({ op: "read", key, version });
        requireThat(!version || value?.version === version, changed, 409);
        await store.atomic(() => write([{ key, previous, value }]));
      }
      if (version) agreed[key] = version;
      else delete agreed[key];
    }
    await flush();
    await put(scope, agreed);
  }
  return { desktop, machine };
}
