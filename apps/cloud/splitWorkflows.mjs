import { createHmac, hkdfSync } from "node:crypto";
import { automations } from "./automations.mjs";
import { automationQueue } from "./automationQueue.mjs";
import { credential } from "./artifactPolicy.mjs";
import { now, requireThat } from "./plans.mjs";
import { reviews } from "./reviews.mjs";
import { recordActivity, setGitDefaults, setInstructions, setOrganization, setWorkflow } from "./settings.mjs";
import { domainLookup, domains, recheckDomains } from "./domains.mjs";
import { hash } from "./store.mjs";
import { hostedDelivery } from "./splitDelivery.mjs";
import { hostedPreviews } from "./splitPreviews.mjs";
import { teamCommands } from "./splitTeam.mjs";
import { memberLimit, requireTime } from "./memberLimits.mjs";

const commands = new Set(["scheduleList", "scheduleCreate", "scheduleRun", "scheduleEnable", "schedulePause",
  "scheduleDelete", "reviewSettings", "reviewRules"]);
// These need no machine, so the API saves them itself, whether or not the worker runs.
const settings = new Set(["instructions", "organization", "workflow", "gitDefaults", "domainAdd", "domainVerify", "domainRemove"]);
const taskCommands = new Set(["deliveryStatus", "deliveryDiff", "deliveryPublish", "deliveryHold", "deliveryReply", "deliveryMerge",
  "previewList", "previewCreate", "previewOpen", "previewShare", "previewRevoke", "teamGrant", "teamReply", "taskStop", "taskResume", "taskDelete"]);
const delegated = new Set(["teamReply", "previewList", "previewOpen"]);
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const issuer = (workspace, member, session) => "workflow:" + hash(JSON.stringify([workspace, member, session]));
const box = ({ store, workflowSecret }) => automationQueue(store,
  hkdfSync("sha256", workflowSecret, "", "carbon/workflow-results/v1", 32));

function checkCommand(data) {
  requireThat(data && typeof data === "object" && !Array.isArray(data) &&
    !["workspace","session","requestId"].some(k => Object.hasOwn(data, k)), "Check the workflow command.");
  for (const key of ["name","prompt","instructions","testCommand","body"]) {
    if (data[key] != null) requireThat(typeof data[key] === "string" && !credential.test(data[key]),
      "Remove credentials from workflow instructions.");
  }
}

async function signedIn(app, w, member, session) {
  const { verifiedUntil } = await app.verify(w, member);
  const login = await app.store.one(`SELECT "expiresAt" FROM session WHERE id=? AND "userId"=?`, session, member);
  const expires = Math.min(verifiedUntil, Math.floor(new Date(login?.expiresAt).getTime() / 1000));
  requireThat(expires > now(), "Sign in again.", 403);
  return { expires, login: { id: session, expiresAt: login.expiresAt } };
}

/** A task command needs the thread's creator. Every other command changes the workspace, so it needs its owner. */
async function authorize(app, workspace, member, session, action, data) {
  const task = app.team && taskCommands.has(action) ? await app.team.task(workspace, member, data.id, !delegated.has(action), action) : null;
  const w = task ? task.w : await app.store.access(workspace, member, true, true);
  return { w, m: task?.m, grant: task?.m.handoffGrant, ...await signedIn(app, w, member, session) };
}

