import { useState } from "react";
import ReactDOM from "react-dom/client";
import UsageSettings from "@/components/settings/usage/UsageSettings";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import "../App.css";
import "@/components/settings/settings.css";

const states = ["Two years", "Records off", "Counting", "Older server"] as const;
let state: (typeof states)[number] = "Two years";
const HOUR = 3_600_000;
const now = Date.now();
const models = ["claude-opus-5-6", "claude-sonnet-5-6", "gpt-6.1-sol"];

/// Repeats between loads, so two screenshots can be compared.
function random(seed: number) {
  const x = Math.sin(seed * 9301 + 49297) * 233280;
  return x - Math.floor(x);
}

const sessions = Array.from({ length: 160 }, (_, i) => {
  const model = models[i % 3];
  const at = now - Math.floor(i * 4.6 * 24 * HOUR) - HOUR;
  const deleted = i % 11 === 4;
  return { id: "s" + i, title: deleted ? "" : ["Fix sign-in", "Update search", "Review the release", "Speed up the board"][i % 4], deleted, model,
    turns: [0, 1, 2].map(n => ({ at: at - n * HOUR, harness: model.startsWith("gpt") ? "codex" : "claude_code", usage: { model,
      inputTokens: Math.round(random(i + n) * 900_000), outputTokens: Math.round(random(i * 2 + n) * 90_000), cachedInputTokens: Math.round(random(i * 3 + n) * 9_000_000) } })).reverse() };
});
const quarter = Math.floor(now / HOUR * 4);
const runs = [
  { harness: "claude_code", starter: "other", cwd: "/code/shop/.claude/worktrees/brisk-fern", spent: Array.from({ length: 90 }, (_, i) =>
    i < 60 ? [quarter - i * 400, models[i % 2], 200_000, 40_000, 3_000_000, 100_000, 0] : [quarter - i * 400, "", 0, 0, 0, 0, 4_000_000]) },
  { harness: "codex", starter: "carbonSubagent", cwd: "/code/shop", spent: [[quarter - 120, "gpt-6.1-sol", 300_000, 20_000, 900_000, 0, 0]] },
];

Object.assign(window, { __TAURI_INTERNALS__: {
  invoke: async (command: string, args?: { cmd?: string; args?: { since: number }; since?: number }) => {
    const cmd = command === "server_invoke" ? args?.cmd : command;
    const since = args?.args?.since ?? args?.since ?? 0;
    if (cmd === "session_usage") return sessions.filter(s => s.turns.at(-1)!.at >= since);
    if (cmd === "subscription_usage") return [];
    if (cmd !== "outside_usage") return null;
    if (state === "Counting") return new Promise(() => {});
    if (state === "Older server") throw "unknown command: outside_usage";
    return state === "Records off" ? { readsAgentRecords: false, runs: [] } : { readsAgentRecords: true, runs };
  },
} });

function Demo() {
  const [pick, setPick] = useState(state);
  return (
    <TooltipProvider>
      <main className="min-h-screen bg-background p-10 text-foreground">
        <div className="mb-6 flex flex-wrap gap-2">
          {states.map(name => <Button key={name} size="sm" variant={name === pick ? "secondary" : "ghost"}
            onClick={() => { state = name; setPick(name); }}>{name}</Button>)}
        </div>
        <div className="settings-page" data-page="workspaceUsage"><UsageSettings key={pick} /></div>
        <DemoThemeBar />
      </main>
    </TooltipProvider>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(<Demo />);
