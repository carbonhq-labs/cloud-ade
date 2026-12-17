import dns from "node:dns";
import { randomBytes, randomUUID } from "node:crypto";
import { field, now, requireThat } from "./plans.mjs";

// A domain verified once by one workspace can't be verified by another: the partial index makes that hold under races.
export const domainSchema = `
  CREATE TABLE IF NOT EXISTS workspace_domains(
    workspace TEXT NOT NULL REFERENCES workspaces ON DELETE CASCADE, domain TEXT NOT NULL, token TEXT NOT NULL,
    created INTEGER NOT NULL, verified INTEGER, checked INTEGER, missing INTEGER, PRIMARY KEY(workspace,domain)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS verified_domain ON workspace_domains(domain) WHERE verified IS NOT NULL;
  -- A row closes domain join for one person in one workspace: they joined through it, or were removed or left.
  CREATE TABLE IF NOT EXISTS domain_joins(
    workspace TEXT NOT NULL REFERENCES workspaces ON DELETE CASCADE, member TEXT NOT NULL REFERENCES "user" ON DELETE CASCADE,
    joined INTEGER NOT NULL, PRIMARY KEY(workspace,member)
  );`;

const DAY = 86400;
export const GRACE = 7 * DAY;
const PENDING_EVERY = 15 * 60;
const LIMIT = 20;
const HOST = "_carbon-verification.";
const PREFIX = "carbon-domain-verification=";
const shape = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

/// The TXT record that proves a workspace owns `domain`.
export const domainRecord = (domain, token) => ({ host: HOST + domain, type: "TXT", value: PREFIX + token });

function domainName(value) {
  const domain = field(value, "domain", 260).toLowerCase().replace(/^@/, "").replace(/\.$/, "");
  requireThat(shape.test(domain), "Enter a domain such as example.com.");
  return domain;
}

// Node's default resolver retries for most of a minute; a lookup here runs in the worker's maintenance pass.
const resolver = new dns.promises.Resolver({ timeout: 2000, tries: 1 });
const lookup = host => resolver.resolveTxt(host);

/// Whether the record is published: `true`, `false`, or `null` when DNS couldn't answer either way.
export async function hasRecord(domain, token, resolveTxt = lookup) {
  try {
    const records = await resolveTxt(HOST + domain);
    // A long TXT value arrives split into 255-byte strings; the record is their concatenation.
    return records.some(chunks => chunks.join("") === PREFIX + token);
  } catch (error) {
    return ["ENOTFOUND", "ENODATA", "NXDOMAIN"].includes(error.code) ? false : null;
  }
}

async function manager(store, w, uid) {
  requireThat(w.owner === uid || await store.admin(w.id, uid), "Only the owner and admins can manage domains.", 403);
}

const log = (store, workspace, actor, action) =>
  store.run("INSERT INTO workspace_log VALUES(?,?,?,?,?)", randomUUID(), workspace, actor, action, now());

function view(row) {
  return { domain: row.domain, ...domainRecord(row.domain, row.token), created: row.created,
    verified: row.verified ?? null, checked: row.checked ?? null, missing: row.missing ?? null };
}

/// A workspace's domains with their DNS records, for its owner and admins.
export async function domainList(store, workspace) {
  return (await store.all("SELECT * FROM workspace_domains WHERE workspace=? ORDER BY created,domain", workspace)).map(view);
}

/// Looks up a `domainVerify`'s record ahead of the caller's transaction, so DNS never runs under the workspace lock.
export async function domainLookup(store, workspace, data, resolveTxt) {
  const row = await store.one("SELECT token FROM workspace_domains WHERE workspace=? AND domain=?", workspace, domainName(data.domain));
  return row && { token: row.token, found: await hasRecord(domainName(data.domain), row.token, resolveTxt) };
}

const conflict = error => error?.code === "23505" || /UNIQUE constraint/.test(error?.message ?? "");

/// Dispatches `domainAdd`, `domainVerify` and `domainRemove` for one workspace. `looked` is a `domainLookup` taken earlier.
export async function domains(store, w, uid, action, data, resolveTxt, looked) {
  await manager(store, w, uid);
  const domain = domainName(data.domain);
  if (action === "domainAdd") {
    const { count } = await store.one("SELECT COUNT(*) AS count FROM workspace_domains WHERE workspace=?", w.id);
    requireThat(Number(count) < LIMIT, `Add up to ${LIMIT} domains.`, 409);
    requireThat(!await store.one("SELECT 1 FROM workspace_domains WHERE workspace=? AND domain=?", w.id, domain),
      `${domain} is already on this list.`, 409);
    try {
      await store.run("INSERT INTO workspace_domains(workspace,domain,token,created) VALUES(?,?,?,?)",
        w.id, domain, randomBytes(16).toString("hex"), now());
    } catch (error) {
      requireThat(!conflict(error), `${domain} is already on this list.`, 409);
      throw error;
    }
    await log(store, w.id, uid, "Added a domain");
    return view(await store.one("SELECT * FROM workspace_domains WHERE workspace=? AND domain=?", w.id, domain));
  }
  const row = await store.one("SELECT * FROM workspace_domains WHERE workspace=? AND domain=?", w.id, domain);
  requireThat(row, "Refresh your domains.", 404);
  if (action === "domainRemove") {
    await store.run("DELETE FROM workspace_domains WHERE workspace=? AND domain=?", w.id, domain);
    await log(store, w.id, uid, "Removed a domain");
    return {};
  }
  requireThat(action === "domainVerify", "Unknown domain action.");
  const found = looked?.token === row.token ? looked.found : await hasRecord(domain, row.token, resolveTxt);
  requireThat(found !== null, "DNS didn’t answer. Try again in a minute.", 503);
  requireThat(found, `No matching TXT record at ${HOST + domain} yet. DNS changes can take a few minutes.`, 409);
  await claim(store, row, now());
  await log(store, w.id, uid, "Verified a domain");
  return view(await store.one("SELECT * FROM workspace_domains WHERE workspace=? AND domain=?", w.id, domain));
}

