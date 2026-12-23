import { useState } from "react";
import ReactDOM from "react-dom/client";
import AgentHandoffDialog from "@/components/composer/AgentHandoffDialog";
import LoginExpiredNotice from "@/components/composer/LoginExpiredNotice";
import RecoveryNotice from "@/components/composer/RecoveryNotice";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { continueAgentHandoff, type AgentHandoffRequest } from "@/lib/agentHandoff";
import { setSessions } from "@/lib/sessionStore";
import type { AgentAvailability, AgentEvent, Harness, RecoveryItem, SessionSnapshot } from "@/types/events";
import "../App.css";

const source = { sessionId: "example", harness: "claude_code", cwd: "/example/project", projectPath: "/example/project",
  title: "Review project notes", model: "opus", effort: null, permissionMode: "manual", fast: false, status: "idle" } as SessionSnapshot;
source.events = [
  { id: "prompt", sessionId: source.sessionId, harness: source.harness, subagent: null, payload: { type: "user_message", text: "Review the example notes and suggest a project name." } },
  { id: "answer", sessionId: source.sessionId, harness: source.harness, subagent: null, payload: { type: "assistant_text", text: "I will check the notes first.", block: null } },
] as AgentEvent[];
setSessions([source]);

const agents: AgentAvailability[] = ([
  ["claude_code", "Claude Code", true], ["codex", "Codex", true], ["pi", "pi", false],
  ["fx", "fx", false], ["vibe", "Mistral Vibe", false], ["grok", "Grok", false],
] as [Harness, string, boolean][]).map(([harness, label, available]) => ({
  harness, label, available, reason: available ? "" : "Not installed", installCommand: null, docsUrl: null,
  loginCommand: "claude auth login", loginHint: null,
}));
const interruption: RecoveryItem = { id: "example-interruption", kind: "session", sessionId: source.sessionId,
  sessionExists: true, title: source.title, reason: "The source agent stopped before the turn finished.", action: "resume", details: null };

let scenario: "login" | "interruption" = "login";
let recovered = false;
(window as unknown as { __TAURI_EVENT_PLUGIN_INTERNALS__: unknown }).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
(window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  transformCallback: () => 0,
  invoke: async (command: string, args: { cmd?: string }) => {
    const cmd = command === "server_invoke" ? args.cmd : command;
    if (cmd === "agent_availability") return agents;
    if (cmd === "list_acp_agents") return { agents: [], error: null };
    if (cmd === "list_models") return [{ id: "gpt-6.1-sol", label: "GPT-6.1 Sol" }, { id: "gpt-6.1-astra", label: "GPT-6.1 Astra" }];
    if (cmd === "list_work_recovery") return scenario === "interruption" && !recovered ? [interruption] : [];
    if (cmd === "recover_work") { recovered = true; return { state: "submitted" }; }
    if (cmd === "plugin:event|listen") return 0;
    if (cmd === "plugin:event|unlisten" || cmd === "open_login_terminal") return null;
    throw new Error(`demo: nothing stubbed for ${cmd}`);
  },
};

function Demo() {
  const [mode, setMode] = useState(scenario);
  const [request, setRequest] = useState<AgentHandoffRequest | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const chooseScenario = (next: typeof scenario) => { scenario = next; recovered = false; setResult(null); setMode(next); };
  const open = (reason: string, recoveryId?: string) => setRequest({ source, server: "local", mode: "manual", reason, recoveryId });
  return <TooltipProvider>
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-6 bg-background px-6 py-10 text-foreground">
      <div className="space-y-2"><h1 className="text-lg font-medium">Continue with another agent</h1><p className="text-ui text-muted-foreground">Example data. The agent switch and continuation are simulated.</p></div>
      <div className="flex gap-2">
        <Button variant={mode === "login" ? "secondary" : "ghost"} onClick={() => chooseScenario("login")}>Expired login</Button>
        <Button variant={mode === "interruption" ? "secondary" : "ghost"} onClick={() => chooseScenario("interruption")}>Interrupted work</Button>
      </div>
      <div className="rounded-xl border border-border p-4">
        <p className="mb-4 text-ui">Review the example notes and suggest a project name.</p>
        {result ? <p role="status" className="text-ui">{result}</p> : mode === "login" ?
          <LoginExpiredNotice agent={agents[0]} server="local" cwd={source.cwd} onHandled={() => {}} onHandoff={() => open("Claude Code isn't logged in.")} /> :
          <RecoveryNotice key={mode} sessionId={source.sessionId} server="local" busy={false} onHandoff={item => open(item.reason, item.id)} />}
      </div>
      {request && <AgentHandoffDialog session={request.source} server={request.server} reason={request.reason} recovery={!!request.recoveryId}
        onClose={() => setRequest(null)} onContinue={async choice => {
          const outcome = await continueAgentHandoff(request, choice,
            async (item, harness, mode, model) => ({ ...item, harness, model: model ?? "gpt-6.1-sol", permissionMode: mode }),
            async () => true);
          if (outcome.continuationError) throw Error(outcome.continuationError);
          setResult(`Continued with ${agents.find(agent => agent.harness === choice.harness)?.label ?? choice.harness}.`);
        }} />}
    </main>
    <DemoThemeBar />
  </TooltipProvider>;
}

ReactDOM.createRoot(document.getElementById("root")!).render(<Demo />);
