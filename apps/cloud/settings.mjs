import { randomUUID } from "node:crypto";
import { now, field, requireThat, sizes, canRun } from "./plans.mjs";

export const instructionSchema = `
  CREATE TABLE IF NOT EXISTS workspace_instructions(
    workspace TEXT PRIMARY KEY REFERENCES workspaces ON DELETE CASCADE, text TEXT NOT NULL, updated INTEGER NOT NULL
  );`;

/// One row per workspace that changed its logo, private work or default machine size; no row reads as none, on and none.
export const profileSchema = `
  CREATE TABLE IF NOT EXISTS workspace_profile(
    workspace TEXT PRIMARY KEY REFERENCES workspaces ON DELETE CASCADE, logo TEXT, private_work INTEGER NOT NULL, machine_size TEXT
  );`;

/// Adds the default machine size to a table made before it existed.
export async function installProfile({ exec, postgres, db }) {
  if (postgres) await exec("ALTER TABLE workspace_profile ADD COLUMN IF NOT EXISTS machine_size TEXT");
  else if (!db.prepare("PRAGMA table_info(workspace_profile)").all().some(c => c.name === "machine_size")) {
    db.exec("ALTER TABLE workspace_profile ADD COLUMN machine_size TEXT");
  }
}

export const gitDefaultsSchema = `
  CREATE TABLE IF NOT EXISTS git_defaults(
    workspace TEXT PRIMARY KEY REFERENCES workspaces ON DELETE CASCADE, settings TEXT NOT NULL
  );`;

export const subjectSchema = `
  CREATE TABLE IF NOT EXISTS workspace_log_subjects(
    event TEXT PRIMARY KEY REFERENCES workspace_log ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('project','model')), subject TEXT NOT NULL
  );`;

export const settingsSchema = instructionSchema + profileSchema + gitDefaultsSchema + `
  CREATE TABLE IF NOT EXISTS member_details(
    workspace TEXT REFERENCES workspaces ON DELETE CASCADE, member TEXT NOT NULL, role TEXT NOT NULL, joined INTEGER,
    PRIMARY KEY(workspace,member)
  );
  CREATE TABLE IF NOT EXISTS invite_targets(
    token TEXT PRIMARY KEY REFERENCES invites ON DELETE CASCADE, email TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS workspace_log(
    id TEXT PRIMARY KEY, workspace TEXT REFERENCES workspaces ON DELETE CASCADE, actor TEXT NOT NULL, action TEXT NOT NULL, created INTEGER NOT NULL
  );
  ${subjectSchema}
  CREATE INDEX IF NOT EXISTS workspace_events ON workspace_log(workspace, created);
  CREATE TABLE IF NOT EXISTS project_copies(
    project TEXT PRIMARY KEY REFERENCES projects ON DELETE CASCADE, count INTEGER NOT NULL, updated TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS project_details(
    project TEXT PRIMARY KEY REFERENCES projects ON DELETE CASCADE, name TEXT NOT NULL, branch TEXT, size TEXT,
    instructions TEXT NOT NULL, archived INTEGER NOT NULL, updated INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS workflow(
    workspace TEXT PRIMARY KEY REFERENCES workspaces ON DELETE CASCADE, prefix TEXT NOT NULL, states TEXT NOT NULL, labels TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS issue_details(
    workspace TEXT REFERENCES workspaces ON DELETE CASCADE, issue TEXT PRIMARY KEY, number INTEGER NOT NULL, labels TEXT NOT NULL,
    UNIQUE(workspace,number)
  );`;

export const initialWorkflow = { prefix: "ISS", states: ["Open", "In progress", "Done"], labels: [] };
export async function workflow(store, workspace) {
  const row = await store.one("SELECT * FROM workflow WHERE workspace=?", workspace);
  return row ? { prefix: row.prefix, states: JSON.parse(row.states), labels: JSON.parse(row.labels) } : initialWorkflow;
}

// What members' pull requests inherit unless they override it in their own settings.
export const initialGitDefaults = {
  pull: "ready", openLink: true, human: true, ci: true, conflict: true, conflictMaxDays: 3, bots: false, botList: [],
};
const BOT = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;

