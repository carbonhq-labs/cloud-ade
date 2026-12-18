import { createHash, randomUUID } from "node:crypto";
import { field, now, requireThat } from "./plans.mjs";
import { resourceAccess } from "./visibility.mjs";

export const taskActivitySchema = postgres => `
  CREATE TABLE IF NOT EXISTS task_events(
    id ${postgres ? "SERIAL PRIMARY KEY" : "INTEGER PRIMARY KEY AUTOINCREMENT"},
    machine TEXT NOT NULL REFERENCES machines ON DELETE CASCADE,
    source TEXT NOT NULL, kind TEXT NOT NULL, created INTEGER NOT NULL, actor TEXT, private INTEGER NOT NULL,
    UNIQUE(machine,source)
  );
  CREATE INDEX IF NOT EXISTS machine_events ON task_events(machine,id);
  CREATE TABLE IF NOT EXISTS task_follows(
    machine TEXT REFERENCES machines ON DELETE CASCADE, member TEXT NOT NULL,
    enabled INTEGER NOT NULL, PRIMARY KEY(machine,member)
  );
  CREATE TABLE IF NOT EXISTS task_notices(
    event INTEGER REFERENCES task_events ON DELETE CASCADE, machine TEXT NOT NULL, member TEXT NOT NULL,
    seen INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(event,member),
    FOREIGN KEY(machine,member) REFERENCES task_follows ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS task_inbox ON task_notices(member,seen,event);
  CREATE INDEX IF NOT EXISTS task_recipient ON task_notices(machine,member);
  CREATE TABLE IF NOT EXISTS task_cursors(
    machine TEXT PRIMARY KEY REFERENCES machines ON DELETE CASCADE, session TEXT NOT NULL, marker TEXT
  );`;

const labels = {
  started: ["Machine started"], resumed: ["Machine resumed"], stopped: ["Machine stopped"],
  cleanup: ["Disk removal approved", null, true],
  asleep: ["Machine went to sleep"], halted: ["Machine stopped unexpectedly", "failed"],
  message: ["Sent a message"], queued: ["Queued a message"], answered: ["Answered an agent request"],
  completed: ["Agent finished", "completed"], failed: ["Agent turn failed", "failed"], interrupted: ["Agent turn interrupted"],
  permission: ["Agent needs permission", "asking", true], question: ["Agent needs an answer", "asking", true],
  job_running: ["Job started", null, true], job_succeeded: ["Job finished", "completed", true],
  job_failed: ["Job failed", "failed", true], job_timed_out: ["Job timed out", "failed", true],
  job_cancelled: ["Job cancelled", null, true], job_interrupted: ["Job interrupted", "failed", true],
  crew_started: ["Crew started"], crew_decision: ["Crew needs a decision", "asking", true],
  crew_completed: ["Crew task finished", "completed"], crew_failed: ["Crew task failed", "failed"],
  artifact: ["Shared an artifact"], published: ["Published a pull request", null, true],
  feedback_ci: ["Following up on failed checks", null, true],
  feedback_review: ["Following up on review feedback", null, true],
  merged: ["Pull request merged", "completed", true],
};

const audience = `SELECT m.id AS machine,m.workspace,m.creator,v."user" AS viewer FROM machines m
  JOIN members v ON v.workspace=m.workspace JOIN members owner ON owner.workspace=m.workspace AND owner."user"=m.creator
  LEFT JOIN projects p ON p.id=m.project AND p.workspace=m.workspace
  WHERE m.kind IN ('task','atom') AND m.state NOT IN ('deleted','deleting')
  AND ${resourceAccess("m", 'v."user"')}
  AND (m.project IS NULL OR (${resourceAccess("p", 'v."user"')} AND ${resourceAccess("p", "m.creator")}))`;

export function revokeTaskAccess(store, workspace) {
  return store.run(`DELETE FROM task_follows WHERE machine IN (SELECT id FROM machines WHERE workspace=?)
    AND NOT EXISTS (SELECT 1 FROM (${audience}) a WHERE a.machine=task_follows.machine AND a.viewer=task_follows.member)`, workspace);
}

export function resetTaskCursor(store, machine, session) {
  return store.run(`INSERT INTO task_cursors VALUES(?,?,NULL) ON CONFLICT(machine) DO UPDATE SET
    session=excluded.session,marker=NULL`, machine, session);
}

const visibleEvents = `FROM task_events e
  JOIN (${audience}) a ON a.machine=e.machine
  LEFT JOIN task_notices n ON n.event=e.id AND n.member=a.viewer
  WHERE a.workspace=? AND a.viewer=? AND (e.private=0 OR a.creator=a.viewer)`;
