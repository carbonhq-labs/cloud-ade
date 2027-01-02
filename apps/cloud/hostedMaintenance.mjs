import { isDeepStrictEqual } from "node:util";
import { plans, requireThat } from "./plans.mjs";
import { spaceTables } from "./spaces.mjs";

const cascades = {
  "(event) REFERENCES workspace_log(id)": "workspace_log_subjects",
  '("userId") REFERENCES "user"(id)': "account session",
  '(owner) REFERENCES "user"(id)': "provider_connections",
  '(recipient) REFERENCES "user"(id)': "hosted_handoffs",
  '(member) REFERENCES "user"(id)': "domain_joins",
  '(workspace, member) REFERENCES members(workspace, "user")': "api_keys local_activity split_checkout_tickets split_setup_tickets workspace_models workspace_threads",
  "(workspace) REFERENCES workspaces(id)": `api_writes artifact_requests artifacts dispatch_jobs issue_details
    domain_joins git_defaults issue_sources member_details review_rules schedules split_billing_retries split_entitlements workflow workspace_domains
    workspace_instructions workspace_log workspace_profile`,
  "(project) REFERENCES projects(id)": `api_keys artifacts project_builds project_copies project_details project_recipes
    recipe_sync review_findings review_guides review_rounds review_rules review_settings reviews schedule_projects`,
  "(machine) REFERENCES machines(id)": `api_pins artifacts hosted_handoffs hosted_holds hosted_machine_logins hosted_work machine_jobs machine_leases
    machine_setup pending_handoffs pending_prompts port_previews previous_sessions split_chats task_cursors task_delivery
    task_events task_follows`,
  "(parent) REFERENCES machines(id)": "crew_items crew_requests",
  "(machine, id) REFERENCES machine_jobs(machine, id)": "machine_job_boots",
  "(machine, member) REFERENCES task_follows(machine, member)": "task_notices",
  "(event) REFERENCES task_events(id)": "task_notices",
  "(job) REFERENCES dispatch_jobs(id)": "dispatch_audit hosted_holds hosted_login_requests hosted_work workflow_results",
  "(artifact) REFERENCES artifacts(id)": "artifact_versions",
  "(handoff) REFERENCES hosted_handoffs(grant_id)": "hosted_preview_grants",
  "(preview) REFERENCES port_previews(id)": "hosted_preview_grants",
  "(token) REFERENCES invites(token)": "invite_targets",
  "(schedule) REFERENCES schedules(id)": "schedule_events schedule_policies schedule_projects schedule_runs",
  "(schedule) REFERENCES schedule_projects(schedule)": "schedule_approvals",
  "(id) REFERENCES schedule_runs(id)": "schedule_events",
  "(name) REFERENCES snapshot_cleanup(name)": "snapshot_cleanup_retry",
  "(session) REFERENCES session(id)": "split_setup_tickets",
};
const edges = Object.entries(cascades).flatMap(([key, names]) => names.split(/\s+/).map(table =>
  ({ table, definition: `FOREIGN KEY ${key} ON DELETE CASCADE` })));
const tables = [...new Set([...edges.map(edge => edge.table), ...`cloud_mode dispatch_lock github_receipts grants invites
  login_codes machines members project_config projects sharing_defaults snapshot_cleanup split_billing_receipts
  split_deleted_customers split_manifest split_onboarding_codes split_runtime task_labels transcripts usage user
  verification workspaces`.split(/\s+/)])];

export async function lockHostedTables(store) {
  await store.run("SET LOCAL row_security=off");
  await store.run("SET LOCAL search_path=pg_catalog,public");
  await store.run("SET LOCAL statement_timeout='10s'");
  await store.run(`LOCK TABLE ${tables.map(name => `public."${name}"`).join(",")} IN ACCESS EXCLUSIVE MODE NOWAIT`);
}

