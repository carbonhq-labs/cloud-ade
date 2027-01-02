import { emit } from "@tauri-apps/api/event";
import type { AgentEvent, AgentEventPayload, Harness, Model, SessionIndexItem, SessionSnapshot } from "@/types/events";
import { atomId, atomSession, threadIndex, threadSnapshot } from "./sessions";
import { handoffJob, job, plans, roster, seed, type Job } from "./model";
import { connectionHistory, handoffHistory, reviewHistory, type Message } from "./messages";
import { servers } from "./connections";

const params = new URLSearchParams(globalThis.location?.search);
export const showThread = params.get("thread") === "handoff";
export const connections = params.get("view") === "connections";
export const initialOwner = showThread || connections ? handoffJob.owner : roster.find(a => a.name === params.get("atom"))?.name ?? "Reviewie";
const root = "/workspace/atoms";
export const projects = ["Carbon", "handoffSDK"].map(name => ({
  name, path: name === "Carbon" ? "/workspace/carbon" : "/workspace/handoffSDK", folders: [],
  remote: null, icon: null, color: null, pinned: false, space: null, lastSelected: new Date().toISOString(),
}));
const labels = {
  codex: ["GPT-5.4", "GPT-5.4 mini", "GPT-5.3 Codex"],
  claude_code: ["Claude Opus 4.6", "Claude Sonnet 4.6", "Claude Haiku 4.5"],
  grok: ["Grok", "Grok Code Fast"],
};
export function modelsFor(harness: Harness): Model[] {
  return (labels[harness as keyof typeof labels] ?? []).map(label => ({
    id: label, label, arg: label.toLowerCase().replaceAll(" ", "-"), efforts: ["low", "medium", "high"],
    defaultEffort: "medium", acceptsImages: true, provider: "", secondary: false, supportsFast: false,
  }));
}
const history: Record<string, Message[]> = {
  Reviewie: reviewHistory,
  Buildie: [{ text: "I’m building the universal binary on Mac mini and checking the Linux package on the build server." }],
  HandoffSDK: connections ? [...handoffHistory, ...connectionHistory] : handoffHistory,
  Scout: [{ text: "Both checks passed. I reproduced the sidebar issue and checked for duplicate reports." }],
  Filmie: [{ text: "The thread gathering launch clips stopped. You can resume it from Threads." }],
};
export const initialJobs = seed();
export const atoms = roster.map(member => ({ ...atomSession(member), folder: root + "/" + atomId(member.name) }));
export const records = new Map<string, SessionSnapshot>();
export const messages = new Map<string, Message>();
export function appendMessage(session: SessionSnapshot, message: Message, time = Date.now()) {
  const { sessionId, events, cwd, harness, model } = session;
  const last = events.at(-1);
  const turnId = last?.payload.type === "turn_started" ? last.turnId : "turn-" + events.length;
  function add(payload: AgentEventPayload) {
    const seq = events.length + 1;
    const event: AgentEvent = { sessionId, seq, id: sessionId + "-" + seq, harness, ts: new Date(time + seq).toISOString(),
      turnId, subagent: null, payload };
    events.push(event);
    return event;
  }
  if (message.mine) {
    add({ type: "user_message", text: message.text, images: [], issues: [], mcpServers: servers.map(s => s.name), baseline: null,
      queued: false, from: null, cwd });
  }
  if (message.mine || last?.payload.type !== "turn_started") add({ type: "turn_started", cwd, model, harnessVersion: null,
    tools: [], mcpServers: [], subagentTypes: [], settings: null });
  if (!message.mine) {
    const event = add({ type: "assistant_text", text: message.text, block: null });
    messages.set(event.id, message);
    add({ type: "turn_completed", status: "success", stopReason: null, finalText: null, usage: null, durationMs: 1200, head: null, authFailed: false });
  }
}
export function registerAtom(member: typeof roster[number]) {
  const sessionId = atomId(member.name);
  const folder = root + "/" + sessionId;
  const item = threadIndex(job(-1, member.name, "", "Finished", "This Mac", plans[1]));
  const session = { ...item, sessionId, projectPath: folder, branch: null, cwd: folder, worktreeName: null, events: [], olderBefore: null };
  const chat = [{ mine: true, text: member.brief }, ...history[member.name] ?? []].filter(m => m.text);
  chat.forEach((m, i) => appendMessage(session, m, Date.now() - (chat.length - i) * 60000));
  records.set(sessionId, session);
  return session;
}
roster.forEach(registerAtom);
initialJobs.forEach(j => {
  const session = threadSnapshot(j);
  records.set(session.sessionId, session);
});

