import React, { useState } from "react";
import ReactDOM from "react-dom/client";

import AgentUpdatesCard from "@/components/AgentUpdatesCard";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { setBusyAgents, startAgentUpdateChecks } from "@/hooks/useAgentUpdates";
import type { AgentCheck, Harness } from "@/types/events";
import "../App.css";

/// The agent updates card, top right.
///
/// An update can't be looked at on a machine whose agents are current, so the
/// bridge answers one for each agent in `?agents=`, Claude Code, Codex and pi
/// by default. Update runs a fake install of 2.5s.
const LABELS: Partial<Record<Harness, string>> = { claude_code: "Claude Code", codex: "Codex", pi: "pi", fx: "fx", grok: "Grok" };
const params = new URLSearchParams(location.search);
let behind = (params.get("agents") ?? "claude_code,codex,pi").split(",") as Harness[];
let failing = params.has("fail");

localStorage.removeItem("ade.closedAgentUpdates");

function answer(cmd: string, args: { harness?: Harness }): unknown {
  if (cmd === "check_agent_updates") {
    return (Object.keys(LABELS) as Harness[]).map((harness): AgentCheck => ({
      harness,
      update: behind.includes(harness) ? { harness, label: LABELS[harness]!, current: "1.0.0", latest: "1.1.0" } : null,
    }));
  }
  if (cmd === "update_agent") {
    return new Promise((resolve, reject) => setTimeout(() => {
      if (failing) return reject("npm could not reach the registry");
      behind = behind.filter((h) => h !== args.harness);
      resolve(null);
    }, 2500));
  }
  if (cmd === "update_agent_in_terminal") return null;
  throw new Error(`demo: nothing stubbed for ${cmd}`);
}

(window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  invoke: async (cmd: string, args: { cmd?: string; args?: { harness?: Harness }; harness?: Harness }) =>
    cmd === "server_invoke" ? answer(args.cmd!, args.args ?? {}) : answer(cmd, args ?? {}),
};

// The real first check waits 30s after launch; this page has nothing to wait on.
const realTimeout = window.setTimeout;
window.setTimeout = ((fn: () => void) => realTimeout(fn, 0)) as typeof window.setTimeout;
startAgentUpdateChecks();
window.setTimeout = realTimeout;

function Demo() {
  const [busy, setBusy] = useState(false);
  const [fail, setFail] = useState(failing);
  return (
    <TooltipProvider>
      <div className="flex min-h-screen flex-col items-start gap-4 bg-background p-10 text-foreground">
        <DemoThemeBar />
        <Button variant="outline" onClick={() => { setBusyAgents(busy ? [] : ["pi"]); setBusy(!busy); }}>
          {busy ? "Finish the pi thread" : "Start a pi thread"}
        </Button>
        <Button variant="outline" onClick={() => { failing = !fail; setFail(!fail); }}>
          {fail ? "Let updates work" : "Make updates fail"}
        </Button>
      </div>
      <AgentUpdatesCard />
    </TooltipProvider>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <Demo />
  </React.StrictMode>,
);
