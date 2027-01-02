import { useEffect, useState } from "react";
import SurfaceCard from "@/components/chat/SurfaceCard";
import { ChatSessionContext } from "@/hooks/useChatSession";
import { Button } from "@/components/ui/button";
import type { AgentEvent, ToolResult } from "@/types/events";
import summary from "./handoff/summary.png";
import messages from "./handoff/messages-all.png";
import filtered from "./handoff/messages-user-dark.png";
import empty from "./handoff/search-no-results.png";

const viewer = "file:///workspace/handoffSDK/examples/task-viewer.html";
const steps = {
  browser: [
    ["Open the offline task viewer", "open " + viewer, summary],
    ["Inspect both messages", "click @messages", messages],
    ["Filter by role in dark mode", "select @role user", filtered],
    ["Check the empty search state", "fill @search timeout", empty],
    ["Verify that Clear restores both messages", "click @clear", messages],
  ],
  canvas: [
    ["Create Retry flow", '--canvas "Retry flow" create'],
    ["Place the task, response and retry steps", '--canvas "Retry flow" tool writeHtml'],
    ["Connect the steps on the canvas", '--canvas "Retry flow" view open'],
  ],
};
export type Surface = keyof typeof steps;

export function RunCard({ kind, sessionId, revision, replay = false }: {
  kind: Surface; sessionId: string; revision: number; replay?: boolean;
}) {
  const commands = steps[kind];
  const [step, setStep] = useState(replay ? 1 : commands.length);
  const [stopped, stop] = useState(false);
  const running = step < commands.length && !stopped;
  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(() => setStep(step + 1), 1150);
    return () => clearTimeout(timer);
  }, [step, running]);

  const resultByCallId = new Map<string, ToolResult>();
  const calls = commands.slice(0, step + Number(running)).map(([description, verb, frame], i): AgentEvent => {
    const callId = kind + i;
    if (i < step) resultByCallId.set(callId, {
      text: description, exitCode: 0, isError: false, durationMs: 180, structured: null, images: [],
      surface: kind === "browser" ? { kind, frame, title: description, url: viewer } :
        { kind, canvas: { project: "/workspace/handoffSDK", folder: sessionId, name: "Retry flow", archived: false } },
    });
    return { id: callId, seq: i + 1, sessionId, harness: "codex", ts: new Date(revision + i).toISOString(),
      turnId: kind, subagent: null, payload: { type: "tool_call_started", name: "Bash", toolType: "shell", callId,
        input: { command: `carbon ${kind} ${verb}`, description }, rawInput: null, title: null } };
  });
  return <div className="my-1 max-w-[461px]">
    <ChatSessionContext.Provider value={{ sessionId, cwd: "/workspace/handoffSDK" }}>
      <SurfaceCard settled={!running} group={{ kind: "tool_group", name: "Bash", calls, targets: 1, target: null,
        surface: kind, key: kind, agents: false }} resultByCallId={resultByCallId}/>
    </ChatSessionContext.Provider>
    {(running || stopped) && <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
      {stopped ? "Stopped" : `Step ${step + 1} of ${commands.length}`}
      <Button size="xs" variant="ghost" onClick={() => stop(!stopped)}>{stopped ? "Resume" : "Stop"}</Button>
    </div>}
  </div>;
}