/// A stored row read leniently: a field this build cannot read falls back alone.
function gitDefaultsFrom(saved) {
  const d = initialGitDefaults;
  const bool = (v, fallback) => typeof v === "boolean" ? v : fallback;
  return {
    pull: saved?.pull === "draft" || saved?.pull === "ready" ? saved.pull : d.pull,
    openLink: bool(saved?.openLink, d.openLink), human: bool(saved?.human, d.human), ci: bool(saved?.ci, d.ci),
    conflict: bool(saved?.conflict, d.conflict), bots: bool(saved?.bots, d.bots),
    conflictMaxDays: Number.isInteger(saved?.conflictMaxDays) && saved.conflictMaxDays >= 1 && saved.conflictMaxDays <= 30
      ? saved.conflictMaxDays : d.conflictMaxDays,
    botList: Array.isArray(saved?.botList) ? saved.botList.filter(b => typeof b === "string" && BOT.test(b)) : d.botList,
  };
}

/// `saved` is false until an admin saves: members' prompts follow only defaults someone chose.
export async function gitDefaults(store, workspace) {
  const row = await store.one("SELECT settings FROM git_defaults WHERE workspace=?", workspace);
  if (!row) return { ...initialGitDefaults, saved: false };
  try { return { ...gitDefaultsFrom(JSON.parse(row.settings)), saved: true }; } catch { return { ...initialGitDefaults, saved: false }; }
}

export async function setGitDefaults(store, w, data) {
  requireThat(w.admin, "Only workspace admins can change Git defaults.", 403);
  const input = data.settings;
  requireThat(input && typeof input === "object", "Choose Git defaults.");
  requireThat(["ready", "draft"].includes(input.pull), "Choose how pull requests open.");
  for (const key of ["openLink", "human", "ci", "conflict", "bots"]) requireThat(typeof input[key] === "boolean", "Choose React or Ignore.");
  requireThat(Number.isInteger(input.conflictMaxDays) && input.conflictMaxDays >= 1 && input.conflictMaxDays <= 30,
    "Use 1 to 30 days.");
  requireThat(Array.isArray(input.botList) && input.botList.length <= 50, "List up to 50 bots.");
  const botList = [...new Set(input.botList.map(b => typeof b === "string" ? b.trim().toLowerCase().replace(/\[bot\]$/, "") : ""))];
  requireThat(botList.every(b => BOT.test(b)), "Use GitHub bot names, like coderabbitai.");
  const settings = gitDefaultsFrom({ ...input, botList });
  await store.run("INSERT INTO git_defaults VALUES(?,?) ON CONFLICT(workspace) DO UPDATE SET settings=excluded.settings",
    w.id, JSON.stringify(settings));
  return settings;
}

export async function setWorkflow(store, w, data) {
  const prefix = field(data.prefix, "issue prefix", 8).toUpperCase();
  requireThat(/^[A-Z]+$/.test(prefix), "Use up to eight letters.");
  function list(input) {
    requireThat(Array.isArray(input) && input.length <= 50, "Choose up to 50 entries.");
    const values = input.map(v => field(v, "name", 40));
    requireThat(new Set(values.map(v => v.toLowerCase())).size === values.length, "Use distinct names.");
    return values;
  }
  const states = list(data.states);
  const labels = list(data.labels);
  requireThat(states.length >= 2, "Include at least two states.");
  await store.atomic(async () => {
    await store.access(w.id, w.owner, true, true);
    for (const row of await store.all("SELECT DISTINCT state FROM shared_items WHERE workspace=? AND kind='issue'", w.id)) {
      requireThat(states.includes(row.state), "Move issues out of “" + row.state + "” before removing that state.", 409);
    }
    for (const row of await store.all("SELECT labels FROM issue_details WHERE workspace=?", w.id)) {
      requireThat(JSON.parse(row.labels).every(v => labels.includes(v)), "Remove this label from issues first.", 409);
    }
    await store.run(`INSERT INTO workflow VALUES(?,?,?,?) ON CONFLICT(workspace) DO UPDATE SET
      states=excluded.states,labels=excluded.labels,prefix=excluded.prefix`, w.id, prefix, JSON.stringify(states), JSON.stringify(labels));
  });
}

/// The workspace's logo, whether private work is allowed and its default machine size, as the overview and the sharing checks read them.
export async function profile(store, workspace) {
  const row = await store.one("SELECT logo,private_work,machine_size FROM workspace_profile WHERE workspace=?", workspace);
  return { logo: row?.logo ?? null, privateWork: row ? !!row.private_work : true, machineSize: row?.machine_size ?? null };
}

// The app rasterizes every upload to a small PNG, JPEG or WebP first, so SVG and its scripts never reach a viewer.
const logoPattern = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
export const logoLimit = 48 * 1024;

