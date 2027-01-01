import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { Refusal } from "./plans.mjs";

/** Where the pieces of workspace files are kept, by key `<workspace>/<file>/<piece>`. */

export function memoryFiles() {
  const held = new Map();
  return {
    held,
    async put(key, bytes) { held.set(key, Buffer.from(bytes)); },
    async get(key) { return held.get(key) ?? null; },
    async delete(key) { held.delete(key); },
    async workspaces() { return [...new Set([...held.keys()].map(key => key.split("/")[0]))]; },
    async clear(workspace) { for (const key of held.keys()) if (key.startsWith(workspace + "/")) held.delete(key); },
  };
}

export function diskFiles(root) {
  const missing = fallback => error => { if (error.code !== "ENOENT") throw error; return fallback; };
  return {
    async put(key, bytes) {
      const path = join(root, key);
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      const staged = `${path}.${randomUUID()}`;
      await writeFile(staged, bytes, { mode: 0o600 });
      await rename(staged, path);
    },
    get: key => readFile(join(root, key)).catch(missing(null)),
    delete: key => rm(join(root, key), { force: true }),
    workspaces: () => readdir(root).catch(missing([])),
    clear: workspace => rm(join(root, workspace), { recursive: true, force: true }),
  };
}

/** The bucket as the hosted container reaches it. Cloudflare answers this address itself, so no key is ever in the container. */
export function bucketFiles(origin = "http://carbon-files.invalid", send = fetch) {
  async function ask(method, path, body) {
    const response = await send(`${origin}/${path}`, { method, body, redirect: "error", signal: AbortSignal.timeout(60_000) }).catch(() => null);
    if (!response || (!response.ok && response.status !== 404)) {
      await response?.body?.cancel();
      throw new Refusal(503, "Workspace files are unavailable. Try again.");
    }
    return response;
  }
  const done = async response => { await response.body?.cancel(); };
  return {
    async put(key, bytes) { await done(await ask("PUT", key, bytes)); },
    async get(key) {
      const response = await ask("GET", key);
      if (response.status !== 404) return Buffer.from(await response.arrayBuffer());
      await done(response);
      return null;
    },
    async delete(key) { await done(await ask("DELETE", key)); },
    async workspaces() { return (await ask("GET", "")).json(); },
    async clear(workspace) { await done(await ask("DELETE", workspace)); },
  };
}
