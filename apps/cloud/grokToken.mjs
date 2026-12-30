import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { now } from "./store.mjs";

const provider = "grok_subscription";
const issuer = "https://auth.x.ai";
// Grok asks for a new token about five minutes before the old one ends, so what it gets must outlast that.
const margin = 600;

/**
 * Turns the saved Grok sign-in into access tokens. xAI may replace the refresh token on any renewal, and a
 * connection's nonce is its version, so the newest pair is kept beside the connection instead of in it.
 */
export function grokTokens(store, key, send = fetch) {
  const pending = new Map();
  const aad = (owner, version) => Buffer.from(JSON.stringify([owner, provider, version]));

  function seal(owner, version, data) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad(owner, version));
    return Buffer.concat([nonce, cipher.update(JSON.stringify(data)), cipher.final(), cipher.getAuthTag()]).toString("base64");
  }
  function open(owner, version, sealed) {
    try {
      const data = Buffer.from(sealed, "base64");
      const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
      decipher.setAAD(aad(owner, version));
      decipher.setAuthTag(data.subarray(-16));
      return JSON.parse(Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]).toString());
    } catch { return null; }
  }

  async function renew(owner, version, login) {
    const row = await store.one("SELECT sealed FROM agent_tokens WHERE owner=? AND provider=? AND version=?", owner, provider, version);
    const held = row && open(owner, version, row.sealed);
    if (held?.expires > now() + margin) return held;
    const refresh = held?.refresh ?? login.refresh_token;
    const { client_id, principal_type, principal_id } = login;
    const answer = await send(issuer + "/oauth2/token", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh, client_id,
        ...principal_type && { principal_type }, ...principal_id && { principal_id } }),
    }).then(async reply => reply.ok ? reply.json() : void await reply.body?.cancel()).catch(() => null);
    const { access_token, refresh_token, expires_in } = answer ?? {};
    if (typeof access_token !== "string" || !/^[!-~]{16,16000}$/.test(access_token) || !(expires_in > 60)) {
      return held?.expires > now() + 60 ? held : null;
    }
    const next = { access: access_token, expires: now() + Math.floor(expires_in),
      refresh: typeof refresh_token === "string" && refresh_token ? refresh_token : refresh };
    // An answer that lands after the sign-in was replaced must not overwrite what the new one keeps.
    const kept = await store.run(`INSERT INTO agent_tokens(owner,provider,version,sealed)
      SELECT owner,provider,CAST(? AS TEXT),CAST(? AS TEXT) FROM provider_connections WHERE owner=? AND provider=? AND nonce=?
      ON CONFLICT(owner,provider) DO UPDATE SET version=excluded.version, sealed=excluded.sealed`,
      version, seal(owner, version, next), owner, provider, Buffer.from(version, "hex"));
    return kept.changes ? next : null;
  }

  /** Never call this inside a transaction: a rollback would lose a refresh token xAI already replaced. */
  return async function access(owner, version, login) {
    const id = owner + version;
    if (!pending.has(id)) pending.set(id, renew(owner, version, login).finally(() => pending.delete(id)));
    const token = await pending.get(id);
    return token && JSON.stringify({ access_token: token.access, expires_in: token.expires - now(), issuer });
  };
}
