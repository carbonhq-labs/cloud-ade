import { skillLibrary } from "./skillLibrary.mjs";
import { transfer } from "./threadTransfer.mjs";
import { modelSettings } from "./modelSettings.mjs";
import { codexFile, optionalLogins, readLogin } from "./hostedLogins.mjs";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { connections } from "./connections.mjs";
import { field, now, Refusal, requireThat } from "./plans.mjs";
import { projectConfig, validateVariables } from "./projectConfig.mjs";
import { verifyProvider } from "./proxy.mjs";
import { location } from "./recipes.mjs";
import { recordActivity } from "./settings.mjs";
import { read } from "./service.mjs";
import { deployment } from "./splitDeployment.mjs";
import { hash, secret } from "./store.mjs";

async function eligible({ store, verify }, { workspace, member, session, expires, modelAccess }, lock = false) {
  const w = await store.access(workspace, member, !modelAccess, lock);
  await verify(w, member);
  requireThat(expires > now() && await store.one(`SELECT id FROM session WHERE id=? AND "userId"=? AND "expiresAt">now()`,
    session, member), "Sign in again to finish setup.", 401);
  return w;
}

export async function setupTicket(app, workspace, member, session, modelAccess = false) {
  const { store } = app;
  return store.atomic(async () => {
    const expires = now() + 120;
    await eligible(app, { workspace, member, session, expires, modelAccess }, true);
    await store.run("DELETE FROM split_setup_tickets WHERE expires<=?", now());
    const { count } = modelAccess
      ? await store.one("SELECT count(*) AS count FROM split_setup_tickets WHERE workspace=? AND member=? AND digest LIKE 'models:%'", workspace, member)
      : await store.one("SELECT count(*) AS count FROM split_setup_tickets WHERE workspace=? AND digest NOT LIKE 'models:%'", workspace);
    requireThat(Number(count) < (modelAccess ? 80 : 10), "Wait a moment before trying setup again.", 429);
    const ticket = secret();
    await store.run("INSERT INTO split_setup_tickets(digest,workspace,member,session,expires) VALUES(?,?,?,?,?)",
      modelAccess ? "models:" + hash(ticket) : hash(ticket), workspace, member, session, expires);
    return { ticket };
  });
}

async function checkRepository(send, key, repo, branch) {
  async function get(path) {
    const res = await send(`https://api.github.com/repos/${repo}${path}`, {
      headers: { authorization: "Bearer " + key, "user-agent": "Carbon", accept: "application/vnd.github+json" },
      redirect: "error", signal: AbortSignal.timeout(10000),
    });
    requireThat(res.ok, "Check the repository, branch and GitHub read access.", 409);
    return res.json();
  }
  const info = await get("");
  requireThat(info?.full_name?.toLowerCase() === repo.toLowerCase() && !info.disabled, "Check the GitHub repository.", 409);
  const name = branch || info.default_branch;
  requireThat(name, "Choose a pushed branch.", 409);
  location(repo, name);
  const ref = await get("/branches/" + encodeURIComponent(name));
  requireThat(ref?.name === name && /^[a-f0-9]{40}$/.test(ref.commit?.sha), "Check the GitHub branch.", 409);
  return name;
}