export async function verifyDeletionPaths(store) {
  // Older databases can lack any of these groups. Partial upgrades must still fail closed.
  const { reviews, appearance, board, spaces, tokens, limits, issues } = await store.one(`SELECT
    count(*) FILTER (WHERE tablename IN ('review_people','review_statuses'))=2 AS reviews,
    count(*) FILTER (WHERE tablename IN ('appearance','wallpapers'))=2 AS appearance,
    count(*) FILTER (WHERE tablename IN ('boards','board_channels','board_posts','board_reads','board_reactions'))=5 AS board,
    count(*) FILTER (WHERE tablename IN (${spaceTables.map(name => `'${name}'`).join(",")}))=${spaceTables.length} AS spaces,
    count(*) FILTER (WHERE tablename='agent_tokens')=1 AS tokens,
    count(*) FILTER (WHERE tablename='member_limits')=1 AS limits,
    count(*) FILTER (WHERE tablename='shared_items')=1 AS issues
    FROM pg_tables WHERE schemaname='public'`);
  const allowed = [...tables], expected = [...edges];
  if (tokens) {
    await store.run("LOCK TABLE public.agent_tokens IN ACCESS EXCLUSIVE MODE NOWAIT");
    allowed.push("agent_tokens");
    expected.push({ table: "agent_tokens", definition: "FOREIGN KEY (owner, provider) REFERENCES provider_connections(owner, provider) ON DELETE CASCADE" });
  }
  if (limits) {
    await store.run("LOCK TABLE public.member_limits IN ACCESS EXCLUSIVE MODE NOWAIT");
    allowed.push("member_limits");
    expected.push({ table: "member_limits", definition: 'FOREIGN KEY (workspace, member) REFERENCES members(workspace, "user") ON DELETE CASCADE' });
  }
  if (issues) {
    await store.run("LOCK TABLE public.shared_items IN ACCESS EXCLUSIVE MODE NOWAIT");
    allowed.push("shared_items");
    expected.push({ table: "shared_items", definition: "FOREIGN KEY (workspace) REFERENCES workspaces(id) ON DELETE CASCADE" });
  }
  if (reviews) {
    await store.run("LOCK TABLE public.review_people, public.review_statuses IN ACCESS EXCLUSIVE MODE NOWAIT");
    allowed.push("review_people", "review_statuses");
    expected.push({ table: "review_statuses", definition: "FOREIGN KEY (round) REFERENCES review_rounds(id) ON DELETE CASCADE" });
  }
  if (appearance) {
    await store.run("LOCK TABLE public.appearance, public.wallpapers IN ACCESS EXCLUSIVE MODE NOWAIT");
    allowed.push("appearance", "wallpapers");
    expected.push(
      { table: "appearance", definition: 'FOREIGN KEY (owner) REFERENCES "user"(id) ON DELETE CASCADE' },
      { table: "wallpapers", definition: "FOREIGN KEY (owner) REFERENCES appearance(owner) ON DELETE CASCADE" },
    );
  }
  if (board) {
    await store.run(`LOCK TABLE public.boards, public.board_channels, public.board_posts, public.board_reads,
      public.board_reactions IN ACCESS EXCLUSIVE MODE NOWAIT`);
    allowed.push("boards", "board_channels", "board_posts", "board_reads", "board_reactions");
    expected.push(
      { table: "boards", definition: "FOREIGN KEY (workspace) REFERENCES workspaces(id) ON DELETE CASCADE" },
      { table: "board_channels", definition: "FOREIGN KEY (workspace) REFERENCES boards(workspace) ON DELETE CASCADE" },
      { table: "board_posts", definition: "FOREIGN KEY (workspace, channel) REFERENCES board_channels(workspace, path) ON DELETE CASCADE" },
      { table: "board_reads", definition: 'FOREIGN KEY (workspace, member) REFERENCES members(workspace, "user") ON DELETE CASCADE' },
      { table: "board_reactions", definition: "FOREIGN KEY (workspace, post) REFERENCES board_posts(workspace, id) ON DELETE CASCADE" },
    );
  }
  if (spaces) {
    await store.run(`LOCK TABLE ${spaceTables.map(name => `public.${name}`).join(",")} IN ACCESS EXCLUSIVE MODE NOWAIT`);
    allowed.push(...spaceTables);
    expected.push(
      { table: "space_state", definition: "FOREIGN KEY (workspace) REFERENCES workspaces(id) ON DELETE CASCADE" },
      { table: "space_items", definition: "FOREIGN KEY (workspace) REFERENCES space_state(workspace) ON DELETE CASCADE" },
      ...["space_versions", "space_favorites", "space_files"].map(table =>
        ({ table, definition: "FOREIGN KEY (workspace, item) REFERENCES space_items(workspace, id) ON DELETE CASCADE" })),
    );
  }
  requireThat(!await store.one(`SELECT 1 FROM pg_tables WHERE schemaname='public' AND NOT (tablename=ANY(?::text[]))
    UNION ALL SELECT 1 FROM pg_rules WHERE schemaname='public'
    UNION ALL SELECT 1 FROM pg_trigger WHERE (NOT tgisinternal OR tgenabled<>'O') AND tgrelid IN
      (SELECT oid FROM pg_class WHERE relnamespace='public'::regnamespace)
    UNION ALL SELECT 1 FROM pg_constraint WHERE contype='f' AND (NOT convalidated OR connamespace<>'public'::regnamespace)
      AND confrelid IN (SELECT oid FROM pg_class WHERE relnamespace='public'::regnamespace)
    UNION ALL SELECT 1 WHERE current_setting('session_replication_role')<>'origin'`, allowed),
  "Unexpected schema. Revocation or removal would be unsafe.");
  const actual = await store.all(`SELECT t.relname AS "table",pg_get_constraintdef(c.oid) AS definition
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid
    WHERE c.contype='f' AND c.confdeltype NOT IN ('a','r') AND t.relnamespace='public'::regnamespace`);
  requireThat(actual.length === expected.length && isDeepStrictEqual(new Set(actual), new Set(expected)),
    "Unexpected deletion paths. Review before deleting.");
}