/// Owner-only workspace settings: name, logo, issue prefix, private work, default machine size and the workspace's sharing default.
/// `mySharing` is every member's own. Each field is optional, so one row of the page saves without the others.
export async function setOrganization(store, w, uid, data) {
  requireThat(w.owner === uid || ["name", "logo", "prefix", "privateWork", "machineSize", "sharing"].every(key => data[key] === undefined),
    "Only the owner can change organization settings.", 403);
  if (data.name !== undefined) await store.run("UPDATE workspaces SET name=? WHERE id=?", field(data.name, "workspace name"), w.id);
  if (["logo", "privateWork", "machineSize"].some(key => data[key] !== undefined)) {
    const old = await profile(store, w.id);
    const logo = data.logo === undefined ? old.logo : data.logo;
    requireThat(logo === null || (typeof logo === "string" && logo.length <= logoLimit && logoPattern.test(logo)),
      "Use a PNG, JPEG or WebP image under 48 KB.");
    requireThat(data.privateWork === undefined || typeof data.privateWork === "boolean", "Choose whether private work is allowed.");
    const privateWork = data.privateWork ?? old.privateWork;
    const size = data.machineSize === undefined ? old.machineSize : data.machineSize;
    requireThat(data.machineSize == null || sizes.some(s => s.id === size && canRun(w.plan, s)), "Choose a machine size your plan includes.");
    const { changes } = await store.run("UPDATE workspace_profile SET logo=?,private_work=?,machine_size=? WHERE workspace=?",
      logo, Number(privateWork), size, w.id);
    if (!Number(changes)) await store.run("INSERT INTO workspace_profile(workspace,logo,private_work,machine_size) VALUES(?,?,?,?)",
      w.id, logo, Number(privateWork), size);
  }
  if (data.prefix !== undefined) {
    // Not through setWorkflow: the prefix moves no issue between states, and hosted Cloud has no shared_items to check.
    const prefix = data.prefix === "" ? initialWorkflow.prefix : field(data.prefix, "issue prefix", 8).toUpperCase();
    requireThat(/^[A-Z]{1,8}$/.test(prefix), "Use up to eight letters.");
    const { changes } = await store.run("UPDATE workflow SET prefix=? WHERE workspace=?", prefix, w.id);
    if (!Number(changes)) await store.run("INSERT INTO workflow VALUES(?,?,?,?)", w.id, prefix,
      JSON.stringify(initialWorkflow.states), JSON.stringify(initialWorkflow.labels));
  }
  for (const [key, member] of [["sharing", ""], ["mySharing", uid]]) {
    const audience = data[key];
    if (audience === undefined) continue;
    if (member && audience === "inherit") {
      await store.run("DELETE FROM sharing_defaults WHERE workspace=? AND member=?", w.id, member);
      continue;
    }
    requireThat(["private", "workspace"].includes(audience), "Choose a sharing default.");
    const { changes } = await store.run("UPDATE sharing_defaults SET audience=? WHERE workspace=? AND member=?", audience, w.id, member);
    if (!Number(changes)) await store.run("INSERT INTO sharing_defaults VALUES(?,?,?)", w.id, member, audience);
  }
}

export async function projectSettings(store, w, uid, data, catalog) {
  const id = field(data.id, "project");
  const p = await store.one("SELECT * FROM projects WHERE workspace=? AND id=?", w.id, id);
  requireThat(p?.creator === uid, "Only the project creator can change these settings.", 403);
  const old = await store.one("SELECT * FROM project_details WHERE project=?", id);
  if (data.archived === true) {
    requireThat(!await store.one("SELECT 1 FROM machines WHERE project=? AND state NOT IN ('stopped','deleted')", id), "Stop this project’s machines first.", 409);
  }
  const name = field(data.name ?? old?.name ?? p.repo, "project name", 180);
  const branch = data.branch === undefined ? old?.branch ?? null : data.branch ? field(data.branch, "branch", 200) : null;
  if (old && branch !== old.branch) requireThat(!await store.one("SELECT 1 FROM project_recipes WHERE project=?", id),
    "Change the branch in project setup.", 409);
  requireThat(!branch || (/^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(branch) && !branch.includes("..")), "Choose a branch name.");
  const size = data.size === undefined ? old?.size ?? null : data.size || null;
  requireThat(!data.size || (catalog.sizes ?? sizes).some(s => s.id === size && canRun(w.plan, s)), "Choose an available machine size.");
  const instructions = data.instructions ?? old?.instructions ?? "";
  requireThat(typeof instructions === "string" && instructions.length <= 8000 && !instructions.includes("\0"), "Use up to 8,000 characters for instructions.");
  const archived = data.archived === undefined ? old?.archived ?? 0 : Number(data.archived === true);
  await store.run(`INSERT INTO project_details VALUES(?,?,?,?,?,?,?) ON CONFLICT(project) DO UPDATE SET
    name=excluded.name,branch=excluded.branch,size=excluded.size,instructions=excluded.instructions,archived=excluded.archived,updated=excluded.updated`,
    id, name, branch, size, instructions, archived, now());
}

