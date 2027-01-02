import { requireThat } from "./plans.mjs";
import { hash } from "./store.mjs";
import { optionalLogins } from "./hostedLogins.mjs";
import { spaceTables } from "./spaces.mjs";

const quote = value => `"${value.replaceAll('"', '""')}"`;
export const login = (name, role) => `carbon_${name.replaceAll("-", "_")}_${role}`;

const common = {
  select: "cloud_mode split_manifest workspaces split_entitlements",
  insert: "workspace_log",
};
const tasks = "split_runtime members member_limits projects project_details project_copies grants machines usage task_events dispatch_lock dispatch_jobs split_chats";
const board = "boards board_channels board_posts board_reads board_reactions";
const library = spaceTables.join(" ");
const policies = {
  api: {
    select: `${common.select} ${tasks} ${board} ${library} shared_items issue_details appearance wallpapers workspace_log workspace_log_subjects local_activity user session account api_keys member_details task_labels issue_sources
      sharing_defaults invites invite_targets workflow git_defaults workspace_instructions workspace_profile workspace_domains domain_joins transcripts task_notices task_follows split_onboarding_codes split_checkout_tickets`,
    insert: `${common.insert} ${board} ${library} shared_items issue_details appearance wallpapers local_activity user session account api_keys members member_details domain_joins dispatch_audit split_onboarding_codes split_checkout_tickets`,
    update: "session local_activity appearance boards board_channels board_posts board_reads space_state space_items space_files space_garbage",
    delete: "shared_items board_channels board_reactions space_items space_versions space_favorites space_files space_garbage wallpapers session api_keys split_onboarding_codes split_checkout_tickets",
    columns: {
      select: { provider_connections: "owner provider nonce", project_recipes: "project version" },
      insert: { workspaces: "id name owner", dispatch_jobs: "id workspace member issuer request action digest position created deadline payload" },
      update: { dispatch_lock: "position", api_keys: "lastUsed", workspaces: "split_guard", members: "split_guard",
        split_onboarding_codes: "digest", shared_items: "title body state assignee revision updated", issue_details: "labels" },
    },
    sequences: "workspaces_rowid_seq board_posts_id_seq shared_items_rowid_seq",
  },
  worker: {
    select: `${common.select} ${tasks} provider_connections project_recipes project_config machine_leases machine_setup
      pending_prompts api_pins api_writes task_follows task_cursors workspace_instructions`,
    insert: `${common.insert} workspace_log_subjects machines usage project_config machine_leases machine_setup pending_prompts api_pins api_writes split_chats
      task_events task_follows task_cursors task_notices dispatch_audit`,
    update: "split_runtime machines machine_leases machine_setup pending_prompts task_cursors split_chats",
    delete: `machine_leases machine_setup pending_prompts api_pins api_writes task_events task_follows task_cursors
      task_labels grants project_config machine_jobs task_delivery`,
    columns: {
      select: { user: "id name emailVerified", session: "id userId expiresAt", api_keys: "id workspace member project scopes policy expires lastUsed",
        artifacts: "machine revision", task_labels: "resource", machine_jobs: "machine", task_delivery: "machine" },
      update: { workspaces: "split_guard", members: "split_guard", dispatch_lock: "split_guard", api_keys: "lastUsed",
        dispatch_jobs: "attempts state lease leaseUntil status task finished payload", usage: "end", api_writes: "accepted",
        project_config: "data", artifacts: "machine shared revision" },
    },
    sequences: "usage_id_seq task_events_id_seq",
  },
  billing: {
    select: `${common.select} split_billing_retries split_deleted_customers split_checkout_tickets members`,
    insert: `${common.insert} split_entitlements split_billing_receipts split_billing_retries split_deleted_customers`,
    update: "split_entitlements",
    delete: "split_entitlements split_billing_retries",
    columns: { select: { user: "id emailVerified" },
      update: { workspaces: "customer subscription plan period expires checkout", split_checkout_tickets: "digest" } },
  },
};

const words = value => value?.trim().split(/\s+/) ?? [];

const monitor = { columns: { select: {
  cloud_mode: "id mode", split_manifest: "id version binding policies", split_runtime: "id heartbeat expires",
  dispatch_jobs: "state created deadline leaseUntil", pending_prompts: "state created",
  machines: "id workspace state provider size weight deadline created", machine_leases: "machine period heartbeat extending",
  usage: "id machine workspace period started end weight", workspaces: "id plan period expires",
  split_billing_retries: "due", split_entitlements: "verified",
} } };

function monitorPolicy(delivery) {
  if (!delivery) return monitor;
  const policy = structuredClone(monitor);
  policy.columns.select.split_manifest += " preview_domain";
  policy.columns.select.split_entitlements += " workspace";
  policy.columns.select.task_delivery = "held due";
  return policy;
}

