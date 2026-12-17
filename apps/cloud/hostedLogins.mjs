import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { now, requireThat } from "./plans.mjs";

const invalid = "Sign in to Codex with ChatGPT on your Mac and reconnect.";
const fields = (value, names) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).every(key => names.includes(key));

function claims(token) {
  requireThat(typeof token === "string" && token.length <= 16000 &&
    /^[\w-]+\.[\w-]+\.[\w-]+$/.test(token), invalid);
  try {
    return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
  } catch { return null; }
}

// The CLI authenticates with its issuer. These checks only reject unusable or overbroad files.
export function codexFile(auth) {
  requireThat(fields(auth, ["auth_mode","tokens","last_refresh"]) && auth.auth_mode === "chatgpt" &&
    typeof auth.last_refresh === "string" && auth.last_refresh.length <= 40 &&
    Number.isFinite(Date.parse(auth.last_refresh)) &&
    fields(auth.tokens, ["access_token","id_token","refresh_token","account_id"]), invalid);
  const { access_token, id_token, refresh_token, account_id } = auth.tokens;
  requireThat(refresh_token === "" && typeof account_id === "string" && /^[\w-]{1,128}$/.test(account_id), invalid);
  const access = claims(access_token);
  const identity = claims(id_token);
  requireThat(identity && access && Number.isSafeInteger(access.exp) && access.exp > now() + 60 &&
    access["https://api.openai.com/auth"]?.chatgpt_account_id === account_id &&
    identity["https://api.openai.com/auth"]?.chatgpt_account_id === account_id, invalid);
  return JSON.stringify(auth);
}

export function readCodexFile(value) {
  try { return codexFile(JSON.parse(value)); }
  catch { return null; }
}

export function personalAgent(harness, provider) {
  return (harness === "codex" && provider === "chatgpt") ||
    (harness === "claude_code" && provider === "claude_subscription");
}

export const loginSchema = `CREATE TABLE IF NOT EXISTS hosted_login_requests(
  job TEXT PRIMARY KEY REFERENCES dispatch_jobs ON DELETE CASCADE,
  challenge TEXT NOT NULL, binding TEXT NOT NULL, public_key TEXT NOT NULL, expires INTEGER NOT NULL,
  envelope TEXT
);
CREATE TABLE IF NOT EXISTS hosted_machine_logins(
  machine TEXT PRIMARY KEY REFERENCES machines ON DELETE CASCADE,
  model TEXT NOT NULL
)`;

export const createGuestKey = `import os, pathlib, subprocess
os.umask(0o077)
root = pathlib.Path.home() / ".carbon-claude"
root.mkdir(mode=0o700)
key = root / "machine.pem"
subprocess.run(["openssl", "genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:3072", "-out", key],
               check=True, stderr=subprocess.DEVNULL)
subprocess.run(["openssl", "pkey", "-in", key, "-pubout"], check=True)`;

export const installGuestLogin = `import os, pathlib, subprocess, sys
os.umask(0o077)
root = pathlib.Path.home() / ".carbon-claude"
key = root / "machine.pem"
source = pathlib.Path.home() / sys.argv[1]
try:
    token = subprocess.check_output(["openssl", "pkeyutl", "-decrypt", "-inkey", key, "-in", source,
        "-pkeyopt", "rsa_padding_mode:oaep", "-pkeyopt", "rsa_oaep_md:sha256"], stderr=subprocess.DEVNULL)
    if not token.startswith(b"sk-ant-oat") or not token.isascii() or any(c <= 32 for c in token):
        raise SystemExit(1)
    with (root / "login").open("xb") as f:
        f.write(token)
    (root / "binding").write_text(sys.argv[2])
finally:
    key.unlink(missing_ok=True)
    source.unlink(missing_ok=True)`;

export async function exchangeLogin(store, job, binding, publicKey, check) {
  const challenge = randomUUID();
  const expires = now() + 60;
  requireThat(typeof publicKey === "string" && publicKey.length < 1024 &&
    /^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+\/=\n]+-----END PUBLIC KEY-----\n?$/.test(publicKey),
    "Check the private machine key.", 502);
  await store.run("DELETE FROM hosted_login_requests WHERE expires<=? OR job=?", now(), job);
  await store.run("INSERT INTO hosted_login_requests(job,challenge,binding,public_key,expires) VALUES(?,?,?,?,?)",
    job, challenge, binding, publicKey, expires);
  try {
    while (now() < expires) {
      await check();
      const row = await store.one("SELECT envelope FROM hosted_login_requests WHERE job=? AND challenge=?", job, challenge);
      if (row?.envelope) return Buffer.from(row.envelope, "base64");
      await wait(1000);
    }
    requireThat(false, "Keep Carbon open on the Mac that connected Claude.", 408);
  } finally {
    await store.run("DELETE FROM hosted_login_requests WHERE job=? AND challenge=?", job, challenge);
  }
}

export async function loginReceipt(store, result, data) {
  const row = await store.one(`SELECT challenge,binding,public_key FROM hosted_login_requests
    WHERE job=? AND expires>? AND envelope IS NULL`, result.id, now());
  if (!row) return;
  if (data.envelope === undefined) {
    result.login = { challenge: row.challenge, binding: row.binding, key: row.public_key };
    return;
  }
  requireThat(data.challenge === row.challenge && typeof data.envelope === "string" &&
    /^[A-Za-z0-9+/]{512}$/.test(data.envelope), "Check the private machine login.");
  await store.run("UPDATE hosted_login_requests SET envelope=? WHERE job=? AND challenge=? AND envelope IS NULL AND expires>?",
    data.envelope, result.id, row.challenge, now());
}