export async function setupService(config, send = fetch) {
  requireThat(config.profile === "boat" && config.role === "setup", "Use the private setup login.", 503);
  const app = await deployment(config);
  const { store } = app;
  const models = await connections(store, config.encryptionSecret);
  const personal = projectConfig(store, config.encryptionSecret);
  async function commit(grant, digest, apply) {
    return store.atomic(async () => {
      await eligible(app, grant, true);
      requireThat(await store.one(`SELECT digest FROM split_setup_tickets WHERE digest=? AND used AND expires>? FOR UPDATE`,
        digest, now()), "Setup expired. Try again.", 403);
      return apply();
    });
  }

  async function connect(grant, digest, data) {
    const { member, workspace } = grant;
    const { connection, previous, value } = data;
    // A sign-in switched off here can still be taken off by its owner.
    requireThat(value === null || connection !== "claude_subscription" || config.claudeSubscriptions === true,
      "Claude subscription setup is unavailable.", 403);
    requireThat(value === null || !optionalLogins.includes(connection) || config.agentLogins?.includes(connection),
      "This sign-in is unavailable on Carbon Cloud.", 403);
    requireThat(data.owner === member && data.workspace === workspace, "Check the Cloud account.", 403);
    requireThat(Object.keys(data).every(key => ["connection","owner","workspace","previous","value"].includes(key)) &&
      ["github","chatgpt","claude_subscription",...optionalLogins].includes(connection) &&
      (previous === null || (typeof previous === "string" && /^[a-f0-9]{24}$/.test(previous))) &&
      (value !== null || previous), "Check the connection.");
    let file;
    if (value !== null) {
      if (connection === "github") {
        requireThat(typeof value === "string" && /^[!-~]{16,512}$/.test(value) && !value.startsWith("sk-"), "Check GitHub sign-in.");
        await verifyProvider("github", value, send);
        file = value;
      } else if (optionalLogins.includes(connection)) {
        file = readLogin(connection, value);
        requireThat(file, "Check this sign-in.");
        if (connection === "pi_keys") {
          for (const [provider, key] of Object.entries(JSON.parse(file))) await verifyProvider(provider, key, send)
            .catch(error => { throw new Refusal(400, `${{ anthropic: "Anthropic", openai: "OpenAI", xai: "xAI" }[provider]} key saved in pi: ${error.message}`); });
        }
      } else file = connection === "chatgpt" ? codexFile(value) : value;
    }
    return commit(grant, digest, async () => {
      if (previous) {
        await store.one("SELECT set_config('carbon.setup_ticket', ?, true)", digest);
        const result = await store.run("DELETE FROM provider_connections WHERE owner=? AND provider=? AND nonce=?",
          member, connection, Buffer.from(previous, "hex"));
        requireThat(result.changes, "Refresh your connections.", 409);
      }
      return { version: file ? await models.save(member, connection, file, undefined, true) : null };
    });
  }

  async function provision(ticket, data) {
    const modelAccess = !!data?.models;
    const digest = modelAccess ? "models:" + hash(ticket) : hash(ticket);
    const grant = await store.one(`UPDATE split_setup_tickets SET used=true WHERE digest=? AND NOT used AND expires>?
      RETURNING workspace,member,session,expires`, digest, now());
    requireThat(grant, "Setup expired. Try again.", 403);
    grant.modelAccess = modelAccess;
    const w = await eligible(app, grant);
    if (modelAccess) {
      if (data.models.op === "skills") {
        requireThat(data.models.owner === grant.member && data.models.workspace === grant.workspace, "Check the Cloud account.", 403);
        const library = skillLibrary(store, config.encryptionSecret, grant.workspace, grant.member);
        return commit(grant, digest, () => library.desktop(data.models.request));
      }
      if (data.models.op === "threads") return transfer(store, config.encryptionSecret, w, grant.member, data.models);
      const operate = current => modelSettings(store, config.encryptionSecret, current, grant.member, data.models);
      if (data.models.op === "check") return operate(w);
      return commit(grant, digest, async () => {
        const result = await operate(w);
        if (data.models.op === "save" && data.models.scope === "organization") {
          await recordActivity(store, "modelConnection", grant.member, { workspace: w.id, provider: data.models.draft.provider });
        }
        return result;
      });
    }
    const { member, workspace } = grant;
    if (data?.connection) return connect(grant, digest, data);
    requireThat(data && typeof data === "object" && !Array.isArray(data) &&
      Object.keys(data).every(k => ["repo","branch","github","anthropic","initialize","variables","useAccounts"].includes(k)), "Check setup details.");
    const repo = field(data.repo, "repository", 180);
    const { branch = "", initialize = "", variables = {} } = data;
    location(repo, branch);
    validateVariables(variables);
    requireThat(typeof initialize === "string" && initialize.length <= 16384 && !initialize.includes("\0"), "Check the setup command.");
    const versions = await models.versions(member);
    const keys = {};
    const accounts = data.useAccounts === true;
    if (accounts) requireThat(versions.github && data.anthropic === undefined && data.github === undefined,
      "Connect GitHub on your Mac first.", 409);
    const required = accounts ? ["github"] : ["github","anthropic"];
    for (const provider of required) {
      requireThat(!versions[provider] || data[provider] === undefined, "Refresh to use your existing connection.", 409);
      const key = versions[provider] ? await models.read(member, provider, versions[provider]) : data[provider];
      requireThat(typeof key === "string" && /^[!-~]{16,512}$/.test(key) &&
        (provider === "github" ? !key.startsWith("sk-ant-") : key.startsWith("sk-ant-api-")), `Check the ${provider} connection.`);
      keys[provider] = key;
    }
    const setup = [repo, branch, initialize, ...Object.keys(variables), ...Object.values(variables)];
    requireThat(!Object.values(keys).some(key => setup.some(value => value.includes(key))), "Keep provider credentials out of setup.");
    const selected = await checkRepository(send, keys.github, repo, branch);
    requireThat(!Object.values(keys).some(key => selected.includes(key)), "Keep provider credentials out of the branch name.");
    if (!accounts) await verifyProvider("anthropic", keys.anthropic, send);
    return commit(grant, digest, async () => {
      const projects = await store.all("SELECT repo FROM projects WHERE workspace=? AND creator=?", workspace, member);
      requireThat(projects.length < 100, "Project limit reached.", 409);
      requireThat(!projects.some(p => p.repo.toLowerCase() === repo.toLowerCase()), "This repository is already connected.", 409);
      const current = await models.versions(member);
      for (const provider of required) {
        requireThat(current[provider] === versions[provider], "Your connections changed. Refresh and try again.", 409);
        if (!current[provider]) await models.save(member, provider, keys[provider], undefined, true);
      }
      const id = randomUUID();
      await store.run("INSERT INTO projects VALUES(?,?,?,?,'private')", id, workspace, member, repo);
      await store.run("INSERT INTO project_details VALUES(?,?,?,'small','',0,?)", id, repo, selected, now());
      await personal.save(id, member, { variables, servers: [], setup: initialize, startup: "", snapshots: false,
        version: randomUUID(), environment: randomUUID() }, true);
      await recordActivity(store, "project", member, { workspace }, { id });
      return { id };
    });
  }
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/json");
    res.setHeader("X-Content-Type-Options", "nosniff");
    try {
      const origin = req.headers.origin;
      if (origin) {
        requireThat(["tauri://localhost","http://tauri.localhost","https://tauri.localhost",config.url].includes(origin),
          "Unknown origin.", 403);
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
        res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
      }
      const skills = req.url === "/skills";
      requireThat(skills || req.url === "/provision", "Unknown route.", 404);
      if (req.method === "OPTIONS") return res.writeHead(204).end();
      requireThat(req.method === "POST" && /^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? ""), "Send JSON.");
      const match = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization ?? "");
      requireThat(match, "Request a setup ticket.", 401);
      const data = JSON.parse((await read(req, (skills ? 16 : 3) << 20)).toString("utf8"));
      requireThat(skills === (data?.models?.op === "skills"), "Unknown route.", 404);
      const result = await provision(match[1], data);
      res.end(JSON.stringify(result));
    } catch (error) {
      const known = error instanceof Refusal;
      res.writeHead(known ? error.status : 503);
      res.end(JSON.stringify({ message: known ? error.message : "Couldn’t verify project setup. Try again." }));
    }
  });
  return { server, async close() {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await app.close();
  } };
}