export function maintenanceConfig(env, role, extra, message) {
  const products = plans.map(p => `BOAT_${p.id.toUpperCase()}_PRODUCT`);
  const allowed = new Set([
    "SPLIT_PROFILE", "SPLIT_NAME", "SPLIT_DATABASE_URL", "SPLIT_URL", "BOAT_PROOF_PUBLIC_KEY",
    "BOAT_POLAR_ORGANIZATION", "BOAT_WORKFLOWS", "BOAT_DELIVERY", "BOAT_PREVIEW_DOMAIN",
    "DISPATCH_SECRET", "IDENTITY_SECRET", ...products, ...extra,
  ].map(name => "CARBON_" + name));
  for (const name of Object.keys(env)) {
    requireThat(!env[name] || allowed.has(name) ||
      !/^(CARBON_|BOAT_|POLAR_|GITHUB_|GH_|RESEND_|ANTHROPIC_|BETTER_AUTH_|HOG_|POSTHOG_|DATABASE_URL$|PGOPTIONS$|PREVIEW_CODE$|DESKTOP_ORIGIN$)/.test(name),
    message);
  }
  const db = new URL(env.CARBON_SPLIT_DATABASE_URL);
  requireThat(["postgres:", "postgresql:"].includes(db.protocol) && /^\/[a-zA-Z0-9_-]+$/.test(db.pathname) &&
    db.pathname !== "/postgres" && !db.hash && !(db.username && db.searchParams.has("user")) &&
    (db.hostname ? !db.searchParams.has("host") && db.searchParams.get("sslmode") === "verify-full" :
      db.searchParams.get("host")?.startsWith("/")) &&
    [...db.searchParams.keys()].every(k => ["host", "user", "sslmode", "sslrootcert"].includes(k) &&
      db.searchParams.getAll(k).length === 1), "Use a dedicated Postgres socket or direct TLS connection.");
  return {
    role, profile: env.CARBON_SPLIT_PROFILE, deployment: env.CARBON_SPLIT_NAME,
    databaseUrl: env.CARBON_SPLIT_DATABASE_URL, url: env.CARBON_SPLIT_URL,
    proofKeys: { publicKey: env.CARBON_BOAT_PROOF_PUBLIC_KEY }, organizationId: env.CARBON_BOAT_POLAR_ORGANIZATION,
    delivery: env.CARBON_BOAT_DELIVERY === "1", previewDomain: env.CARBON_BOAT_PREVIEW_DOMAIN,
    polar: { products: products.map(key => env[`CARBON_${key}`]) },
    dispatchSecret: env.CARBON_DISPATCH_SECRET, identitySecret: env.CARBON_IDENTITY_SECRET,
  };
}