const select = `SELECT e.id,e.machine,e.kind,e.created,e.actor,n.seen ${visibleEvents}`;
const inbox = `SELECT n.event,n.machine,n.seen FROM task_notices n
  JOIN (${audience}) a ON a.machine=n.machine AND a.viewer=n.member WHERE a.workspace=? AND a.viewer=?`;
const idValid = n => Number.isSafeInteger(n) && n > 0 && n <= 2147483647;
const serialize = ({ seen, ...event }) => {
  const [label, alert = null] = labels[event.kind];
  return { ...event, label, alert, unread: seen === 0 };
};

export { select as taskEventSelect, serialize as serializeTaskEvent };

export function taskActivity(store, driver, enabled) {
  const { all, one, run, atomic } = store;
  async function record(machine, kind, { actor = null, source = randomUUID(), created = now(), duration = null } = {}) {
    const [, alert, privateEvent] = labels[kind];
    const key = createHash("sha256").update(source).digest("hex");
    return atomic(async () => {
      const m = await one(`SELECT creator FROM machines WHERE id=? AND kind IN ('task','atom')
        AND state NOT IN ('deleted','deleting')` + (store.postgres ? " FOR NO KEY UPDATE" : ""), machine);
      if (!m) return;
      const event = await one(`INSERT INTO task_events(machine,source,kind,created,actor,private,duration_ms)
        VALUES(?,?,?,?,?,?,?) ON CONFLICT(machine,source) DO NOTHING RETURNING id`,
        machine, key, kind, created, actor, Number(!!privateEvent), duration);
      if (!event || !alert) return;
      await run("INSERT INTO task_follows VALUES(?,?,1) ON CONFLICT DO NOTHING", machine, m.creator);
      await run(`INSERT INTO task_notices(event,machine,member)
        SELECT ?,f.machine,f.member FROM task_follows f JOIN (${audience}) a ON f.machine=a.machine AND f.member=a.viewer
        WHERE f.machine=? AND f.enabled=1 AND (?=0 OR f.member=a.creator) AND f.member!=?`,
        event.id, machine, Number(!!privateEvent), actor ?? "");
    });
  }
  async function begin(m, session, fresh, actor) {
    if (!["task","atom"].includes(m.kind)) return;
    if (fresh) await resetTaskCursor(store, m.id, session);
    await record(m.id, fresh ? "started" : "resumed", { actor });
  }
  async function remove(machine) {
    for (const table of ["task_events","task_follows","task_cursors"]) await run(`DELETE FROM ${table} WHERE machine=?`, machine);
  }
  async function observe(m, stopping = false) {
    const prior = await one("SELECT * FROM task_cursors WHERE machine=?", m.id);
    const known = prior?.session === m.session;
    const result = await driver.taskSignals(m, known ? prior.marker : null);
    if (known && prior.marker === result.cursor && !result.events.length) return;
    await atomic(async () => {
      const live = await one(`SELECT 1 FROM machines WHERE id=? AND state=? AND session=? AND deadline>?`
        + (store.postgres ? " FOR NO KEY UPDATE" : ""), m.id, stopping ? "stopping" : "running", m.session, now());
      if (!live) return;
      const current = await one("SELECT * FROM task_cursors WHERE machine=?", m.id);
      if (current?.session !== prior?.session || current?.marker !== prior?.marker) return;
      for (const { id, kind, created, duration } of result.events) {
        const asking = kind === "question" || kind === "permission";
        if (asking ? stopping : !known) continue;
        await record(m.id, kind, { source: JSON.stringify([m.session, id]), created, duration });
      }
      await run(`INSERT INTO task_cursors VALUES(?,?,?) ON CONFLICT(machine) DO UPDATE SET
        session=excluded.session,marker=excluded.marker`, m.id, m.session, result.cursor);
    });
  }
  async function beforeDisconnect(m) {
    if (!enabled || !driver.taskSignals || !m.session || !["task","atom"].includes(m.kind) || m.deadline <= now()) return;
    await observe(m, true).catch(() => console.error("Couldn’t collect final task activity", m.id));
  }
  async function collect() {
    if (!enabled || !driver.taskSignals) return;
    const running = await all(`SELECT m.* FROM machines m JOIN workspaces w ON w.id=m.workspace
      JOIN (${audience}) a ON a.machine=m.id AND a.viewer=m.creator
      WHERE m.state='running' AND m.session IS NOT NULL AND m.deadline>? AND w.expires>? AND w.plan IS NOT NULL`, now(), now());
    for (let i = 0; i < running.length; i += 4) {
      await Promise.all(running.slice(i, i + 4).map(m => observe(m).catch(() => console.error("Couldn’t refresh task activity", m.id))));
    }
  }
  async function annotate(workspaces, uid) {
    for (const w of workspaces) {
      if (!w.plan) continue;
      const counts = await all(`SELECT a.machine,MAX(n.event) AS cursor,SUM(1-n.seen) AS unread FROM (${audience}) a
        LEFT JOIN task_notices n ON n.machine=a.machine AND n.member=a.viewer
        WHERE a.workspace=? AND a.viewer=? GROUP BY a.machine`, w.id, uid);
      const byMachine = new Map(counts.map(row => [row.machine, row]));
      const feed = { unread: 0, latest: [], cursor: 0 };
      for (const m of w.machines) {
        const row = byMachine.get(m.id);
        if (!row) continue;
        m.unread = Number(row.unread ?? 0);
        feed.unread += m.unread;
        feed.cursor = Math.max(feed.cursor, row?.cursor ?? 0);
      }
      if (feed.unread) {
        const rows = await all(select + " AND n.seen=0 AND e.id<=? ORDER BY e.id DESC LIMIT 12", w.id, uid, feed.cursor);
        feed.latest = rows.map(serialize);
      }
      w.feed = feed;
    }
  }
  async function dispatch(action, w, uid, data) {
    requireThat(enabled, "Task activity is unavailable.", 403);
    return atomic(async () => {
      store.paid(await store.access(w.id, uid, false, true));
      if (action === "taskMarkRead") {
        const { ids } = data;
        requireThat(Array.isArray(ids) && ids.length && ids.length <= 100 && ids.every(idValid), "Choose up to 100 updates.");
        const where = ` AND n.event IN (${ids.map(() => "?").join(",")})`;
        const found = await all(inbox + where, w.id, uid, ...ids);
        requireThat(found.length === new Set(ids).size, "An update is no longer available.", 403);
        await run(`UPDATE task_notices SET seen=1 WHERE member=? AND event IN (${ids.map(() => "?").join(",")})`, uid, ...ids);
        return;
      }
      const machine = data.machine == null ? null : field(data.machine, "machine");
      let following;
      if (machine) {
        const m = await one(`SELECT a.creator,f.enabled FROM (${audience}) a LEFT JOIN task_follows f
          ON f.machine=a.machine AND f.member=a.viewer WHERE a.workspace=? AND a.viewer=? AND a.machine=?`, w.id, uid, machine);
        requireThat(m, "You don’t have access to this machine.", 403);
        following = m.enabled == null ? m.creator === uid : !!m.enabled;
      }
      if (action === "taskFollow") {
        requireThat(machine && typeof data.following === "boolean", "Choose a task and notification setting.");
        await run(`INSERT INTO task_follows VALUES(?,?,?) ON CONFLICT(machine,member)
          DO UPDATE SET enabled=excluded.enabled`, machine, uid, Number(data.following));
        return { following: data.following };
      }
      requireThat(action === "taskFeed" && (data.before == null || idValid(data.before)), "Check the activity cursor.");
      const params = [w.id, uid];
      if (machine) params.push(machine);
      const count = await one(`SELECT COUNT(*) AS unread FROM (${inbox} AND n.seen=0${machine ? " AND n.machine=?" : ""}) i`, ...params);
      let sql = select + (machine ? " AND e.machine=?" : " AND n.event IS NOT NULL");
      if (data.unreadOnly) sql += " AND n.seen=0";
      if (data.before) {
        sql += " AND e.id<?";
        params.push(data.before);
      }
      const events = await all(sql + " ORDER BY e.id DESC LIMIT 51", ...params);
      const items = events.slice(0, 50).map(serialize);
      return { items, following, unread: Number(count.unread), before: events.length > 50 ? items.at(-1).id : null };
    });
  }
  let collecting;
  const tick = () => collecting ??= collect().finally(() => { collecting = null; });
  return { dispatch, annotate, begin, record, tick, remove, beforeDisconnect };
}

