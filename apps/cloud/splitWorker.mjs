import { skillLibrary } from "./skillLibrary.mjs";
import { returnWhenIdle } from "./threadTransfer.mjs";
import { modelGateway } from "./modelSettings.mjs";
import { AsyncLocalStorage } from "node:async_hooks";
import { deployment, acquireWorker } from "./splitDeployment.mjs";
import { agents, connections } from "./connections.mjs";
import { projectConfig } from "./projectConfig.mjs";
import { recipes } from "./recipes.mjs";
import { setupBuilds } from "./setupBuilds.mjs";
import { environments } from "./environments.mjs";
import { machines } from "./machines.mjs";
import { taskActivity } from "./taskActivity.mjs";
import { taskApi } from "./taskApi.mjs";
import { now, Refusal, requireThat, sizes } from "./plans.mjs";
import { hash } from "./store.mjs";
import { privateCleanupDriver, privateTaskDriver } from "./boat.mjs";
import { boatWindow, checkTime } from "./boatWindow.mjs";
import { workerWorkflows } from "./splitWorkflows.mjs";

export async function privateWorker(config, driver) {
  requireThat(config.profile !== "boat" && driver?.simulated === true && driver.requiresModel && !driver.disabled,
    "Only simulated compute is enabled.", 503);
  return runWorker(config, () => driver);
}

export async function privateBoatWorker(config, transport) {
  requireThat(config.profile === "boat" && config.approveBoat === config.deployment && config.deployment,
    "Boat needs explicit approval for this deployment.", 503);
  if (config.boatWindow !== undefined) {
    requireThat(config.delivery === true, "Supervised compute needs task delivery.", 503);
    config = { ...config, boatWindow: boatWindow(config.boatWindow, config.deployment) };
  }
  return runWorker(config, (guard, syncSkills) => privateTaskDriver(guard, transport, { ...config, syncSkills }), transport?.renewLogin);
}