const setup = {
  select: `${common.select} members projects provider_connections split_setup_tickets workspace_models workspace_threads`,
  insert: "workspace_log workspace_log_subjects projects project_details project_config provider_connections workspace_models workspace_threads",
  update: "workspace_models workspace_threads",
  delete: "provider_connections workspace_threads",
  columns: {
    select: { user: "id emailVerified", session: "id userId expiresAt", member_details: "workspace member role" },
    update: { workspaces: "split_guard", members: "split_guard", split_setup_tickets: "used" },
  },
};

function runtimePolicies(hosted, workflows, delivery) {
  if (!hosted) return policies;
  const { api, worker } = structuredClone(policies);
  for (const op of ["select","insert","delete"]) api[op] += " split_setup_tickets";
  api.insert += " invites invite_targets";
  api.delete += " invites members member_details";
  api.columns.update.member_details = "role";
  for (const op of ["insert","update","delete"]) api[op] += " member_limits";
  api.select += " hosted_login_requests hosted_machine_logins";
  worker.select += " hosted_machine_logins workspace_models";
  for (const op of ["select","insert","update","delete"]) worker[op] += " workspace_threads";
  api.columns.select.workspace_models = "workspace member scope version catalog";
  worker.insert += " hosted_machine_logins";
  for (const op of ["select","insert","update"]) worker[op] += " agent_tokens";
  api.columns.update.hosted_login_requests = "envelope";
  for (const op of ["select","insert","delete"]) worker[op] += " hosted_login_requests";
  if (workflows) {
    api.select += " workflow_results schedule_projects schedule_approvals";
    Object.assign(api.columns.select, {
      review_rounds: "project pr started state",
      review_findings: "project pr updated",
      schedules: "id workspace creator runner atom size harness provider cap state",
      schedule_policies: "schedule config approval signing generation",
      schedule_runs: "id schedule started finished state machine",
      schedule_events: "id schedule delivery",
    });
    Object.assign(api.columns.insert, {
      schedule_runs: "id schedule started finished state",
      schedule_events: "id schedule delivery source context received ready attempt reason",
    });
    api.columns.update.schedules = "split_guard";
    // Settings need no machine, so the API saves them even while the worker is off.
    for (const op of ["insert","update"]) api[op] += " workspace_instructions workspace_profile sharing_defaults workflow git_defaults workspace_domains";
    api.insert += " workspace_log_subjects";
    api.delete += " sharing_defaults workspace_domains";
    api.columns.update.workspaces += " name";
    api.columns.update.project_details = "instructions updated";
    api.sequences += " schedule_runs_rowid_seq";
    for (const op of ["select","insert"]) worker[op] += " review_people";
    worker.columns.update.review_people = "own login connection";
    const runs = " schedules schedule_runs schedule_events schedule_approvals schedule_policies review_settings review_rounds review_findings review_rules review_guides";
    worker.select += runs + " schedule_projects workflow_results";
    worker.insert += runs + " schedule_projects workflow_results";
    worker.update += " review_settings review_rounds review_findings review_rules review_guides workspace_instructions workspace_profile sharing_defaults workflow git_defaults workspace_domains";
    worker.insert += " workspace_instructions workspace_profile sharing_defaults workflow git_defaults workspace_domains";
    worker.select += " workspace_profile sharing_defaults workflow git_defaults workspace_domains";
    worker.delete += " sharing_defaults workspace_domains";
    worker.columns.update.workspaces += " name";
    worker.columns.update.project_details = "instructions updated";
    Object.assign(worker.columns.update, {
      schedules: "state due", schedule_policies: "approval signing generation", schedule_approvals: "version",
      schedule_runs: "machine state started finished", schedule_events: "context approval reason attempt deferrals ready",
    });
    worker.delete += " workflow_results review_rules";
    worker.columns.insert = { dispatch_jobs: api.columns.insert.dispatch_jobs };
    worker.columns.update.dispatch_lock += " position";
    worker.sequences += " schedules_rowid_seq schedule_runs_rowid_seq";
  }
  if (delivery) {
    api.select += " hosted_holds";
    api.columns.select.task_delivery = "machine pr status held";
    api.columns.select.hosted_handoffs = "machine recipient grant_id";
    api.columns.select.hosted_work = "job machine grant_id";
    api.delete += " hosted_handoffs";
    api.insert += " hosted_holds";
    worker.columns.select.user += " email";
    worker.select += " hosted_handoffs hosted_work task_delivery port_previews hosted_preview_grants hosted_holds";
    worker.insert += " hosted_handoffs hosted_work task_delivery port_previews hosted_preview_grants";
    worker.columns.update.task_delivery = "pr head status due held revision data";
    worker.delete += " port_previews hosted_preview_grants hosted_holds";
  }
  return { ...policies, api, worker, setup };
}

