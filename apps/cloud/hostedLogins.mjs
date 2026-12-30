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

/** What the app calls each personal sign-in when it starts a thread, with the agent and connection it runs on. */
export const signIns = {
  codex: ["codex", "chatgpt"],
  claude_subscription: ["claude_code", "claude_subscription"],
  grok: ["grok", "grok_subscription"],
  pi: ["pi", "pi_keys"],
  pi_grok: ["pi", "grok_subscription"],
  antigravity: ["acp:antigravity-acp", "antigravity"],
  devin: ["acp:devin", "devin"],
};

export function personalAgent(harness, provider) {
  return Object.values(signIns).some(([agent, connection]) => agent === harness && connection === provider);
}

const text = (value, pattern) => typeof value === "string" && pattern.test(value);
const piKeys = { anthropic: /^sk-ant-api[!-~]{8,500}$/, openai: /^sk-(?!ant-)[!-~]{12,500}$/, xai: /^xai-[!-~]{12,500}$/ };

function parse(value) {
  try { return JSON.parse(value); }
  catch { return null; }
}

// Each reader returns the form to store, or null. Values reach a shell or a home folder later, so shapes are strict.
const readers = {
  grok_subscription(value) {
    const login = parse(value);
    return fields(login, ["refresh_token", "client_id", "principal_type", "principal_id"]) &&
      text(login.refresh_token, /^[!-~]{16,4096}$/) && text(login.client_id, /^[a-f0-9-]{36}$/) &&
      ["principal_type", "principal_id"].every(key => login[key] === undefined || text(login[key], /^[\w:-]{1,128}$/))
      ? JSON.stringify(login) : null;
  },
  pi_keys(value) {
    const keys = parse(value);
    return fields(keys, Object.keys(piKeys)) && Object.keys(keys).length > 0 &&
      Object.entries(keys).every(([name, key]) => text(key, piKeys[name])) ? JSON.stringify(keys) : null;
  },
  antigravity(value) {
    const files = parse(value);
    const names = files && typeof files === "object" && !Array.isArray(files) ? Object.keys(files) : [];
    // Two processes refreshing at once can leave a file holding only {"token":null}, which signs nobody in.
    return names.length > 0 && names.length <= 4 && names.some(name => name.startsWith("antigravity-oauth-token")) &&
      names.every(name => /^antigravity-(oauth|unified)[a-z0-9._-]{0,48}$/.test(name) &&
        typeof files[name] === "string" && files[name].length <= 16384 && parse(files[name])?.token !== null &&
        fields(parse(files[name]), Object.keys(parse(files[name]) ?? {}))) ? JSON.stringify(files) : null;
  },
  devin(value) {
    return typeof value === "string" && value.length <= 16384 && !/[^\P{Cc}\n\r\t]/u.test(value) &&
      /^windsurf_api_key\s*=\s*"[^"\n]{8,}"\s*$/m.test(value) ? value : null;
  },
};

/** The sign-ins a deployment has to switch on by name before anybody can save or use them. */
export const optionalLogins = Object.keys(readers);

export function readLogin(connection, value) {
  return Object.hasOwn(readers, connection) ? readers[connection](value) : null;
}

/** Whether what pi has on Cloud covers this model, whose id starts with its provider's. */
export function piServes(connection, value, model) {
  const provider = model.split("/")[0];
  return connection === "grok_subscription" ? provider === "xai" : Object.hasOwn(parse(value) ?? {}, provider);
}

export function enabledLogins(value = "") {
  const names = value.split(",").filter(Boolean);
  requireThat(names.every(name => optionalLogins.includes(name)), "Unknown agent sign-in.", 503);
  return names;
}

export const loginSchema = `CREATE TABLE IF NOT EXISTS hosted_login_requests(
  job TEXT PRIMARY KEY REFERENCES dispatch_jobs ON DELETE CASCADE,
  challenge TEXT NOT NULL, binding TEXT NOT NULL, public_key TEXT NOT NULL, expires INTEGER NOT NULL,
  envelope TEXT
);
CREATE TABLE IF NOT EXISTS hosted_machine_logins(
  machine TEXT PRIMARY KEY REFERENCES machines ON DELETE CASCADE,
  model TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_tokens(
  owner TEXT NOT NULL, provider TEXT NOT NULL, version TEXT NOT NULL, sealed TEXT NOT NULL,
  PRIMARY KEY(owner,provider),
  FOREIGN KEY(owner,provider) REFERENCES provider_connections(owner,provider) ON DELETE CASCADE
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

/** Writes a sign-in into the home folder as its CLI would, `{path: content}`, never through a link. */
export const installFiles = `import json, os, pathlib, sys
os.umask(0o077)
home = pathlib.Path.home()
source = home / sys.argv[1]
try:
    for name, content in json.loads(source.read_text()).items():
        folder = home
        for part in pathlib.PurePosixPath(name).parent.parts:
            folder = folder / part
            if folder.is_symlink():
                raise SystemExit(1)
            folder.mkdir(mode=0o700, exist_ok=True)
        draft = folder / (".carbon-" + os.urandom(8).hex())
        with draft.open("x") as f:
            f.write(content)
        os.replace(draft, home / name)
finally:
    source.unlink(missing_ok=True)`;

/** The files a sign-in needs on its machine, or null where the machine never holds one. */
export function loginFiles(provider, value) {
  if (provider === "devin") return { ".local/share/devin/credentials.toml": value };
  if (provider !== "antigravity") return null;
  return Object.fromEntries(Object.entries(JSON.parse(value)).map(([name, content]) => [".gemini/antigravity-cli/" + name, content]));
}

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