export async function cleanupBoatMachine(config, { teamId, workspace, machine, provider, verified, confirm }, boat) {
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  const target = `${config.deployment} ${teamId} ${workspace} ${machine} ${provider}`;
  const reconcile = confirm === `RECONCILE ${target}`;
  requireThat(config.profile === "boat" && config.delivery === true && config.organizationId && config.role === "worker" &&
    !config.publisher && config.approveCleanup === config.deployment && config.deployment &&
    typeof teamId === "string" && /^[a-zA-Z0-9_-]{8,128}$/.test(teamId) &&
    [workspace, machine].every(id => typeof id === "string" && uuid.test(id)) &&
    typeof provider === "string" && /^bx_\w+$/.test(provider) && (reconcile || confirm === `DELETE ${target}`),
  "Approve cleanup for this deployment, workspace, machine and disk.", 403);
  const { store } = await deployment(config);
  let owner, timer, renewing, failed;
  async function checkTarget() {
    const w = await store.one(`SELECT owner FROM workspaces WHERE id=? AND customer IS NOT NULL AND plan IS NULL
      AND subscription IS NULL AND period IS NULL AND expires IS NULL AND checkout IS NULL FOR UPDATE`, workspace);
    requireThat(w && !await store.one("SELECT 1 FROM split_entitlements WHERE workspace=?", workspace),
      "Confirm subscription revocation first.", 409);
    requireThat(verified === `CANCELLATION AND DELETION REQUEST FROM ${w.owner}`,
      "Verify cancellation and the workspace owner's request.", 403);
    requireThat(await store.one("SELECT 1 FROM dispatch_lock WHERE id=1 FOR UPDATE"), "Dispatch unavailable.", 503);
    const m = await store.one(`SELECT session,(SELECT max(id) FROM usage WHERE machine=m.id) AS reservation
      FROM machines m WHERE m.id=? AND m.workspace=? AND m.creator=?
      AND m.kind IN ('task','atom') AND m.audience='private' AND m.provider=? AND m.state='stopped' AND m.deadline IS NULL
      AND NOT EXISTS (SELECT 1 FROM machines WHERE provider=m.provider AND id<>m.id) FOR UPDATE`,
    machine, workspace, w.owner, provider);
    requireThat(m?.reservation, "Check the stopped private machine and unique disk.", 409);
    requireThat(!await store.one(`SELECT 1 FROM dispatch_jobs WHERE workspace=? AND
      (finished IS NULL OR state IN ('queued','claimed') OR lease IS NOT NULL OR "leaseUntil" IS NOT NULL OR payload IS NOT NULL)`,
    workspace), "Drain workspace dispatch first.", 409);
    requireThat(!await store.one(`SELECT 1 FROM machines m WHERE id=? AND (
      NOT EXISTS (SELECT 1 FROM machine_leases WHERE machine=m.id AND reason IS NOT NULL AND extending IS NULL
        AND awake IS NULL AND active_since IS NULL AND working=0 AND waiting=0 AND job=0)
      OR EXISTS (SELECT 1 FROM usage WHERE machine=m.id AND ("end" IS NULL OR "end">? OR started IS NULL
        OR "end"<started OR workspace IS DISTINCT FROM m.workspace OR weight IS DISTINCT FROM m.weight))
      OR EXISTS (SELECT 1 FROM api_writes WHERE machine=m.id AND accepted<>1)
      OR EXISTS (SELECT 1 FROM pending_prompts WHERE machine=m.id)
      OR EXISTS (SELECT 1 FROM machine_jobs WHERE machine=m.id)
      OR EXISTS (SELECT 1 FROM schedule_runs WHERE machine=m.id AND finished IS NULL)
      OR EXISTS (SELECT 1 FROM schedules WHERE atom=m.id)
      OR EXISTS (SELECT 1 FROM review_rounds WHERE machine=m.id)
      OR EXISTS (SELECT 1 FROM task_delivery WHERE machine=m.id)
      OR EXISTS (SELECT 1 FROM port_previews WHERE machine=m.id)
      OR EXISTS (SELECT 1 FROM hosted_handoffs WHERE machine=m.id)
      OR EXISTS (SELECT 1 FROM hosted_holds WHERE machine=m.id)
      OR EXISTS (SELECT 1 FROM grants WHERE resource=m.id))`, machine, now()),
    "Resolve reservations, pending work and external links first.", 409);
    return JSON.stringify(["carbon/stopped-disk/v1", target, w.owner, m.session, m.reservation]);
  }
  async function approved() {
    const source = await checkTarget();
    requireThat(await store.one("SELECT 1 FROM task_events WHERE machine=? AND source=? AND kind='cleanup' AND private=1",
      machine, hash(source)), "No matching approved disk removal.", 409);
  }
  async function guard() {
    requireThat(!failed, "Worker lease renewal failed.", 503);
    await owner.guard();
  }
  const driver = privateCleanupDriver(guard, config, teamId, reconcile, boat);
  const activity = taskActivity(store, driver, true);
  async function finish() {
    await approved();
    const fleet = machines(store, driver, null, environments(store), { authSecret: config.encryptionSecret, workerGuard: guard, activity });
    await fleet.discardStoppedMachine(workspace, machine, provider);
    await owner.renew();
    await owner.release();
  }
  try {
    await store.atomic(async () => {
      const runtime = await store.one(`SELECT owner,expires FROM split_runtime WHERE id=1 AND expires<=?
        AND available_sizes IS NULL FOR UPDATE`, now());
      requireThat(runtime && ((runtime.owner === null && runtime.expires === 0) || reconcile),
        "Shut the worker down cleanly.", 409);
      owner = await acquireWorker(store, true);
      if (reconcile) return finish();
      const source = await checkTarget();
      await driver.verifyStopped(machine, provider);
      await guard();
      await activity.record(machine, "cleanup", { source });
    });
    if (reconcile) return;
    timer = setInterval(() => {
      renewing ??= owner.renew().catch(() => { failed = true; }).finally(() => { renewing = null; });
    }, 10_000);
    await store.atomic(finish);
  } finally {
    clearInterval(timer);
    await renewing;
    try { await owner?.release(); }
    finally { await store.close(); }
  }
}