async function claim(store, row, at) {
  requireThat(!await store.one("SELECT 1 FROM workspace_domains WHERE domain=? AND workspace!=? AND verified IS NOT NULL",
    row.domain, row.workspace), `Another organization already verified ${row.domain}.`, 409);
  try {
    await store.run(`UPDATE workspace_domains SET verified=COALESCE(verified,?),checked=?,missing=NULL
      WHERE workspace=? AND domain=?`, at, at, row.workspace, row.domain);
  } catch (error) {
    // Two organizations verifying at once: the index lets one through and the other lands here.
    requireThat(!conflict(error), `Another organization already verified ${row.domain}.`, 409);
    throw error;
  }
}

/// Rechecks domains that are due: verified ones daily, dropping verification after `GRACE` without the record, and
/// pending ones every 15 minutes for their first `GRACE`, verifying them once the record appears. Lookups run a few at a
/// time and stop after `budget` ms, since this shares the worker's maintenance pass; what's left waits for the next one.
export async function recheckDomains(store, resolveTxt, at = now(), budget = 15000) {
  const due = await store.all(`SELECT * FROM workspace_domains WHERE
    (verified IS NOT NULL AND COALESCE(checked,0)<=?) OR (verified IS NULL AND created>? AND COALESCE(checked,0)<=?)
    ORDER BY COALESCE(checked,0) LIMIT 50`, at - DAY, at - GRACE, at - PENDING_EVERY);
  const stop = Date.now() + budget;
  let done = 0;
  for (let i = 0; i < due.length && Date.now() < stop; i += 8) {
    const batch = due.slice(i, i + 8);
    const found = await Promise.all(batch.map(row => hasRecord(row.domain, row.token, resolveTxt)));
    for (const [n, row] of batch.entries()) {
      try { await recheck(store, row, found[n], at); }
      catch (error) {
        if (error.status !== 409) throw error;
        await mark(store, row, at, null);
      }
      done++;
    }
  }
  return done;
}

async function recheck(store, row, found, at) {
  await store.atomic(async () => {
    const current = await store.one("SELECT * FROM workspace_domains WHERE workspace=? AND domain=? AND token=?" + store.lock,
      row.workspace, row.domain, row.token);
    if (!current) return;
    if (found && current.verified == null) {
      await claim(store, current, at);
      return log(store, current.workspace, "", "Verified a domain");
    }
    if (found) return mark(store, current, at, null);
    // Unanswered lookups never count toward the grace period; only a definite "no record" does.
    const missing = found === false && current.verified != null ? current.missing ?? at : current.missing;
    if (current.verified != null && missing != null && at - missing >= GRACE) {
      // `missing` stays set, which is how the page tells a lapsed domain from one never verified.
      await store.run(`UPDATE workspace_domains SET verified=NULL,checked=? WHERE workspace=? AND domain=?`,
        at, current.workspace, current.domain);
      return log(store, current.workspace, "", "Domain verification lapsed");
    }
    await mark(store, current, at, missing ?? null);
  });
}

const mark = (store, row, at, missing) => store.run("UPDATE workspace_domains SET checked=?,missing=? WHERE workspace=? AND domain=?",
  at, missing, row.workspace, row.domain);

/// Adds a user with a verified email to every paid workspace that verified their email's domain, once per workspace,
/// so someone removed or who left is never added back. Never throws: a failure here must not cost the user their overview.
export async function joinByDomain(store, user) {
  try { return await joinOnce(store, user); }
  catch (error) { console.error("Domain join failed", error); return []; }
}

async function joinOnce(store, user) {
  if (!(user.emailVerified === true || user.emailVerified === 1) || typeof user.email !== "string") return [];
  // Only a password account's email was verified by Carbon. GitHub and Google keep calling an address verified long after
  // its owner left the company, so a provider's flag would let a former employee join.
  if (!await store.one(`SELECT 1 FROM account WHERE "userId"=? AND "providerId"='credential'`, user.id)) return [];
  const domain = user.email.toLowerCase().slice(user.email.lastIndexOf("@") + 1);
  if (!domain) return [];
  const candidates = await store.all(`SELECT w.id,w.plan,w.expires FROM workspace_domains d JOIN workspaces w ON w.id=d.workspace
    WHERE d.domain=? AND d.verified IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM members m WHERE m.workspace=w.id AND m."user"=?)
      AND NOT EXISTS (SELECT 1 FROM domain_joins j WHERE j.workspace=w.id AND j.member=?)`, domain, user.id, user.id);
  const joined = [];
  for (const w of candidates.filter(w => store.active(w))) {
    const added = await store.atomic(async () => {
      if (!await store.one("SELECT 1 FROM workspaces WHERE id=?" + store.lock, w.id)) return false;
      if (await store.one(`SELECT 1 FROM members WHERE workspace=? AND "user"=?`, w.id, user.id)) return false;
      if (await store.one("SELECT 1 FROM domain_joins WHERE workspace=? AND member=?", w.id, user.id)) return false;
      await store.run(`INSERT INTO members(workspace,"user") VALUES(?,?)`, w.id, user.id);
      await store.run("INSERT INTO member_details VALUES(?,?,'member',?)", w.id, user.id, now());
      await store.run("INSERT INTO domain_joins VALUES(?,?,?)", w.id, user.id, now());
      await log(store, w.id, user.id, "Joined through a verified domain");
      return true;
    });
    if (added) joined.push(w.id);
  }
  return joined;
}