const instructionLimit = 8000;
function instructionText(value) {
  requireThat(typeof value === "string" && value.length <= instructionLimit && !value.includes("\0"),
    "Use up to 8,000 characters for instructions.");
  return value;
}

/// Writes the workspace's own instructions, or one project's when `data.project` is set. Owners and admins write
/// both; a project's creator writes that project's too, as `projectSettings` always let them.
export async function setInstructions(store, w, uid, data) {
  const text = instructionText(data.text);
  const manager = w.owner === uid || await store.admin(w.id, uid);
  if (data.project === undefined) {
    requireThat(manager, "Only the owner and admins can change workspace instructions.", 403);
    return store.run(`INSERT INTO workspace_instructions VALUES(?,?,?) ON CONFLICT(workspace) DO UPDATE SET
      text=excluded.text,updated=excluded.updated`, w.id, text, now());
  }
  const p = await store.one("SELECT * FROM projects WHERE workspace=? AND id=?", w.id, field(data.project, "project"));
  requireThat(p && (p.creator === uid || manager), "Only the project creator, owner and admins can change these instructions.", 403);
  // Update first: the hosted API may change these two columns of an existing row and nothing else.
  const { changes } = await store.run("UPDATE project_details SET instructions=?,updated=? WHERE project=?", text, now(), p.id);
  if (!Number(changes)) await store.run("INSERT INTO project_details VALUES(?,?,NULL,NULL,?,0,?)", p.id, p.repo, text, now());
}

/// The workspace's and the project's instructions joined, as every new task in that project starts with them.
export async function sharedInstructions(store, workspace, project) {
  const org = await store.one("SELECT text FROM workspace_instructions WHERE workspace=?", workspace);
  const details = project && await store.one("SELECT instructions FROM project_details WHERE project=?", project);
  return [org?.text, details?.instructions].map(text => text?.trim()).filter(Boolean).join("\n\n");
}