export async function workflowApi(app, models, catalog, { url, resolveTxt }) {
  const { store, queue, workflowSecret } = app;
  const results = box(app);
  const ingress = await automations({
    ...store,
    async access(...args) {
      const w = await store.access(...args);
      await app.verify(w, args[1]);
      return w;
    },
  }, null, { ...catalog, privateWorkflows: true, automationEvents: true },
  { authSecret: workflowSecret, models, url, ingressOnly: true });

  function reserveHold(workspace, id) {
    return store.one(`SELECT 1 FROM task_delivery WHERE machine=? AND NOT EXISTS (
      SELECT 1 FROM hosted_holds h JOIN dispatch_jobs j ON j.id=h.job
      WHERE h.machine=? AND j.finished IS NULL AND j.position > COALESCE((
        SELECT MAX(q.position) FROM dispatch_jobs q WHERE q.workspace=? AND q.finished IS NULL
        AND q.action='workflow' AND NOT EXISTS (SELECT 1 FROM hosted_holds p WHERE p.job=q.id)
      ),0))`, id, id, workspace);
  }

  async function save(workspace, member, session, action, data) {
    // DNS can take seconds, so it is asked before the transaction, and only for someone allowed to.
    let looked;
    if (action === "domainVerify") {
      await store.atomic(() => authorize(app, workspace, member, session));
      looked = await domainLookup(store, workspace, data, resolveTxt);
    }
    return store.atomic(async () => {
      const { w } = await authorize(app, workspace, member, session);
      const result = action === "instructions" ? await setInstructions(store, w, member, data)
        : action === "organization" ? await setOrganization(store, w, member, data)
        : action === "workflow" ? await setWorkflow(store, w, data)
        // `authorize` admits the owner alone, who is always an admin.
        : action === "gitDefaults" ? await setGitDefaults(store, { ...w, admin: true }, data)
        : await domains(store, w, member, action, data, resolveTxt, looked);
      await recordActivity(store, action, member, { ...data, workspace }, result);
      return result ?? {};
    });
  }

  async function request(route, member, session, body) {
    const { workspace, requestId, action, data, ...extra } = body;
    requireThat(typeof requestId === "string" && uuid.test(requestId) && !Object.keys(extra).length, "Check the workflow request.");
    if (route === "submit" && settings.has(action)) {
      checkCommand(data);
      return { action: "workflow", state: "succeeded", status: 200, requestId, result: await save(workspace, member, session, action, data) };
    }
    return store.atomic(async () => {
      const identity = { workspace, member, requestId, keyId: issuer(workspace, member, session) };
      let receipt;
      if (route === "submit") {
        requireThat(commands.has(action) || (app.team && taskCommands.has(action)), "Check the workflow command.");
        checkCommand(data);
        const { w, m, expires, grant } = await authorize(app, workspace, member, session, action, data);
        if (action === "taskResume" && !await queue.known(identity)) requireTime(w, await memberLimit(store, w, m.creator), m.weight);
        const hold = action === "deliveryHold" && data.hold === true;
        receipt = await queue.enqueue({ ...identity, expires, action: "workflow", workflow: { session, action, data, grant } },
          hold ? () => reserveHold(workspace, data.id) : undefined);
        if (action === "teamGrant" && receipt.state === "queued") {
          requireThat(Number.isSafeInteger(data.accessRevision) && await store.one(`SELECT 1 FROM machines m
            WHERE m.id=? AND m.handoff_revision=? AND NOT EXISTS (SELECT 1 FROM hosted_handoffs WHERE machine=m.id)`,
            data.id, data.accessRevision), "Refresh the task before sharing.", 409);
        }
        if (hold && receipt.state === "queued") {
          await store.run("INSERT INTO hosted_holds VALUES(?,?) ON CONFLICT DO NOTHING", receipt.id, data.id);
        }
      } else {
        const guest = app.team && !await store.one("SELECT 1 FROM workspaces WHERE id=? AND owner=?", workspace, member);
        if (!guest) await authorize(app, workspace, member, session);
        receipt = await queue.lookup(identity);
        if (guest) {
          const work = await store.one("SELECT machine,grant_id FROM hosted_work WHERE job=?", receipt.id);
          // Only the command's own sender reaches its receipt, so their own thread needs no more than membership.
          // The thread itself may be gone by now.
          if (work && work.grant_id === null) await signedIn(app, await store.access(workspace, member), member, session);
          else if (work) {
            const { grant } = await authorize(app, workspace, member, session, "teamReply", { id: work.machine });
            requireThat(grant && grant === work.grant_id, "Handoff changed.", 403);
          } else requireThat(receipt.state !== "succeeded", "Task unavailable.", 403);
        }
      }
      if (receipt.state !== "succeeded") return receipt;
      const row = await store.one("SELECT payload FROM workflow_results WHERE job=? AND expires>?", receipt.id, now());
      requireThat(row, "This result expired. Refresh the workflow history.", 410);
      return { ...receipt, result: JSON.parse(results.open(receipt.id, row.payload)) };
    });
  }
  return { request, receive: ingress.receive };
}