/// Only return timestamps and counts. Use the same task and private-event access as the timeline.
export async function activityReport(store, workspace, viewer, reviews = true) {
  const since = now() - 732 * 86400;
  const events = await store.all(`SELECT e.machine,e.kind,e.created,e.duration_ms ${visibleEvents}
    AND e.created>=? ORDER BY e.machine,e.created,e.id`, workspace, viewer, since);
  const started = new Map();
  const tasks = [];
  for (const { machine, kind, created, duration_ms } of events) {
    if (["started", "message", "answered"].includes(kind)) {
      if (!started.has(machine)) started.set(machine, created);
    } else if (["stopped", "asleep", "halted", "resumed", "question", "permission"].includes(kind)) {
      started.delete(machine);
    } else if (["completed", "failed", "interrupted"].includes(kind)) {
      const elapsed = created - (started.get(machine) ?? created);
      started.delete(machine);
      tasks.push({ machine, at: created * 1000, kind: "turn", duration: duration_ms == null ? elapsed * 1000 : Number(duration_ms) });
    } else if (["published", "merged", "feedback_ci", "feedback_review"].includes(kind)) {
      tasks.push({ machine, at: created * 1000, kind });
    }
  }
  const local = [];
  for (const row of await store.all(`SELECT member,device,payload FROM local_activity
    WHERE workspace=? AND updated>=?`, workspace, since)) {
    const visible = await sharedProjects(store, workspace, row.member, viewer);
    const groups = JSON.parse(row.payload).filter(g => !g.project || visible.has(g.project));
    if (groups.length) local.push({ member: row.member, groups, ...row.member === viewer && { device: row.device } });
  }
  if (!reviews) return { tasks, local, reviews: [], findings: [] };
  const rounds = await store.all(`SELECT r.project,r.pr,r.started FROM review_rounds r
    JOIN projects p ON p.id=r.project WHERE p.workspace=? AND p.creator=? AND r.started>=? AND r.state='Completed'`,
    workspace, viewer, since);
  const findings = await store.all(`SELECT f.project,f.pr,f.updated FROM review_findings f
    JOIN projects p ON p.id=f.project WHERE p.workspace=? AND p.creator=? AND f.updated>=?`,
    workspace, viewer, since * 1000);
  return { tasks, local, reviews: rounds, findings };
}

