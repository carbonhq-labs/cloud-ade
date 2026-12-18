import { linkedProject, type Overview, type Workspace } from "@/lib/workspaceCloud";

export const hour = 3600000;
export const triggers = ["Reviews and comments", "CI failures", "Conflicts"] as const;
export type Trigger = typeof triggers[number];
export type Local = {
  projects: { path: string; name: string; remote?: string | null; icon?: string | null }[];
  sessions: { project: number; branch: string | null; turns: [number, number][]; feedback: [number, Trigger][] }[];
};
type Hour = [number, number, number, number, number, number];
type Group = { project: string | null; hours: Hour[]; pulls: [number, number][] };
export type Cloud = {
  tasks: { machine: string; at: number; kind: "turn" | "feedback_ci" | "feedback_review" | "published" | "merged"; duration?: number }[];
  reviews: { project: string; pr: number; started: number }[];
  findings: { project: string; pr: number; updated: number }[];
  local: { member: string; device?: string; groups: Group[] }[];
};
export type Pull = {
  number: number; headRefName: string; createdAt: string; mergedAt: string | null; closedAt: string | null;
  isCrossRepository: boolean; author?: { login: string };
};
export type Option = { id: string; name: string; icon?: string | null; repo?: string };
export type Origin = "Cloud" | "Local";
export type Entry = {
  project: string; member: string; source: Origin; at: number;
  bucketed?: boolean; touches?: number; duration?: number; trigger?: Trigger; count?: number; finding?: boolean;
  pull?: number; merged?: boolean; unassisted?: boolean;
};

