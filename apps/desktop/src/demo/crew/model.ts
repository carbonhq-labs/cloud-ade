import type { ApprovalPolicy, Effort } from "@/types/events";
export const hosts = ["This Mac", "Mac mini", "Build server"] as const;
export type Host = typeof hosts[number];
export const plans = ["Codex · Personal", "Codex · Work", "Claude · Team", "Grok · Personal"] as const;
export type Plan = typeof plans[number];
export const available: Record<Host, readonly Plan[]> = {
  "This Mac": [plans[1], plans[2], plans[3]],
  "Mac mini": [plans[2], plans[1]],
  "Build server": [plans[0], plans[1]],
};
export const harness = (plan: Plan) => plan === plans[2] ? "claude_code" : plan === plans[3] ? "grok" : "codex";
export const states = ["Needs you", "Running", "Queued", "Finished", "Stopped"] as const;
export type State = typeof states[number];
export type Job = {
  id: number;
  name: string;
  owner: string;
  host: Host;
  plan: Plan;
  model?: string;
  effort?: Effort | null;
  permission?: ApprovalPolicy;
  state: State;
  hold?: "limit" | "question" | "reset";
  result?: string;
  pr?: number;
  project?: string;
  summary?: string;
  messages: string[];
  created?: string;
  modified?: string;
  unread?: boolean;
  instructions?: string;
};
export function rowStatus(item: Job, offline: boolean) {
  if (offline && item.host === hosts[2] && item.state !== "Finished") return "Offline";
  if (item.hold === "limit") return "Need approval";
  if (item.hold === "question") return "Need input";
  if (item.hold === "reset") return "Resumes at 14:30";
  if (item.result === "Inconclusive") return item.result;
  if (item.state === "Queued") return item.state;
  return undefined;
}

export type Settings = {
  host: Host | "Automatic";
  plan: Plan | "Automatic";
  limit: number;
  fallback: "Ask me" | "Wait for reset" | "Use Work";
  paid: boolean;
  standing: string;
  rules: string;
};
export function defaults(): Settings {
  return { host: "Automatic", plan: "Automatic", limit: 8, fallback: "Ask me", paid: false,
    standing: "Group routine results into one report. Tell me immediately when work is blocked.",
    rules: "Keep each fix on its own branch. Ask before merging. Include the tested commit in every report." };
}
export const roster = [
  { name: "Reviewie", look: "carbon-blue", role: "Review the desktop release", brief: "Check the desktop release across all three machines. Use my subscriptions and ask before switching plans." },
  { name: "Buildie", look: "tripod-orange", role: "Build and test changes", brief: "Prepare the beta builds and keep the artifacts for review." },
  { name: "HandoffSDK", look: "delta-yellow", role: "Offline task summary", brief: "Add an offline example that summarizes task.json. Include a quickstart, a diagram and tests." },
  { name: "Scout", look: "elbow-teal", role: "Investigate incoming issues", brief: "Reproduce the latest reports and group related issues." },
  { name: "Filmie", look: "halo-violet", role: "Create product films", brief: "Collect the footage we need for this release." },
];
export type Member = typeof roster[number];

const reviews = ["Restore pinned tabs", "Reconnect after sleep", "Recover unsent drafts", "Retry failed uploads", "Keep editor focus", "Resume queued work",
  "Verify the updater", "Test keyboard navigation", "Check new window shortcuts", "Search files across projects", "Filter issues", "Restore thread history",
  "Quick open", "Resize the terminal", "Sidebar badges", "Compare branches", "Inline comments", "Archive projects", "Share a preview", "Open in editor",
  "Clone a project", "Drag tabs", "Attach files to drafts", "Keep review notes"];
export const personal = ["Tighten spacing in Settings", "Fix the command menu", "Sync workspace preferences", "Write release notes", "Measure cold launch", "Refine the sidebar", "Check the iOS build"];
export function job(id: number, name: string, owner: string, state: State, host: Host, plan: Plan): Job {
  return { id, name, owner, state, host, plan, messages: [], instructions: owner ? defaults().rules : undefined, result: state === "Finished" ? "Passed" : undefined };
}
export const handoffJob: Job = {
  ...job(36, "Summarize task.json offline", "HandoffSDK", "Finished", hosts[0], plans[2]),
  project: "handoffSDK",
  created: new Date(Date.now() - 22 * 60_000).toISOString(),
  modified: new Date(Date.now() - 90_000).toISOString(),
  summary: "I added the JSON summary, quickstart and SVG. All three tests passed, including an empty transcript and invalid input.",
};

