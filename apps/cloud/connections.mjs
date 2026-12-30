import { grokTokens } from "./grokToken.mjs";
import { optionalLogins, readCodexFile, readLogin } from "./hostedLogins.mjs";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { requireThat } from "./plans.mjs";

export const providers = ["anthropic", "openai", "xai", "mistral", "vercel", "github"];
export const defaultTaskModels = { claude_code: "opus", codex: "gpt-6.1-sol", grok: "grok-4.7" };
export const agents = {
  claude_code: ["anthropic"],
  codex: ["openai"],
  grok: ["xai"],
  vibe: ["mistral"],
  pi: ["anthropic", "openai"],
  fx: ["vercel"],
};

/** `offered` names the optional sign-ins this deployment runs. One left out reads as not connected, though it stays saved. */
export async function connections(store, secret, send, offered = optionalLogins) {
  const off = provider => optionalLogins.includes(provider) && !offered.includes(provider);
  const encryptionKey = hkdfSync("sha256", secret, "", "carbon/provider/v1", 32);
  const grok = grokTokens(store, encryptionKey, send);
  if (store.initializeSchema) await store.exec(`CREATE TABLE IF NOT EXISTS provider_connections(
    owner TEXT REFERENCES "user"(id) ON DELETE CASCADE, provider TEXT NOT NULL,
    nonce ${store.postgres ? "BYTEA" : "BLOB"} NOT NULL, ciphertext ${store.postgres ? "BYTEA" : "BLOB"} NOT NULL, tag ${store.postgres ? "BYTEA" : "BLOB"} NOT NULL, PRIMARY KEY(owner,provider)
  )`);
  async function save(owner, provider, value, verify, insertOnly = false) {
    if (provider === "claude_subscription") {
      requireThat(insertOnly && typeof value === "string" && /^[a-f0-9-]{36}$/.test(value), "Check the Mac connection.");
    } else if (provider === "chatgpt") {
      requireThat(insertOnly && readCodexFile(value), "Check the Codex subscription.");
    } else if (optionalLogins.includes(provider)) {
      requireThat(insertOnly && readLogin(provider, value), "Check this sign-in.");
    } else {
      requireThat(providers.includes(provider), "Unknown provider.");
      requireThat(typeof value === "string" && /^[!-~]{16,512}$/.test(value), "Enter a valid key.");
    }
    if (provider === "anthropic") requireThat(/^sk-ant-api/.test(value), "Use an Anthropic API key.");
    await verify?.(provider, value);
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", encryptionKey, nonce);
    cipher.setAAD(Buffer.from(JSON.stringify([owner, provider])));
    const data = Buffer.concat([cipher.update(value), cipher.final()]);
    const conflict = insertOnly ? "DO NOTHING" : "DO UPDATE SET nonce=excluded.nonce, ciphertext=excluded.ciphertext, tag=excluded.tag";
    const result = await store.run(`INSERT INTO provider_connections VALUES(?,?,?,?,?) ON CONFLICT(owner,provider) ${conflict}`,
      owner, provider, nonce, data, cipher.getAuthTag());
    requireThat(result.changes, "The connection changed. Refresh and try again.", 409);
    return nonce.toString("hex");
  }
  async function read(owner, provider, version) {
    if (off(provider)) return null;
    const row = await store.one("SELECT * FROM provider_connections WHERE owner=? AND provider=?", owner, provider);
    if (version && (!row || Buffer.from(row.nonce).toString("hex") !== version)) return null;
    const value = decode(owner, provider, row);
    if (optionalLogins.includes(provider)) {
      const saved = value && readLogin(provider, value);
      return saved && provider === "grok_subscription"
        ? grok(owner, Buffer.from(row.nonce).toString("hex"), JSON.parse(saved)) : saved;
    }
    return provider === "chatgpt" ? readCodexFile(value) : value;
  }
  function decode(owner, provider, row) {
    if (!row) return null;
    try {
      const decipher = createDecipheriv("aes-256-gcm", encryptionKey, row.nonce);
      decipher.setAAD(Buffer.from(JSON.stringify([owner, provider])));
      decipher.setAuthTag(row.tag);
      return Buffer.concat([decipher.update(row.ciphertext), decipher.final()]).toString();
    } catch {
      return null;
    }
  }
  return {
    save, read,
    versions: async owner => Object.fromEntries((await store.all("SELECT * FROM provider_connections WHERE owner=?", owner))
      .filter(row => !off(row.provider) && decode(owner, row.provider, row)).map(row => [row.provider, Buffer.from(row.nonce).toString("hex")])),
    remove: (owner, provider) => store.run("DELETE FROM provider_connections WHERE owner=? AND provider=?", owner, provider),
  };
}