export function repository(value?: string | null) {
  const name = value?.toLowerCase().replace(/^github\.com\//, "").replace(/\.git$/, "");
  return name && /^[\w.-]+\/[\w.-]+$/.test(name) ? name : undefined;
}

export function projects(w: Workspace, local: Local) {
  const items: Option[] = w.projects.map(p => ({ id: p.id, name: p.name || p.repo.split("/").pop() || "Project", repo: repository(p.repo) }));
  const ids = local.projects.map(p => {
    const repo = p.remote?.startsWith("github.com/") ? repository(p.remote) : undefined;
    const match = linkedProject(w, p.remote) ?? (repo && items.find(i => i.id.startsWith("local:") && i.repo === repo));
    if (match) return match.id;
    const id = "local:" + p.path;
    items.push({ id, name: p.name, repo, icon: p.icon });
    return id;
  });
  return { items, ids };
}

export function localEntries(local: Local, ids: string[], member: string) {
  const rows: Entry[] = [];
  for (const session of local.sessions) {
    const scope = { project: ids[session.project], member, source: "Local" } as const;
    for (const [at, duration] of session.turns) rows.push({ ...scope, at, duration, touches: 1 });
    for (const [at, trigger] of session.feedback) rows.push({ ...scope, at, trigger });
  }
  return rows;
}

export function cloudEntries(w: Workspace, user: Overview["user"], report: Cloud, device: string) {
  const rows: Entry[] = [];
  const machines = new Map(w.machines.map(m => [m.id, m]));
  for (const event of report.tasks) {
    const m = machines.get(event.machine);
    if (!m) continue;
    const base = { source: "Cloud", project: m.project ?? "none", member: m.creator, at: event.at } as const;
    switch (event.kind) {
      case "turn": rows.push({ ...base, touches: 1, duration: event.duration }); break;
      case "feedback_ci": rows.push({ ...base, trigger: triggers[1] }); break;
      case "feedback_review": rows.push({ ...base, trigger: triggers[0] }); break;
      default:
        if (m.pull) rows.push({ ...base, pull: m.pull.number, merged: event.kind === "merged" });
    }
  }
  for (const r of report.reviews) rows.push({ source: "Cloud", project: r.project, member: user.id,
    at: r.started * 1000, pull: r.pr, touches: 1 });
  for (const f of report.findings) rows.push({ source: "Cloud", project: f.project, member: user.id,
    at: Number(f.updated), pull: f.pr, finding: true });
  for (const snapshot of report.local) {
    if (snapshot.member === user.id && snapshot.device === device) continue;
    for (const group of snapshot.groups) {
      const base = { source: "Local", project: group.project ?? "other", member: snapshot.member } as const;
      for (const row of group.hours) {
        const at = row[0] * hour;
        rows.push({ ...base, at, bucketed: true, touches: row[1], duration: row[2] });
        triggers.forEach((trigger, i) => {
          if (row[i + 3]) rows.push({ ...base, at, trigger, count: row[i + 3] });
        });
      }
      for (const [pull, at] of group.pulls) rows.push({ ...base, pull, at });
    }
  }
  return rows;
}

/// Only match a non-fork head while the PR could still accept changes.
export function matchBranches(local: Local, ids: string[], project: string, pulls: Pull[], member: string) {
  const rows: Entry[] = [];
  const branches = new Map<string, number[]>();
  for (const s of local.sessions) {
    if (ids[s.project] !== project || !s.branch || !s.turns.length) continue;
    const times = branches.get(s.branch) ?? [];
    for (const [at] of s.turns) times.push(at);
    branches.set(s.branch, times);
  }
  const lastClose = new Map<string, number>();
  for (const p of [...pulls].sort((a,b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))) {
    if (p.isCrossRepository) continue;
    const branch = p.headRefName;
    const created = Date.parse(p.createdAt);
    const start = Math.max(lastClose.get(branch) ?? 0, created - 30 * 24 * hour);
    const end = p.closedAt ? Date.parse(p.closedAt) : Infinity;
    lastClose.set(branch, end);
    const times = branches.get(branch)?.filter(t => t > start && t <= end);
    if (times?.length) rows.push({ project, source: "Local", member, pull: p.number, at: Math.max(created, times.reduce((a,b) => Math.min(a,b))) });
  }
  return rows;
}

export function withMerges(rows: Entry[], github: Map<string, Pull[]>, viewer?: { login: string; member: string }) {
  const byPull = new Map<string, Entry[]>();
  for (const row of rows) {
    if (!row.pull) continue;
    const key = row.project + ":" + row.pull;
    const matches = byPull.get(key) ?? [];
    matches.push(row);
    byPull.set(key, matches);
  }
  const result = [...rows];
  for (const [project, pulls] of github) {
    for (const p of pulls) {
      if (!p.mergedAt) continue;
      const at = Date.parse(p.mergedAt);
      const contributions = byPull.get(project + ":" + p.number);
      if (!contributions) {
        const login = p.author?.login;
        const member = viewer && viewer.login.toLowerCase() === login?.toLowerCase() ? viewer.member : login || "Unknown";
        result.push({ project, at, member, source: "Cloud", pull: p.number, merged: true, unassisted: true });
        continue;
      }
      for (const row of contributions) {
        if (row.merged) {
          const index = result.indexOf(row);
          result[index] = { ...row, at };
        } else result.push({ project, at, member: row.member, source: row.source, pull: p.number, merged: true });
      }
    }
  }
  return result;
}

export function distribute(start: number, end: number, add: (time: number, ms: number) => void) {
  for (let t = start; t < end;) {
    const date = new Date(t);
    const next = Math.min(end, t + hour - (date.getMinutes() * 60000 + date.getSeconds() * 1000 + date.getMilliseconds()));
    add(t, next - t);
    t = next;
  }
}

/// Keep local-only projects anonymous. Absolute hour buckets let each reader use their own calendar.
export function snapshot(rows: Entry[]): Group[] {
  const groups = new Map<string | null, Group>();
  const buckets = new Map<string, Hour>();
  for (const row of rows) {
    const project = row.project.startsWith("local:") ? null : row.project;
    if (row.pull && !project) continue;
    let group = groups.get(project);
    if (!group) {
      group = { project, hours: [], pulls: [] };
      groups.set(project, group);
    }
    const bucket = (time: number) => {
      const h = Math.floor(time / hour);
      const key = project + ":" + h;
      let entry = buckets.get(key);
      if (!entry) {
        entry = [h, 0, 0, 0, 0, 0];
        group.hours.push(entry);
        buckets.set(key, entry);
      }
      return entry;
    };
    if (row.pull) group.pulls.push([row.pull, row.at]);
    if (row.touches) bucket(row.at)[1] += row.touches;
    if (row.trigger) bucket(row.at)[3 + triggers.indexOf(row.trigger)]++;
    if (row.duration) {
      for (let t = Math.max(row.at - row.duration, row.at - 732 * 24 * hour); t < row.at;) {
        const next = Math.min(row.at, (Math.floor(t / hour) + 1) * hour);
        bucket(t)[2] += next - t;
        t = next;
      }
    }
  }
  return [...groups.values()];
}