export async function grantMonitor(store, deployment) {
  const { db } = await store.one("SELECT current_database() AS db");
  const { version } = await store.one("SELECT version FROM split_manifest WHERE id=1");
  await store.atomic(() => grantRole(store, db, login(deployment, "monitor"), monitorPolicy(version === 7)));
}

async function policyDigest(store) {
  const rows = await store.all(`SELECT tablename,policyname,permissive,roles::text,cmd,qual,with_check
    FROM pg_policies WHERE schemaname='public' AND tablename IN ('grants','api_writes','project_config','provider_connections','members','member_details')
    ORDER BY tablename,policyname`);
  return hash(JSON.stringify(rows));
}

async function checkLogin(store, name) {
  const role = await store.one(`SELECT rolcanlogin AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication
      OR rolbypassrls OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member=r.oid)
      OR has_schema_privilege(r.oid,'public','CREATE')
      OR has_database_privilege(r.oid,current_database(),'CREATE,TEMP')) AS restricted
    FROM pg_roles r WHERE rolname=?`, name);
  requireThat(role?.restricted, "Use a dedicated unprivileged database login.", 503);
}

async function grantRole(store, db, name, policy) {
  await checkLogin(store, name);
  const to = quote(name);
  await store.run(`GRANT CONNECT ON DATABASE ${quote(db)} TO ${to}`);
  await store.run(`GRANT USAGE ON SCHEMA public TO ${to}`);
  for (const op of ["select", "insert", "update", "delete"]) {
    const tables = words(policy[op]).map(quote);
    if (tables.length) await store.run(`GRANT ${op} ON ${tables.join(",")} TO ${to}`);
    for (const [table, columns] of Object.entries(policy.columns[op] ?? {})) {
      await store.run(`GRANT ${op} (${words(columns).map(quote).join(",")}) ON ${quote(table)} TO ${to}`);
    }
  }
  if (policy.sequences) await store.run(`GRANT USAGE ON SEQUENCE ${words(policy.sequences).join(",")} TO ${to}`);
}