export function indexOf({ events: _events, olderBefore: _older, ...entry }: SessionSnapshot): SessionIndexItem {
  return entry;
}

export const backend = {
  send: (_id: string, _prompt: string) => {},
  update: (_id: string, _change: Partial<Job>) => {},
  create: (_name: string, _look: string, _source?: string) => {},
};
export function command(cmd: string, args: Record<string, unknown>) {
  const id = String(args.sessionId);
  const record = records.get(id);
  switch (cmd) {
    case "plugin:window|is_focused": return true;
    case "list_projects": return projects;
    case "list_session_index_items": return [...records.values()].filter(r => r.archived === !!args.archived).map(indexOf);
    case "session_index_item": return record ? indexOf(record) : null;
    case "get_session_by_id": return record ?? null;
    case "atom_list": return { atoms, root, sharedFolder: null, board: false };
    case "atom_create": backend.create(String(args.name), String(args.look)); return atomId(String(args.name));
    case "thread_settings": return { titleInstructions: "", retitle: "never", archiveDays: 0, crewLimit: 0, crewDepth: 2, chosen: {} };
    case "set_thread_settings": return args.settings;
    case "list_models": return modelsFor(args.harness as Harness);
    case "subscription_usage": case "agent_options": case "pr_marks": case "check_agent_updates": case "prs_for_branch": case "search_files": return [];
    case "list_mcp_mentions": return servers;
    case "list_acp_agents": return { agents: [], error: null };
    case "get_feature_flags": return { pagesEnabled: true, canvasEnabled: true };
    case "get_integrations": return { linear: null, github: null };
    case "chromium_status": return { state: "ready", version: "Preview", sizeBytes: 0 };
    case "agent_availability": return Object.keys(labels).map(harness => ({ harness, available: true, label: harness, reason: "" }));
    case "agent_accounts": return Object.keys(labels).map(harness => ({
      harness, installed: true, providers: [], providerFreeform: false, error: null, loginHint: null,
      label: harness, accounts: [{ provider: null, label: harness, state: "logged_in", detail: "Preview", authType: null, canSignOut: false, canChangeMethod: false }],
    }));
    case "work_status": return { dirty: 0, branch: "main", upstream: null, ahead: 0, defaultBranch: "main", aheadOfBase: 0 };
    case "changes_since": return { base: "a", head: "b", files: [], added: 0, removed: 0 };
    case "head_tree": return "tree";
    case "list_branches": case "fetch_branches":
      return { current: "main", branches: ["main", "release"], worktreeBases: ["origin/main"], defaultBase: "origin/main", dirty: 0 };
    case "set_session_flags": case "detach_session": case "rename_session": {
      if (!record) return null;
      for (const key of ["archived", "pinned", "hidden", "aside"] as const) {
        if (typeof args[key] === "boolean") record[key] = args[key];
      }
      if (cmd === "rename_session") {
        record.title = String(args.title);
        backend.update(id, { name: record.title });
      }
      if (cmd === "detach_session") {
        record.parentSessionId = null;
        backend.update(id, { owner: "" });
      }
      void emit("session_changed", indexOf(record));
      return indexOf(record);
    }
    case "interrupt_session": backend.update(id, { state: "Stopped" }); return null;
    case "send_msg": {
      const prompt = String(args.prompt);
      if (record) {
        if (typeof args.model === "string") record.model = args.model;
        if (args.effort == null || args.effort === "low" || args.effort === "medium" || args.effort === "high") {
          record.effort = args.effort ?? null;
        }
        record.modified = new Date().toISOString();
        backend.send(id, prompt);
        void emit("session_status", { sessionId: id, status: record.status, modified: record.modified });
        return { snapshot: null, issues: [], queued: null };
      }
      const snapshot = { ...threadSnapshot(job(-1, prompt.slice(0, 60), "", "Stopped", "This Mac", plans[1])), sessionId: id, events: [] };
      appendMessage(snapshot, { mine: true, text: prompt });
      appendMessage(snapshot, { text: "Saved in this preview. No agent was started." });
      records.set(id, snapshot);
      return { snapshot, issues: [], queued: null };
    }
    default: return cmd.startsWith("list_") ? [] : null;
  }
}