export const invitationActivity = "Created an invitation";
const actions = {
  organizationCreated: "Created organization", modelConnection: "Updated model connection",
  previewCreate: "Created a private preview", previewShare: "Changed preview access", previewRevoke: "Revoked a preview",
  handoffCapture: "Captured a task checkpoint", handoffRestore: "Restored a task checkpoint",
  projectBuild: "Requested a setup build", projectSetup: "Changed project setup", taskVariable: "Changed a task variable",
  jobStart: "Requested a supervised job", jobCancel: "Requested job cancellation", keepAwake: "Changed machine keep-awake",
  deliveryPublish: "Published task changes", deliveryMerge: "Merged a task pull request",
  deliveryReply: "Replied to a task review", deliveryHold: "Changed task publishing hold",
  reviewSettings: "Updated automatic reviews", reviewRules: "Changed review rules", invite: invitationActivity, revoke: "Revoked an invitation", join: "Joined the workspace", leave: "Left the workspace",
  remove: "Removed a member", role: "Changed a member role", memberLimit: "Changed a member's Cloud limit", rename: "Renamed the workspace", sharingDefault: "Changed the sharing default",
  organization: "Changed organization settings",
  issueSource: "Changed issue sources", workflow: "Updated issue settings", gitDefaults: "Updated Git defaults", project: "Created a project",
  projectSettings: "Updated project settings", instructions: "Changed instructions", projectFiles: "Changed the uploaded project copy", projectConfig: "Changed project environment", share: "Changed access",
  create: "Started a machine", resume: "Resumed a machine", stop: "Stopped a machine", delete: "Deleted a machine",
  transcriptCreate: "Shared a local task", transcriptDelete: "Stopped sharing a local task",
  scheduleCreate: "Created an automation", scheduleDelete: "Deleted an automation", scheduleEnable: "Enabled an automation",
  scheduleRun: "Requested an automation run", schedulePause: "Paused an automation",
  crewPlan: "Requested a delegation plan", crewStart: "Approved delegated work", crewCancel: "Cancelled a delegated task",
  crewAnswer: "Answered a crew decision", crewReport: "Requested a crew report",
  artifactCreate: "Saved an artifact", artifactReplace: "Saved an artifact version", artifactRestore: "Restored an artifact version",
  artifactShare: "Changed artifact access", artifactDelete: "Deleted an artifact",
  artifactPurge: "Deleted artifacts whose authors lost access",
  apiKeyCreate: "Created an API key", apiKeyRevoke: "Revoked an API key",
  apiTaskCreate: "Started a task through the API", apiTaskReply: "Sent a reply through the API",
};
export async function recordActivity(store, action, actor, data, result) {
  if (!Object.hasOwn(actions, action) || (["projectConfig","projectSetup"].includes(action) && !data.edit)) return;
  let label = actions[action];
  if (action === "reviewRules" && data.add === undefined && data.remove === undefined && data.enable === undefined) return;
  if (action === "reviewSettings" && data.enabled === undefined) {
    const o = data.options ?? {};
    const what = data.finding !== undefined ? "Triaged a review finding" : data.run !== undefined ? "Requested a pull request review" :
      data.own !== undefined ? `Turned ${data.own ? "on" : "off"} reviews of their own pull requests` :
      typeof data.guides === "boolean" ? `Turned ${data.guides ? "on" : "off"} pull request guides` :
      data.options !== undefined ? "Changed " + [o.approve && "auto-approve rules", o.status !== undefined && "the review status check",
        o.forks !== undefined && "fork pull request reviews", o.mode && "the review mode"].filter(Boolean).join(", ") : null;
    if (!what) return;
    label = what;
  }
  const workspace = action === "join" ? result.id : data.workspace;
  const project = action === "project" ? result.id : action === "projectSettings" ? data.id :
    ["reviewSettings", "instructions"].includes(action) ? data.project : null;
  const event = randomUUID();
  await store.atomic(async () => {
    await store.run("INSERT INTO workspace_log VALUES(?,?,?,?,?)", event, workspace, actor, label, now());
    if (project) await store.run("INSERT INTO workspace_log_subjects VALUES(?,'project',?)", event, project);
    if (action === "modelConnection") await store.run("INSERT INTO workspace_log_subjects VALUES(?,'model',?)", event, data.provider);
  });
}

/// Resolve names at read time so revoking access also hides a private project's name in older events.
export async function auditRows(store, w, member) {
  const rows = await store.all(`SELECT l.id,l.actor,l.action,l.created,coalesce(d.name,p.repo) AS project,
      CASE WHEN s.kind='model' THEN s.subject END AS model
    FROM workspace_log l LEFT JOIN workspace_log_subjects s ON s.event=l.id
    LEFT JOIN projects p ON s.kind='project' AND p.id=s.subject AND p.workspace=l.workspace AND
      (p.creator=? OR p.audience='workspace' OR (p.audience='specific' AND EXISTS
        (SELECT 1 FROM grants g WHERE g.resource=p.id AND g."user"=?)))
    LEFT JOIN project_details d ON d.project=p.id
    WHERE l.workspace=? ORDER BY l.created DESC,l.id DESC LIMIT 300`, member, member, w.id);
  const organization = new Set([actions.organizationCreated, actions.rename, actions.organization, actions.workflow, actions.sharingDefault]);
  return rows.map(({ project, model, ...row }) => {
    if (model) return { ...row, subject: model, kind: "model" };
    if (project) return { ...row, subject: project, kind: "project" };
    if (organization.has(row.action)) return { ...row, subject: w.name, kind: "organization" };
    return row;
  });
}

/** Machine time in the current period and, given `since` in Unix seconds, in every period since then. */
export async function usageRows(store, w, uid, since) {
  requireThat(since === undefined || (Number.isSafeInteger(since) && since >= 0), "Check the date range.");
  const rows = await store.all(`SELECT u.started,u."end" AS until,u.weight,u.period,m.size,m.creator,m.kind,u.machine
    FROM usage u JOIN machines m ON m.id=u.machine WHERE u.workspace=? AND (u.period=? OR u."end">?) ORDER BY u.started DESC`,
  w.id, w.period, since ?? null);
  const at = now();
  return rows.filter(r => w.owner === uid || w.admin || r.creator === uid).map(({ until, machine, ...row }) => ({
    ...row, ...row.creator === uid && { machine }, seconds: Math.max(0, Math.min(at, until) - row.started),
  }));
}