export async function installRoles(store, deployment, hosted = false, workflows = false, delivery = false) {
  const { db } = await store.one("SELECT current_database() AS db");
  await store.atomic(async () => {
    await store.run(`REVOKE ALL ON DATABASE ${quote(db)} FROM PUBLIC`);
    await store.run("REVOKE CREATE ON SCHEMA public FROM PUBLIC");
    for (const table of ["workspaces", "members", "dispatch_lock"]) {
      await store.run(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS split_guard BOOLEAN CHECK (split_guard IS NULL)`);
    }
    for (const [role, policy] of Object.entries(runtimePolicies(hosted, workflows, delivery))) {
      await grantRole(store, db, login(deployment, role), policy);
    }
    const worker = quote(login(deployment, "worker"));
    for (const [table, condition] of Object.entries({
      project_config: "EXISTS (SELECT 1 FROM machines WHERE ':task:' || id=member AND machines.project=project_config.project)",
      grants: "false",
      api_writes: "accepted=0",
    })) {
      await store.run(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
      await store.run(`DROP POLICY IF EXISTS split_read ON ${table}`);
      await store.run(`CREATE POLICY split_read ON ${table} FOR SELECT USING (true)`);
      await store.run(`DROP POLICY IF EXISTS split_delete ON ${table}`);
      await store.run(`CREATE POLICY split_delete ON ${table} FOR DELETE TO ${worker} USING (${condition})`);
      if (table === "grants") continue;
      await store.run(`DROP POLICY IF EXISTS split_add ON ${table}`);
      await store.run(`CREATE POLICY split_add ON ${table} FOR INSERT TO ${worker} WITH CHECK (${condition})`);
      await store.run(`DROP POLICY IF EXISTS split_change ON ${table}`);
      await store.run(`CREATE POLICY split_change ON ${table} FOR UPDATE TO ${worker} USING (${condition})
        WITH CHECK (${table === "api_writes" ? "accepted=1" : condition})`);
    }
    if (hosted) {
      const api = quote(login(deployment, "api"));
      for (const [table, column] of [["members", '"user"'], ["member_details", "member"]]) {
        const nonOwner = `EXISTS (SELECT 1 FROM workspaces w WHERE w.id=${table}.workspace AND w.owner<>${table}.${column})`;
        await store.run(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
        for (const op of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
          await store.run(`DROP POLICY IF EXISTS split_${op} ON ${table}`);
          // All roles that lock membership rows need UPDATE visibility, but only on the inert split_guard column.
          const condition = op === "DELETE" || (op === "UPDATE" && table === "member_details") ? nonOwner : "true";
          const clause = op === "INSERT" ? "WITH CHECK" : "USING";
          await store.run(`CREATE POLICY split_${op} ON ${table} FOR ${op} TO ${["DELETE","INSERT"].includes(op) ? api : "PUBLIC"}
            ${clause} (${condition})`);
        }
      }
      const setupRole = quote(login(deployment, "setup"));
      await store.run("ALTER TABLE provider_connections ENABLE ROW LEVEL SECURITY");
      for (const policy of ["split_read", "setup_add", "setup_remove"]) {
        await store.run(`DROP POLICY IF EXISTS ${policy} ON provider_connections`);
      }
      await store.run("CREATE POLICY split_read ON provider_connections FOR SELECT USING (true)");
      await store.run(`CREATE POLICY setup_add ON provider_connections FOR INSERT TO ${setupRole} WITH CHECK (true)`);
      await store.run(`CREATE POLICY setup_remove ON provider_connections FOR DELETE TO ${setupRole}
        USING (provider IN (${["chatgpt","github","claude_subscription",...optionalLogins].map(name => `'${name}'`).join(",")}) AND EXISTS (SELECT 1 FROM split_setup_tickets t
          WHERE t.digest=current_setting('carbon.setup_ticket',true) AND t.used AND t.member=provider_connections.owner
            AND t.expires>extract(epoch FROM now())))`);
      await store.run("DROP POLICY IF EXISTS setup_add ON project_config");
      await store.run(`CREATE POLICY setup_add ON project_config FOR INSERT TO ${quote(login(deployment, "setup"))}
        WITH CHECK (EXISTS (SELECT 1 FROM projects p WHERE p.id=project_config.project AND p.creator=project_config.member
          AND p.audience='private'))`);
    }
    await store.run("ALTER TABLE split_manifest ADD COLUMN IF NOT EXISTS policies TEXT");
    await store.run("UPDATE split_manifest SET policies=? WHERE id=1", await policyDigest(store));
  });
}

export async function verifyRole(store, { deployment, role, profile, organizationId, workflows, delivery }) {
  const policy = role === "monitor" ? monitorPolicy(delivery) : runtimePolicies(profile === "boat" && !!organizationId, workflows, delivery)[role];
  const name = login(deployment, role);
  if (["migrate","status","erase"].includes(role)) {
    const db = await store.one(`SELECT 1 FROM pg_database WHERE datname=current_database() AND NOT datistemplate
      AND datname!='postgres' AND pg_get_userbyid(datdba)=session_user AND session_user=current_user
      AND current_schemas(false)=ARRAY['public']::name[]`);
    requireThat(db, "Use the owner of a dedicated Postgres database.", 503);
    return;
  }
  const identity = await store.one(`SELECT current_user=session_user AND current_user=? AND
    current_schemas(false)=ARRAY['public']::name[] AS matches`, name);
  requireThat(policy && identity.matches, "Database role mismatch.", 503);
  await checkLogin(store, name);
  const grants = await store.all(`SELECT c.relname AS relation,a.attname AS col,p.op,
      CASE WHEN p.op IN ('delete','truncate','trigger') THEN has_table_privilege(c.oid,p.op)
      ELSE has_column_privilege(c.oid,a.attnum,p.op) END AS granted
    FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid
    CROSS JOIN unnest(ARRAY['select','insert','update','references','delete','truncate','trigger']) AS p(op)
    WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','v','p','f','m')
      AND a.attnum>0 AND NOT a.attisdropped`);
  for (const { relation, col, op, granted } of grants) {
    const expected = words(policy[op]).includes(relation) || words(policy.columns[op]?.[relation]).includes(col);
    requireThat(granted === expected, "Unexpected database privileges.", 503);
  }
  const sequences = await store.all(`SELECT relname, has_sequence_privilege(oid,'USAGE') AS usable,
    has_sequence_privilege(oid,'SELECT,UPDATE') AS elevated FROM pg_class
    WHERE relnamespace='public'::regnamespace AND relkind='S'`);
  for (const { relname, usable, elevated } of sequences) {
    requireThat(!elevated && usable === words(policy.sequences).includes(relname), "Unexpected sequence privileges.", 503);
  }
  const { count } = await store.one(`SELECT COUNT(*) AS count FROM pg_class WHERE relnamespace='public'::regnamespace
    AND relname IN ('project_config','grants','api_writes') AND relrowsecurity`);
  requireThat(Number(count) === 3, "Missing row security.", 503);
  if (profile === "boat" && organizationId) requireThat(Number((await store.one(`SELECT COUNT(*) AS count FROM pg_class
    WHERE relnamespace='public'::regnamespace AND relname IN ('members','member_details') AND relrowsecurity`)).count) === 2,
    "Missing membership security.", 503);
  if (role === "setup") requireThat(await store.one(`SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace
    AND relname='provider_connections' AND relrowsecurity`), "Missing connection security.", 503);
  const manifest = await store.one("SELECT policies FROM split_manifest WHERE id=1");
  requireThat(manifest?.policies === await policyDigest(store), "Unexpected row security policies.", 503);
}
