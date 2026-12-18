import { randomUUID } from "node:crypto";
import { field, now, requireThat } from "./plans.mjs";
import { globMatch, sensitive } from "./reviewPasses.mjs";

export const ruleSchema = `
  CREATE TABLE IF NOT EXISTS review_rules(
    id TEXT PRIMARY KEY, workspace TEXT NOT NULL REFERENCES workspaces ON DELETE CASCADE,
    project TEXT REFERENCES projects ON DELETE CASCADE, kind TEXT NOT NULL, data TEXT NOT NULL,
    enabled INTEGER NOT NULL, author TEXT, created BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS rule_scope ON review_rules(workspace,project);`;

const operators = { label: ["any", "none"], author: ["any", "none"], base: ["any", "none"], head: ["any", "none"], title: ["contains"] };
const legacyKeys = ["base", "authors", "labels", "ignore", "paths", "instructions"];

function values(list, label) {
  requireThat(Array.isArray(list) && list.length >= 1 && list.length <= 20, `Add 1 to 20 ${label}.`);
  const kept = [...new Set(list.map(value => typeof value === "string" ? value.trim() : ""))];
  requireThat(kept.every(value => value && value.length <= 200 && !sensitive(value)), `Check the ${label}.`);
  return kept;
}

/// Validates a rule's body for its kind, so a stored rule always has a shape the matcher understands.
function readBody(kind, data) {
  if (kind === "filter") {
    const { conditions } = data ?? {};
    requireThat(Array.isArray(conditions) && conditions.length >= 1 && conditions.length <= 5, "Add 1 to 5 conditions.");
    return { conditions: conditions.map(c => {
      requireThat(Object.hasOwn(operators, c?.field) && operators[c.field].includes(c.op), "Choose a condition.");
      return { field: c.field, op: c.op, values: values(c.values, "values") };
    }) };
  }
  if (kind === "ignore") return { patterns: values(data?.patterns, "patterns") };
  requireThat(kind === "instruction", "Choose a rule type.");
  const text = field(data?.text, "instruction", 1600);
  requireThat(!sensitive(text), "Remove credentials from the instruction.");
  return { text };
}

function conditionMatches(pr, { field, op, values }) {
  const lower = values.map(value => value.toLowerCase());
  let hit;
  if (field === "label") hit = (pr.labels ?? []).some(label => lower.includes(label.name?.toLowerCase()));
  else if (field === "author") hit = lower.includes(pr.user?.login?.toLowerCase());
  else if (field === "title") hit = lower.some(value => (pr.title ?? "").toLowerCase().includes(value));
  else {
    const ref = field === "base" ? pr.base?.ref : pr.head?.ref;
    hit = typeof ref === "string" && values.some(value => globMatch(value, ref));
  }
  return op === "none" ? !hit : hit;
}

/// A filter rule skips a pull request when every one of its conditions holds.
export function skippedByRules(pr, filters) {
  return filters.some(rule => rule.conditions.every(condition => conditionMatches(pr, condition)));
}

/// Folds the enabled rules that reach a project into the shape a review reads.
export function applied(rules) {
  const on = rules.filter(rule => rule.enabled);
  return {
    filters: on.filter(rule => rule.kind === "filter"),
    paths: on.filter(rule => rule.kind === "ignore").flatMap(rule => rule.patterns),
    instructions: on.filter(rule => rule.kind === "instruction").map(rule => "- " + rule.text).join("\n"),
  };
}

/// Turns the comma-separated filters a project saved before rules existed into rules of its own.
function legacyRules(config) {
  const split = key => (config[key] ?? "").split(",").map(s => s.trim()).filter(Boolean).slice(0, 20);
  const rules = [];
  const filter = (key, condition) => split(key).length && rules.push({ key, kind: "filter", data: { conditions: [{ ...condition, values: split(key) }] } });
  if (config.base?.trim()) rules.push({ key: "base", kind: "filter", data: { conditions: [{ field: "base", op: "none", values: [config.base.trim()] }] } });
  filter("authors", { field: "author", op: "any" });
  filter("labels", { field: "label", op: "any" });
  filter("ignore", { field: "title", op: "contains" });
  const patterns = split("paths").map(prefix => /[*?]/.test(prefix) ? prefix : prefix + "**");
  if (patterns.length) rules.push({ key: "paths", kind: "ignore", data: { patterns } });
  if (config.instructions?.trim()) rules.push({ key: "instructions", kind: "instruction", data: { text: config.instructions.trim().slice(0, 1600) } });
  return rules;
}

