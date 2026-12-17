import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { requireThat } from "./plans.mjs";
import { validateEndpoint, checkEndpoint, runEndpoint } from "./modelEndpoint.mjs";

export const modelSchema = `CREATE TABLE IF NOT EXISTS workspace_models(
  workspace TEXT NOT NULL, member TEXT NOT NULL, scope TEXT NOT NULL CHECK(scope IN ('personal','organization')),
  version TEXT NOT NULL, catalog TEXT NOT NULL, sealed TEXT NOT NULL,
  PRIMARY KEY(workspace,member,scope),
  FOREIGN KEY(workspace,member) REFERENCES members(workspace,"user") ON DELETE CASCADE
);`;

const digest = data => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const protocol = id => id === "anthropic" || id === "openai" ? id : "vercel";
export const agentFor = { anthropic: "claude_code", openai: "codex", vercel: "fx" };
export function routeProvider(value) {
  return typeof value === "string" && /^route:(anthropic|openai|vercel):[a-f0-9]{64}$/.exec(value)?.[1];
}

function key(secret) {
  return hkdfSync("sha256", secret, "", "carbon/workspace-models/v1", 32);
}

function aad({ workspace, member, scope, version, catalog }) {
  return Buffer.from(JSON.stringify([workspace, member, scope, version, catalog]));
}

export function sealSettings(secret, row, connections) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(secret), nonce);
  cipher.setAAD(aad(row));
  return Buffer.concat([nonce, cipher.update(JSON.stringify(connections)), cipher.final(), cipher.getAuthTag()]).toString("base64");
}

export function unsealSettings(secret, row) {
  const data = Buffer.from(row.sealed, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key(secret), data.subarray(0,12));
  decipher.setAAD(aad(row));
  decipher.setAuthTag(data.subarray(-16));
  return JSON.parse(Buffer.concat([decipher.update(data.subarray(12,-16)), decipher.final()]).toString());
}

const permissions = "You cannot change these connections.";
const stale = "Model connections changed. Refresh and try again.";
const personalDefaults = { spread: false, override: null };
const orgDefaults = { allowPersonal: true, allowOverride: false, fallback: "next", disabled: [] };

async function read(store, w, member, secret) {
  const rows = await store.all(`SELECT workspace,member,scope,version,catalog${secret ? ",sealed" : ""} FROM workspace_models
    WHERE workspace=? AND ((member=? AND scope='personal') OR (member=? AND scope='organization'))`, w.id, member, w.owner);
  const state = { ...orgDefaults, ...personalDefaults, personal: [], organization: [] };
  for (const row of rows) {
    Object.assign(state, JSON.parse(row.catalog));
    if (secret) state[row.scope] = unsealSettings(secret, row);
  }
  state.revision = digest([w.id, member, ...["personal","organization"].map(s => rows.find(r => r.scope === s)?.version)]);
  return state;
}

function visible(state) {
  const redact = list => list.map(({ apiKey, headers, binding, ...rest }) => ({ ...rest, headerNames: headers.map(h => h.name) }));
  return { ...state, personal: redact(state.personal), organization: redact(state.organization) };
}

function prepare(input, previous) {
  const reuse = previous && input?.baseUrl === previous.baseUrl && input.provider === previous.provider;
  return validateEndpoint({ ...input, apiKey: input?.apiKey || (reuse && previous.apiKey),
    headers: Array.isArray(input?.headers) && input.headers.map(h => ({ name: h?.name,
      value: h?.value || (reuse && previous.headers.find(p => p.name === h?.name)?.value) })) });
}