async function runWorker(config, connect, renewLogin) {
  requireThat(config.role === "worker" && !config.identitySecret && !config.polar?.api && !config.polar?.secret,
    "Keep sign-in and billing credentials off workers.", 503);
  const app = await deployment(config);
  const { store, queue } = app;
  const authSecret = config.encryptionSecret;
  let owner, driver;
  try {
    const hosted = config.profile === "boat" && !!config.organizationId;
    owner = await acquireWorker(store, hosted, {
      supervised: !!config.boatWindow, delivery: config.delivery, limits: () => driver.fleetLimits,
    });
    const lastSync = new Map();
    async function syncSkills(m, rpc) {
      if (!hosted || !(m.project ? ["task", "atom"].includes(m.kind) : m.kind === "atom") || m.audience !== "private") return;
      try {
        // Revoking access cannot undo files a teammate left on the machine.
        const privateMachine = async () => !config.delivery || !!await store.one(
          "SELECT 1 FROM machines WHERE id=? AND handoff_revision=0", m.id);
        if (!await privateMachine()) return;
        const library = skillLibrary(store, authSecret, m.workspace, m.creator);
        await library.machine(m.id, async request => {
          await owner.guard();
          if (request.op !== "list" && !await privateMachine()) throw Error("Task shared");
          const result = await rpc(request);
          if (request.op !== "applyMany" && !await privateMachine()) throw Error("Task shared");
          return result;
        });
        lastSync.set(m.id, now());
      } catch {
        console.error("Could not sync personal skills");
      }
    }
    driver = await connect(owner.guard, syncSkills);
    await owner.guard();
    const dispatch = new AsyncLocalStorage();
    const guarded = {
      ...store,
      async access(workspace, member, ...options) {
        await owner.guard();
        const w = await store.access(workspace, member, ...options);
        const { verifiedUntil } = await app.verify(w, member);
        const current = dispatch.getStore();
        if (current?.claim) await queue.validate(current.claim);
        if (config.profile === "boat") w.verifiedUntil = verifiedUntil;
        return w;
      },
    };
    const models = await connections(store, authSecret, renewLogin, config.agentLogins ?? []);
    if (hosted && !driver.simulated) models.gateway = modelGateway(guarded, authSecret);
    const recipe = recipes(guarded, models, authSecret, driver.github);
    const builds = setupBuilds(guarded, driver, recipe, false);
    const environment = environments(guarded, projectConfig(guarded, authSecret), recipe, builds, driver);
    const activity = taskActivity(guarded, driver, true);
    let workflows;
    const pendingCompletion = app.workflowSecret ? async id => await store.one(`SELECT 1 FROM schedule_runs WHERE machine=? AND finished IS NULL
      UNION ALL SELECT 1 FROM review_rounds WHERE machine=? AND state IN ('Reviewing','Sending','Publishing')`, id, id)
      || await workflows?.delivery?.pending(id) : undefined;
    const pendingStarts = new Set();
    const fleet = machines(guarded, driver, models, environment, { activity, authSecret, builds, workerGuard: owner.guard,
      onReserved: workspace => pendingStarts.delete(workspace),
      checkout: config.publisher ? (...args) => workflows.delivery.checkout(...args) : undefined,
      shared: id => app.team?.shared(id), pendingCompletion, workerCapacity: app.workflowSecret ? owner.capacity : undefined });
    const catalog = { apiAccess: true, modelSettings: !!models.gateway, privateCheckouts: hosted && !driver.simulated, claudeSubscriptions: config.claudeSubscriptions === true, agentLogins: config.agentLogins ?? [], macLogins: config.profile === "boat" && !driver.simulated, agents: driver.simulated ? { claude_code: agents.claude_code } : agents,
      sizes: driver.sizes ?? sizes, local: !!driver.simulated };
    workflows = app.workflowSecret && await workerWorkflows(app, guarded, fleet, models,
      { ...catalog, agents: { claude_code: agents.claude_code } }, config, driver.github, owner, { driver, activity, environment });
    const api = taskApi(store, fleet, models, catalog, authSecret, {
      workflows: !!workflows,
      verify: app.verify, capacity: owner.capacity, chats: app.chats,
      async validate(claim) {
        await owner.guard();
        await queue.validate(claim);
      },
    });
    const running = new Map();
    const failure = Promise.withResolvers();
    let closing, polling, maintaining, renewing;
    function refreshChat(workspace, creator, id) {
      return fleet.exclusive(id, async () => {
        const m = await fleet.access(workspace, creator, id, true);
        if (m.state !== "running" || m.deadline <= Date.now() / 1000 || !(m.kind === "task" || (workflows && m.kind === "atom")) ||
          m.audience !== "private" || (!m.project && m.kind !== "atom")) return;
        const chat = await driver.chat(m);
        const address = m.kind === "task" || !m.project ? await driver.address?.(m).catch(() => {
          console.error("Could not read a machine address");
        }) : undefined;
        await owner.guard();
        await app.chats.save(m, chat, address);
        if (m.kind === "atom") due.set(m.id, chat.wake ?? null);
        if (driver.skillRpc && now() - (lastSync.get(m.id) ?? 0) >= 30) {
          await syncSkills(m, request => driver.skillRpc(m, request));
        }
        if (hosted && !driver.simulated && m.kind === "task") {
          await returnWhenIdle(guarded, authSecret, m, chat, driver.capture)
            .catch(() => console.error("Could not capture the returning thread"));
        }
        return chat;
      });
    }
    async function processClaim(claim) {
      let outcome;
      try {
        if (workflows && claim.job.workflow) {
          const current = { claim: claim.job.action === "workflow" ? null : claim };
          try { return await dispatch.run(current, () => workflows.execute(claim)); }
          finally { current.claim = null; }
        }
        const result = await api.execute(claim);
        outcome = { status: result.deduped ? 200 : claim.job.action === "create" ? 201 : 202, taskId: result.taskId };
      } catch (error) {
        outcome = { status: error instanceof Refusal ? error.status : 503 };
      }
      if (claim.job.desktop && outcome.taskId) {
        await refreshChat(claim.job.workspace, claim.job.member, outcome.taskId)
          .catch(() => console.error("Could not refresh a desktop conversation"));
      }
      await owner.guard();
      await queue.finish(claim, outcome);
    }
    async function needsStart(job) {
      if (config.delivery) {
        if (job.action === "create") return true;
        const resume = job.action === "workflow" && job.workflow.action === "taskResume";
        if (resume || (job.action === "reply" && job.desktop)) {
          const id = resume ? job.workflow.data.id : job.machine;
          const machine = await store.one("SELECT kind,state FROM machines WHERE id=? AND workspace=?", id, job.workspace);
          return machine?.state === "stopped" && (resume || machine.kind === "atom");
        }
      }
      return workflows && workflows.needsStart(job);
    }
    async function poll() {
      while (!closing && running.size < 4) {
        if (config.boatWindow) checkTime(config.boatWindow);
        await owner.guard();
        let launching = false;
        const blocked = new Set();
        const scan = {};
        const claim = await queue.claim(owner.id, async job => {
          if (!await needsStart(job)) return true;
          if (blocked.has(job.workspace)) return false;
          if (!await owner.available(job.workspace, pendingStarts.size, scan)) {
            blocked.add(job.workspace);
            return false;
          }
          launching = true;
          return true;
        });
        if (!claim) break;
        if (launching) pendingStarts.add(claim.job.workspace);
        const work = processClaim(claim).catch(() => console.error("Dispatch result unconfirmed", claim.id))
          .finally(() => {
            pendingStarts.delete(claim.job.workspace);
            running.delete(claim);
          });
        running.set(claim, work);
      }
    }
    async function renew() {
      await owner.renew();
      for (const claim of running.keys()) {
        try { await queue.validate(claim); }
        catch { if (running.has(claim)) console.error("Could not renew dispatch lease", claim.id); }
      }
    }
    async function maintain() {
      await owner.guard();
      await fleet.sweep(false, true);
      await owner.guard();
      await activity.tick();
      if (models.gateway) await store.run("DELETE FROM workspace_threads WHERE expires>0 AND expires<=?", Math.floor(Date.now()/1000));
      const saved = new Map();
      if (app.chats) {
        const tasks = await store.all(`SELECT id,workspace,creator FROM machines WHERE state='running'
          AND audience='private' AND (kind='atom' OR (kind='task' AND project IS NOT NULL))`);
        const updates = await Promise.allSettled(tasks.map(async row => {
          const chat = await refreshChat(row.workspace, row.creator, row.id);
          if (chat) saved.set(row.id, chat);
        }));
        if (updates.some(result => result.status === "rejected")) console.error("Could not refresh a desktop conversation");
      }
      if (workflows) await workflows.maintain(saved);
      if (hosted && workflows) await wakeAtoms();
    }
    // When each sleeping Atom next has a routine to run, read from storage once and kept from then on.
    const due = new Map();
    const waking = new Map();
    /** Starts a sleeping Atom's machine when a routine is due. The machine then runs it by itself. */
    async function wakeAtoms() {
      const rows = await store.all(`SELECT m.* FROM machines m JOIN workspaces w ON w.id=m.workspace AND w.owner=m.creator
        WHERE m.kind='atom' AND m.project IS NULL AND m.audience='private' AND m.state='stopped' AND m.session IS NOT NULL
        AND m.provider IS NOT NULL`);
      for (const m of rows) {
        if (!due.has(m.id)) due.set(m.id, await app.chats.wake(m).catch(() => null));
        const at = due.get(m.id);
        if (closing || at === null || at > now() || waking.has(m.id)) continue;
        if (!await owner.available(m.workspace, pendingStarts.size, {})) continue;
        // A refusal, such as a used-up plan, is tried again later rather than on every pass.
        due.set(m.id, now() + 300);
        pendingStarts.add(m.workspace);
        const check = () => owner.guard();
        const start = guarded.access(m.workspace, m.creator, true)
          .then(w => fleet.apiResume(w, { id: m.creator }, m.id, { admit: check, check, release: async () => {} }))
          .catch(() => console.error("Could not wake an Atom for its routine", m.id))
          .finally(() => { pendingStarts.delete(m.workspace); waking.delete(m.id); });
        waking.set(m.id, start);
      }
    }
    const heartbeat = setInterval(() => {
      renewing ??= renew().catch(() => {
        console.error("Worker lease renewal failed");
        failure.resolve();
      }).finally(() => { renewing = null; });
    }, 10_000);
    let timer, sweep, expiry;
    const tick = () => polling ??= poll().finally(() => { polling = null; });
    async function close() {
      clearInterval(timer);
      clearInterval(sweep);
      clearTimeout(expiry);
      try {
        if (workflows?.previewServer?.listening) {
          const server = workflows.previewServer;
          const closed = new Promise(resolve => server.close(resolve));
          server.closeAllConnections();
          await closed;
        }
        await Promise.allSettled([polling, maintaining]);
        await Promise.allSettled([...running.values(), ...waking.values()]);
        if (await owner.held()) await fleet.sweep(true);
      } finally {
        clearInterval(heartbeat);
        await renewing;
        try { await driver.close?.(); }
        finally {
          try { await owner.release(); }
          finally { await store.close(); }
        }
      }
    }
    try {
      await owner.guard();
      await fleet.sweep(!driver.reconnect);
      await owner.guard();
      if (workflows) await workflows.recover();
      await activity.tick();
      if (models.gateway) await store.run("DELETE FROM workspace_threads WHERE expires>0 AND expires<=?", Math.floor(Date.now()/1000));
      if (hosted) {
        const ids = driver.sizes.filter(s => s.available).map(s => s.id);
        const published = await store.run(`UPDATE split_runtime SET available_sizes=?${config.delivery ? ",publishing=?" : ""}
          WHERE id=1 AND owner=? AND expires>?`, ids, ...config.delivery ? [!!config.publisher] : [], owner.id, now());
        requireThat(published.changes, "Worker lease lost.", 503);
      }
    }
    catch (error) { clearInterval(heartbeat); throw error; }
    if (!config.manual) {
      timer = setInterval(() => tick().catch(() => console.error("Could not claim dispatch work")), 1000);
      sweep = setInterval(() => {
        maintaining ??= maintain().catch(() => console.error("Fleet check failed")).finally(() => { maintaining = null; });
      }, 5000);
    }
    const shutdown = () => closing ??= close();
    const stop = () => shutdown().catch(() => console.error("Worker shutdown failed"));
    if (config.boatWindow) expiry = setTimeout(stop, Math.max(0, config.boatWindow.end * 1000 - Date.now()));
    failure.promise.then(stop);
    return {
      async drain() {
        await tick();
        await Promise.all(running.values());
      },
      maintain, stats: app.stats, close: shutdown, failed: failure.promise, previewServer: workflows?.previewServer,
    };
  } catch (error) {
    await driver?.close?.();
    await owner?.release();
    await store.close();
    throw error;
  }
}