export function reviewRules(store) {
  const { one, all, run } = store;
  const shape = row => ({ id: row.id, kind: row.kind, project: row.project ?? null, repo: row.repo ?? null,
    enabled: row.enabled === 1 || row.enabled === true, author: row.authorName ?? null, authorId: row.author ?? null,
    created: Number(row.created), ...JSON.parse(row.data) });

  /// Every rule that reaches a project, workspace-wide ones included, after moving its legacy filters over.
  async function forProject(p, config) {
    if (config && legacyKeys.some(key => typeof config[key] === "string" && config[key].trim())) {
      await store.atomic(async () => {
        for (const [i, { key, kind, data }] of legacyRules(config).entries()) {
          await run(`INSERT INTO review_rules(id,workspace,project,kind,data,enabled,author,created) VALUES(?,?,?,?,?,1,?,?)
            ON CONFLICT(id) DO NOTHING`, `legacy-${p.id}-${i}-${key}`, p.workspace, p.id, kind, JSON.stringify(data), p.creator, now());
        }
        const kept = Object.fromEntries(Object.entries(config).filter(([key]) => !legacyKeys.includes(key)));
        await run("UPDATE review_settings SET config=? WHERE project=?", JSON.stringify(kept), p.id);
      });
      for (const key of legacyKeys) delete config[key];
    }
    const rows = await all(`SELECT * FROM review_rules WHERE workspace=? AND (project IS NULL OR project=?)
      ORDER BY created,id`, p.workspace, p.id);
    return rows.map(shape);
  }

  async function canEdit(w, uid, project, eligible) {
    if (project === null) return w.owner === uid || await store.admin(w.id, uid);
    const p = await one("SELECT * FROM projects WHERE workspace=? AND id=?", w.id, project);
    return !!p && p.creator === uid && !!p.repo && eligible(p);
  }

  /// Lists the rules a member can see, after applying at most one change: add, remove or switch.
  async function dispatch(w, uid, data, eligible = () => true) {
    const changes = ["add", "remove", "enable"].filter(key => data[key] !== undefined);
    requireThat(changes.length <= 1, "Choose one rule change.");
    if (data.add !== undefined) {
      const { kind, project = null } = data.add ?? {};
      requireThat(project === null || typeof project === "string", "Choose a scope.");
      requireThat(await canEdit(w, uid, project, eligible), project === null
        ? "Only workspace owners and admins can add rules for every repository." : "Choose your own GitHub project.", 403);
      const body = readBody(kind, data.add);
      const { count } = await one("SELECT count(*) AS count FROM review_rules WHERE workspace=?", w.id);
      requireThat(Number(count) < 200, "This workspace has reached 200 review rules.", 409);
      await run(`INSERT INTO review_rules(id,workspace,project,kind,data,enabled,author,created) VALUES(?,?,?,?,?,1,?,?)`,
        randomUUID(), w.id, project, kind, JSON.stringify(body), uid, now());
    } else if (changes.length) {
      const id = field(data.remove ?? data.enable, "rule");
      const rule = await one("SELECT * FROM review_rules WHERE workspace=? AND id=?", w.id, id);
      requireThat(rule, "Rule not found.", 404);
      requireThat(await canEdit(w, uid, rule.project ?? null, eligible), "You can’t change this rule.", 403);
      if (data.remove !== undefined) await run("DELETE FROM review_rules WHERE id=?", id);
      else {
        requireThat(typeof data.enabled === "boolean", "Choose on or off.");
        await run("UPDATE review_rules SET enabled=? WHERE id=?", data.enabled ? 1 : 0, id);
      }
    }
    const rows = await all(`SELECT r.*,p.repo,p.audience,u.name AS "authorName" FROM review_rules r
      LEFT JOIN projects p ON p.id=r.project LEFT JOIN "user" u ON u.id=r.author
      WHERE r.workspace=? AND (r.project IS NULL OR p.creator=?) ORDER BY r.created,r.id`, w.id, uid);
    const manager = w.owner === uid || await store.admin(w.id, uid);
    return { workspaceRules: manager, rules: rows.filter(row => !row.project || eligible(row))
      .map(row => ({ ...shape(row), editable: row.project ? true : manager })) };
  }
  return { forProject, dispatch };
}