export async function modelSettings(store, secret, w, member, action, check = checkEndpoint) {
  const state = await read(store, w, member, secret);
  state.admin = member === w.owner || await store.admin(w.id, member);
  const { op, id, patch } = action;
  if (op === "read") return visible(state);
  requireThat(action.revision === state.revision, stale, 409);
  let scope = id ? ["personal","organization"].find(s => state[s].some(c => c.id === id)) : action.scope;
  if (op === "policy") {
    const names = Object.keys(patch ?? {});
    requireThat(names.length > 0, "Choose a setting.");
    scope = names.every(k => Object.hasOwn(personalDefaults, k)) ? "personal" : "organization";
    for (const k of names) {
      requireThat(Object.hasOwn(scope === "personal" ? personalDefaults : orgDefaults, k), permissions, 403);
      const value = patch[k];
      if (k === "override" || k === "fallback") {
        requireThat(k !== "override" || state.allowOverride, permissions, 403);
        requireThat(["next","stop"].includes(value) || (k === "override" && value === null), "Choose a fallback.");
      } else if (k === "disabled") {
        requireThat(Array.isArray(value) && value.length <= 2048 && value.every(v => typeof v === "string" && v.length <= 256), "Check the model list.");
      } else requireThat(typeof value === "boolean", "Choose on or off.");
      state[k] = value;
    }
  }
  if (op === "check" && !id) requireThat(state.admin || state.allowPersonal, permissions, 403);
  else {
    requireThat(["personal","organization"].includes(scope), stale, 409);
    requireThat(scope === "organization" ? state.admin : state.allowPersonal || op === "remove" ||
      (op === "policy" && !Object.hasOwn(patch, "spread")), permissions, 403);
  }
  const list = state[scope];
  const index = id ? list.findIndex(c => c.id === id) : -1;
  const previous = list?.[index];
  if (op === "check") return { models: await check(prepare(action.draft, previous)) };
  if (op === "save") {
    requireThat(scope === action.scope, permissions, 403);
    const draft = prepare(action.draft, previous);
    requireThat(draft.models.length, "Choose at least one model.");
    const unchanged = previous && previous.provider === draft.provider && previous.baseUrl === draft.baseUrl &&
      previous.apiKey === draft.apiKey && JSON.stringify(previous.headers) === JSON.stringify(draft.headers);
    const binding = (unchanged && previous.binding) || randomUUID();
    const entry = { ...draft, binding, id: previous?.id ?? randomUUID(), enabled: previous?.enabled ?? true };
    if (previous) list[index] = entry;
    else list.push(entry);
    requireThat(list.length <= 32 && JSON.stringify(list).length <= 512000, "Remove an unused connection first.");
  } else if (op !== "policy") {
    requireThat(previous, stale, 409);
    if (op === "move") {
      const next = index + action.direction;
      requireThat([1,-1].includes(action.direction) && list[next], "Check the new position.");
      [list[index],list[next]] = [list[next],list[index]];
    } else if (op === "toggle") previous.enabled = !previous.enabled;
    else if (op === "remove") list.splice(index, 1);
    else requireThat(false, "Unknown model setting.");
  }
  const owner = scope === "personal" ? member : w.owner;
  const defaults = scope === "personal" ? personalDefaults : orgDefaults;
  const info = Object.fromEntries(Object.keys(defaults).map(k => [k,state[k]]));
  info[scope] = list.map(({ models, enabled, provider, binding }) => ({ models, enabled, provider, binding }));
  const row = { workspace: w.id, member: owner, scope, version: randomUUID(), catalog: JSON.stringify(info) };
  await store.run(`INSERT INTO workspace_models(workspace,member,scope,version,catalog,sealed) VALUES(?,?,?,?,?,?)
    ON CONFLICT(workspace,member,scope) DO UPDATE SET version=excluded.version,catalog=excluded.catalog,sealed=excluded.sealed`,
    w.id, owner, scope, row.version, row.catalog, sealSettings(secret, row, list));
  return visible({ ...await read(store, w, member, secret), admin: state.admin });
}

function routes(state, workspace, member) {
  const result = new Map();
  const blocked = new Set(state.disabled);
  for (const scope of state.allowPersonal ? ["personal", "organization"] : ["organization"]) {
    for (const c of state[scope]) {
      if (!c.enabled) continue;
      const wire = protocol(c.provider);
      for (const model of c.models) {
        if (blocked.has(model)) continue;
        const key = wire + "/" + model;
        if (!result.has(key)) result.set(key, { wire, model, personal: [], organization: [] });
        result.get(key)[scope].push(c.binding ?? state.revision);
      }
    }
  }
  // Reordering and policy edits apply live, but a different credential needs fresh consent.
  return [...result.values()].map(({ wire, model, personal, organization }) => {
    const pin = digest([workspace, member, wire, model, personal.sort(), organization.sort()]);
    return { model, harness: agentFor[wire], pin: "route:" + wire + ":" + pin };
  });
}

export async function modelCatalog(store, w, member) {
  const state = await read(store, w, member);
  return { routes: routes(state, w.id, member), disabled: state.disabled, allowPersonal: state.allowPersonal };
}

export function modelGateway(store, secret, send = runEndpoint) {
  return async (workspace, member, pin, thread) => {
    const w = await store.access(workspace, member);
    const state = await read(store, w, member, secret);
    const route = routes(state, workspace, member).find(r => r.pin === pin);
    if (!route) return null;
    const serving = list => list.filter(c => c.enabled && protocol(c.provider) === routeProvider(pin) && c.models.includes(route.model));
    const own = state.allowPersonal ? serving(state.personal) : [];
    if (state.spread && own.length > 1) {
      const offset = parseInt(digest([thread, route.model]).slice(0,8),16) % own.length;
      own.push(...own.splice(0,offset));
    }
    const ordered = [...own, ...serving(state.organization)];
    const fallback = state.allowOverride && state.override || state.fallback;
    return async (payload, signal, path) => {
      if (payload.model !== route.model) return new Response(null, { status: 403 });
      for (const c of ordered) {
        const response = await send(c, payload, signal, path);
        if (fallback !== "next" || ![402,429].includes(response.status) || c === ordered.at(-1)) return response;
        await response.body?.cancel();
      }
    };
  };
}