export async function installActivity({ exec, postgres, db }) {
  if (postgres) await exec("ALTER TABLE task_events ADD COLUMN IF NOT EXISTS duration_ms BIGINT");
  else if (!db.prepare("PRAGMA table_info(task_events)").all().some(c => c.name === "duration_ms")) {
    db.exec("ALTER TABLE task_events ADD COLUMN duration_ms INTEGER");
  }
  await exec(`CREATE TABLE IF NOT EXISTS local_activity(
    workspace TEXT NOT NULL, member TEXT NOT NULL, device TEXT NOT NULL, updated INTEGER NOT NULL, payload TEXT NOT NULL,
    PRIMARY KEY(workspace,member,device),
    FOREIGN KEY(workspace,member) REFERENCES members(workspace,"user") ON DELETE CASCADE
  )`);
}

async function sharedProjects(store, workspace, member, viewer) {
  const rows = await store.all(`SELECT p.id FROM projects p JOIN members a ON a.workspace=p.workspace
    JOIN members b ON b.workspace=p.workspace WHERE p.workspace=? AND a."user"=? AND b."user"=?
    AND ${resourceAccess("p", 'a."user"')} AND ${resourceAccess("p", 'b."user"')}`, workspace, member, viewer);
  return new Set(rows.map(r => r.id));
}

/// Replace each installation's snapshot so a retry never adds a second copy.
export async function syncActivity(store, workspace, member, { device, groups }) {
  const check = valid => requireThat(valid, "Invalid activity snapshot.");
  check(typeof device === "string" && /^[a-f0-9-]{36}$/.test(device) && Array.isArray(groups) && groups.length <= 2048);
  const visible = await sharedProjects(store, workspace, member, member);
  const at = now();
  const validRow = (row, length) => Array.isArray(row) && row.length === length &&
    row.every(n => Number.isSafeInteger(n) && n >= 0);
  const clean = groups.map(group => {
    check(group && (group.project === null || visible.has(group.project)) &&
      Array.isArray(group.hours) && Array.isArray(group.pulls));
    const { project, hours, pulls } = group;
    check(hours.every(row => validRow(row, 6) && row[0] <= at / 3600 + 1 &&
      row[0] >= at / 3600 - 734 * 24 && row.slice(1).every(n => n <= 3600000000)));
    check(pulls.every(row => project && validRow(row, 2) && row[0] > 0 && row[1] <= (at + 3600) * 1000));
    return { project, hours, pulls };
  });
  return store.atomic(async () => {
    await store.access(workspace, member, false, true);
    const { count } = await store.one("SELECT count(*) AS count FROM local_activity WHERE workspace=? AND member=? AND device<>?",
      workspace, member, device);
    check(Number(count) < 32);
    await store.run(`INSERT INTO local_activity(workspace,member,device,updated,payload) VALUES(?,?,?,?,?)
      ON CONFLICT(workspace,member,device) DO UPDATE SET updated=excluded.updated,payload=excluded.payload`,
    workspace, member, device, at, JSON.stringify(clean));
    return { updated: at };
  });
}