export function seed(): Job[] {
  const jobs = reviews.map((name, i): Job => {
    const host = i < 6 ? hosts[2] : i === 6 || i % 2 ? hosts[1] : hosts[0];
    const plan = i < 6 ? plans[0] : host === hosts[1] ? plans[2] : plans[3];
    return { ...job(i, name, "Reviewie", i < 7 ? "Needs you" : i < 12 ? "Running" : "Finished", host, plan),
      hold: i < 6 ? "limit" : i === 6 ? "question" : undefined, pr: 820 + i };
  });
  return [...jobs, job(24, "Build the universal binary", "Buildie", "Running", hosts[1], plans[2]),
    job(25, "Verify the Linux package", "Buildie", "Running", hosts[2], plans[1]),
    job(26, "Reproduce the sidebar issue", "Scout", "Finished", hosts[0], plans[3]),
    job(27, "Check duplicate reports", "Scout", "Finished", hosts[0], plans[3]),
    job(28, "Gather launch clips", "Filmie", "Stopped", hosts[1], plans[2]),
    handoffJob,
    ...personal.map((name, i) => ({
      ...job(29 + i, name, "", "Stopped", hosts[0], plans[1]),
      created: new Date(Date.now() - [3, 8, 17, 26, 48, 75, 135][i] * 60_000).toISOString(),
    }))];
}
export function schedule(jobs: Job[], owner: string, settings: Settings, offline = false): Job[] {
  let seats = settings.limit - jobs.filter(j => j.owner === owner && j.state === "Running").length;
  return jobs.map(j => {
    if (j.owner !== owner || j.state !== "Queued" || j.hold || (offline && j.host === hosts[2]) || seats <= 0) return j;
    seats--;
    return { ...j, state: "Running" };
  });
}
export function totals(jobs: Job[]) {
  const count = (state: State) => jobs.filter(j => j.state === state).length;
  const limited = jobs.filter(j => j.hold === "limit");
  const question = jobs.find(j => j.hold === "question");
  const waiting = jobs.filter(j => j.hold === "reset");
  const passed = jobs.filter(j => j.result === "Passed").length;
  return { limited, question, waiting, passed, count, running: count("Running"), finished: count("Finished"),
    queued: count("Queued"), decisions: Number(limited.length > 0) + Number(!!question) };
}

export const threadGroup = (state: State) => state === "Needs you" ? "Blocked" : state;
export const threadGroups = states.map(threadGroup);

export function atomSummary(jobs: Job[]) {
  const { running, queued, finished, decisions, count } = totals(jobs);
  const stopped = count("Stopped");
  const unread = jobs.some(j => j.unread);
  const active = [running && running + " running", queued && queued + " queued"].filter(Boolean);
  const results = [finished && finished + " finished", stopped && stopped + " stopped"].filter(Boolean);
  const detail = (active.length ? active : results).join(" · ") || count("Needs you") + " blocked";
  return { decisions, unread, detail, presence: decisions ? "blocked" : running ? "working" : unread ? "done" : "idle" } as const;
}

export function progressUpdate(jobs: Job[]) {
  if (!jobs.length) return "What would you like me to work on?";
  const { passed, running, queued, count } = totals(jobs);
  const commit = jobs.every(j => j.pr) ? " on 8a3c21f" : "";
  if (passed === jobs.length) {
    return (passed === 1 ? "The check passed" : passed === 2 ? "Both checks passed" : "All " + passed + " checks passed") + commit + ".";
  }
  const lines = [passed + " of " + jobs.length + " checks passed" + commit + "."];
  const pending = [
    running && running + " running",
    queued && queued + " queued",
    count("Needs you") && count("Needs you") + " blocked",
    count("Stopped") && count("Stopped") + " stopped",
  ].filter(Boolean);
  if (pending.length) lines.push(pending.join(", ") + ".");
  for (const j of jobs) {
    if (j.result === "Inconclusive") lines.push("“" + j.name + "” was inconclusive and needs another run.");
  }
  return lines.join(" ");
}

export function prepare(item: Job, settings: Settings, reset: boolean): Job {
  if (item.state !== "Queued" || item.hold || item.plan !== plans[0] || reset) return item;
  if (settings.fallback === "Use Work") return { ...item, plan: plans[1] };
  return settings.fallback === "Ask me" ? { ...item, state: "Needs you", hold: "limit" } : { ...item, hold: "reset" };
}

export function requestedThreads(text: string, owner: string, rules: Settings, firstId: number, offline: boolean, reset: boolean) {
  const match = text.match(/\b(\d+)\s+(?:parallel )?threads?\b/i);
  const count = Math.min(100, Math.max(1, Number(match?.[1] ?? 1)));
  const title = text.replace(/^start a new thread to\s+/i, "").trim();
  const compatible = hosts.filter(h => rules.plan === "Automatic" || available[h].includes(rules.plan));
  const online = compatible.filter(h => !offline || h !== "Build server");
  const choices = online.length ? online : compatible;
  return Array.from({ length: count }, (_, i) => {
    const host = rules.host === "Automatic" ? choices[i % choices.length] : rules.host;
    const plan = rules.plan === "Automatic" ? available[host].find(p => reset || p !== plans[0])! : rules.plan;
    const name = count === 1 ? title : title + " · " + (i + 1);
    return { ...job(firstId + i, name, owner, "Queued", host, plan), project: owner === "HandoffSDK" ? "handoffSDK" : undefined, instructions: rules.rules };
  });
}