export async function workerWorkflows(app, store, fleet, models, catalog, config, github, { guard, available }, resources) {
  const { queue, workflowSecret } = app;
  const results = box(app);
  const signature = (action, ref) => createHmac("sha256", config.workerSecret)
    .update(JSON.stringify(["carbon/workflow/v1", action, ref])).digest("hex");
  const enqueue = action => async work => {
    await guard();
    const ref = Object.fromEntries(Object.entries(work).sort(([a], [b]) => a.localeCompare(b)));
    const { workspace, member } = ref;
    const requestId = signature(action, ref);
    const result = await queue.enqueue({ workspace, member, action, requestId, keyId: "worker:" + requestId,
      expires: now() + 900, workflow: ref });
    if (["failed","expired"].includes(result.state)) await engines[action].expireQueued(ref);
  };
  const capabilities = { ...catalog, privateWorkflows: true, compute: true, codeReviews: config.codeReviews === true, checkoutReviews: true,
    automationEvents: true };
  const scheduler = await automations(store, fleet, capabilities, {
    models, url: config.url, authSecret: workflowSecret, enqueue: enqueue("automation"),
  });
  const reviewer = reviews(store, fleet, models, capabilities, github, config.encryptionSecret, { enqueue: enqueue("review") });
  const engines = { automation: scheduler, review: reviewer };
  const paused = id => store.one("SELECT 1 FROM hosted_holds WHERE machine=?", id);
  let team, previews, delivery;
  if (app.team) {
    const context = { app, store, fleet, models, config, guard, ...resources };
    team = teamCommands(context);
    previews = hostedPreviews({ ...context, access: team.access });
    if (config.publisher) {
      delivery = hostedDelivery({ ...context, publisher: config.publisher, shared: app.team.shared, paused, available,
        enqueue: enqueue("delivery") });
      engines.delivery = delivery;
    }
  }

  async function needsStart({ action, workflow }) {
    if (action === "delivery" && delivery) {
      return !!await store.one(`SELECT 1 FROM task_delivery d JOIN machines m ON m.id=d.machine
        WHERE m.id=? AND m.state='stopped' AND d.revision=? AND d.due=? AND d.held=0`,
        workflow.id, workflow.revision, workflow.due);
    }
    if (action === "review") return !!await store.one("SELECT 1 FROM review_rounds WHERE id=? AND state='Queued'", workflow.id);
    if (action !== "automation") return false;
    const schedule = await store.one(`SELECT s.state AS schedule,m.state AS atom FROM schedules s
      LEFT JOIN machines m ON m.id=s.atom WHERE s.id=?`, workflow.schedule);
    return schedule?.schedule === "Active" && schedule.atom !== "running";
  }

  async function execute(claim) {
    const { workspace, member, action, requestId, keyId, workflow } = claim.job;
    await guard();
    await queue.validate(claim);
    if (action !== "workflow") {
      requireThat(Object.hasOwn(engines, action) && workflow.workspace === workspace && workflow.member === member &&
        requestId === signature(action, workflow) && keyId === "worker:" + requestId, "Invalid worker job.", 403);
      await engines[action].runQueued(workflow);
      await guard();
      return queue.finish(claim, { status: 200 });
    }
    const { session, action: command, data } = workflow;
    const task = app.team && taskCommands.has(command);
    requireThat((commands.has(command) || task) && keyId === issuer(workspace, member, session), "Invalid command.", 403);
    const input = { ...data, requestId };
    async function check() {
      await guard();
      await queue.validate(claim);
      const scope = await authorize(app, workspace, member, session, command, input);
      requireThat(scope.grant === workflow.grant, "Task access changed.", 403);
      return scope;
    }
    async function finish(result) {
      await check();
      await recordActivity(store, command, member, { ...input, workspace }, result);
      await store.run("INSERT INTO workflow_results VALUES(?,?,?)", claim.id, now() + 900,
        results.seal(claim.id, JSON.stringify(result ?? {})));
      await queue.finish(claim, { status: 200 });
    }
    if (task) {
      const { w, login, grant } = await check();
      const recorded = await store.run(`INSERT INTO hosted_work VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING`,
        claim.id, input.id, grant ?? null, command, now());
      requireThat(recorded.changes, "Outcome unconfirmed. Inspect the task before retrying.", 409);
      let result;
      if (command === "taskDelete") {
        await team.dispatch(command, w, member, input, check);
        // The task is gone, so `finish` could no longer read who may see it.
        return store.atomic(async () => {
          await guard();
          await queue.validate(claim);
          await store.run("INSERT INTO workflow_results VALUES(?,?,?)", claim.id, now() + 900, results.seal(claim.id, "{}"));
          await queue.finish(claim, { status: 200 });
        });
      }
      if (command.startsWith("delivery")) {
        requireThat(delivery, "Publishing disabled.", 403);
        if (await paused(input.id)) {
          await store.run("UPDATE task_delivery SET held=1,revision=revision+1 WHERE machine=? AND held=0", input.id);
          if (command === "deliveryHold" && input.hold === false) {
            await store.run(`DELETE FROM hosted_holds WHERE machine=? AND job IN
              (SELECT id FROM dispatch_jobs WHERE position < (SELECT position FROM dispatch_jobs WHERE id=?))`, input.id, claim.id);
            requireThat(!await paused(input.id), "A newer hold prevents resuming.", 409);
          }
        }
        result = await delivery.dispatch(command, w, { id: member }, input, check);
      } else if (command === "teamGrant" || command.startsWith("preview")) {
        return store.atomic(async () => {
          await check();
          const response = command === "teamGrant" ? await team.dispatch(command, w, member, input, check)
            : await previews.dispatch(command, w, { id: member }, input, login);
          await finish(response);
        });
      } else result = await team.dispatch(command, w, member, input, check);
      return store.atomic(() => finish(result));
    }
    await store.atomic(async () => {
      const { w } = await authorize(app, workspace, member, session);
      const result = command === "reviewSettings" ? await reviewer.dispatch(w, member, input)
        : command === "reviewRules" ? await reviewer.rules(w, member, input)
        : await scheduler.dispatch(command, w, { id: member }, input);
      await finish(result);
    });
  }
  async function recover() {
    await scheduler.recover();
    await reviewer.recover();
  }
  async function maintain(saved) {
    await store.run("DELETE FROM workflow_results WHERE expires<=?", now());
    for (const engine of [scheduler, reviewer]) {
      await guard();
      await engine.complete(saved);
      await guard();
      await engine.provision();
    }
    await delivery?.maintain();
    await guard();
    await recheckDomains(store, config.resolveTxt);
  }
  return { execute, recover, maintain, needsStart, delivery, previewServer: previews?.server };
}
