import type { Atom } from "@/components/atoms/types";
import type { AgentEvent, AgentEventPayload, SessionIndexItem, SessionSnapshot } from "@/types/events";
import { conversation, type Exchange } from "./handoff/conversation";
import { handoffJob, harness, type Job, type Member, type Plan } from "./model";

const created = new Date(Date.now() - 90_000).toISOString();
const projectPath = "/workspace/carbon";

export const threadId = (item: Job) => "crew-thread-" + item.id;
export const atomId = (name: string) => "crew-preview-" + name;

export function atomSession(member: Member): Atom {
  return { ...member, id: atomId(member.name), sessionId: atomId(member.name), harness: "codex",
    folder: member.name === "HandoffSDK" ? "/workspace/handoffSDK" : projectPath, template: null, routines: [], favorite: false, created };
}

export function modelLabel(plan: Plan) {
  return harness(plan) === "codex" ? "GPT-5.4" : harness(plan) === "grok" ? "Grok" : "Claude Opus 4.6";
}

export function threadIndex(item: Job): SessionIndexItem {
  const folder = item.project ? "/workspace/" + item.project : projectPath;
  const branch = item.project ? "main" : "release/check-" + item.id;
  return {
    sessionId: threadId(item), parentSessionId: item.owner ? atomId(item.owner) : null,
    harness: harness(item.plan), model: item.model ?? modelLabel(item.plan), title: item.name, titleLocked: false,
    projectPath: folder, branch, cwd: folder + "/.worktrees/" + item.id, worktreeName: String(item.id),
    worktreeRemoved: false, effort: item.effort ?? null, permissionMode: item.permission ?? "manual", fast: false,
    status: item.state === "Running" ? "in_progress" : item.state === "Finished" ? "completed" : "idle",
    issues: [], forkFrom: null, threadId: null, created: item.created ?? created, modified: item.modified ?? item.created ?? created, archived: false, pinned: false,
    hidden: false, aside: false, continueOff: false,
  };
}

function status(item: Job) {
  if (item.hold === "question") return "The simulator quit before the first assertion. I saved the crash log. Should I retry on a clean device?";
  if (item.hold === "limit") return "Codex Personal reached its limit. I saved the checkout on the build server. I can resume on Work or wait until 14:30.";
  if (item.hold === "reset") return "I’ll resume on Codex Personal when the limit resets at 14:30.";
  if (item.result === "Passed") return item.summary ?? "The check passed on `8a3c21f`. The working tree is clean.";
  if (item.result === "Inconclusive") return "The result is inconclusive. The simulator quit before the check could finish.";
  if (item.state === "Running") return "I’m running the focused tests on " + item.host + ". I’ll report the result with the tested commit.";
  if (item.state === "Queued") return "This thread is queued for " + item.host + ".";
  return "The thread is stopped. The checkout is saved on " + item.host + ".";
}

export function threadSnapshot(item: Job): SessionSnapshot {
  const entry = threadIndex(item);
  let time = Date.parse(entry.created);
  const events: AgentEvent[] = [];
  function add(turnId: string, payload: AgentEventPayload) {
    const seq = events.length + 1;
    time += 1000;
    events.push({ id: entry.sessionId + "-" + seq, sessionId: entry.sessionId, harness: entry.harness,
      seq, ts: new Date(time).toISOString(), turnId, subagent: null, payload });
  }
  const prompt = item.pr ? "Verify “" + item.name + "” for PR #" + item.pr + " on the release commit. Report any blockers." : item.name;
  const history: Exchange[] = item.id === handoffJob.id ? [
    ...conversation,
    { prompt: "Leave everything uncommitted. Give me the short version for the handoff.", reply: status(item) },
  ] : [{ prompt, reply: status(item) }];
  const turns = history.concat(item.messages.map(prompt => ({ prompt, reply: "I’ve added that note to this thread." })));
  turns.forEach(({ prompt: text, reply, run }, i) => {
    if (i > 0 && i < history.length) time += 60_000;
    const turn = String(i);
    add(turn, { type: "user_message", text, images: [], issues: [], mcpServers: [], baseline: null,
      queued: false, from: null, cwd: entry.cwd });
    add(turn, { type: "turn_started", cwd: entry.cwd, model: entry.model, harnessVersion: null,
      tools: [], mcpServers: [], subagentTypes: [], settings: null });
    if (run) {
      const callId = "run-" + turn;
      add(turn, { type: "tool_call_started", callId, name: "Bash", toolType: "shell",
        input: { command: run.command }, rawInput: null, title: null });
      add(turn, { type: "tool_call_completed", callId, result: {
        text: run.output, isError: false, exitCode: 0, durationMs: 180, structured: null, images: [],
      } });
    }
    add(turn, { type: "assistant_text", text: reply, block: null });
    if (i < turns.length - 1 || item.state !== "Running") {
      add(turn, { type: "turn_completed", status: "success", stopReason: null, finalText: null, usage: null,
        durationMs: run ? 4000 : 2000, head: null, authFailed: false });
    }
  });
  return { ...entry, events, olderBefore: null };
}
