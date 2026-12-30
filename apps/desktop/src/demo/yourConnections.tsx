import { mockIPC } from "@tauri-apps/api/mocks";
import { useState } from "react";
import ReactDOM from "react-dom/client";
import { AccountList, useAccounts } from "@/components/settings/AccountsSettings";
import type { Action, Connection, ModelState } from "@/components/settings/modelConnections";
import YourConnections from "@/components/settings/YourConnections";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import type { Overview } from "@/lib/workspaceCloud";
import type { Account, AcpAgent, AgentAccounts, Harness } from "@/types/events";
import "../App.css";
import "@/components/settings/settings.css";

const flags = new URLSearchParams(location.search);
const empty = flags.has("empty");
const account = (label: string, detail: string | null, on = true, provider: string | null = null): Account => ({
  provider, label, state: on && !empty ? "logged_in" : "logged_out", detail, authType: null, canSignOut: true, canChangeMethod: false,
});
const agent = (harness: Harness, label: string, accounts: Account[], installed = true): AgentAccounts => ({
  harness, label, installed, accounts, loginHint: null, error: null, providerFreeform: harness === "pi",
  providers: harness === "pi" ? [{ id: "kimi-coding", label: "Kimi For Coding" }, { id: "opencode-go", label: "OpenCode Go" }] : [],
});
const agents = [
  agent("claude_code", "Claude Code", [account("Anthropic", "sam@example.com · max")]),
  agent("codex", "Codex", [account("OpenAI", "sam@example.com · plus")]),
  agent("pi", "pi", [account("OpenRouter", null, true, "openrouter")]),
  agent("fx", "fx", [account("Codex", null, false, "codex")]),
  agent("vibe", "Mistral Vibe", [], false),
  agent("grok", "Grok Build", [account("xAI", null, false)]),
];
const acp = (id: string, name: string, ready: boolean): AcpAgent => ({
  harness: `acp:${id}` as Harness, id, name, description: "", website: "https://example.com", icon: null, enabled: ready && !empty,
  custom: false, installed: ready, ready, supported: true, executable: id, args: [], package: null, runner: null, overridden: false, command: id,
});
const catalog = [acp("devin", "Devin", true), acp("antigravity-acp", "Google Antigravity", false)];

let polls = 0;
mockIPC((cmd, payload) => {
  const outer = (payload ?? {}) as { cmd?: string; args?: Record<string, unknown> };
  const name = cmd === "server_invoke" ? outer.cmd : cmd;
  const args = (cmd === "server_invoke" ? outer.args : payload) as Record<string, unknown>;
  switch (name) {
    case "agent_accounts": return agents;
    case "list_acp_agents": return { agents: [...catalog], error: null };
    case "set_acp_agent_enabled": {
      const at = catalog.findIndex(a => a.id === args.id);
      catalog[at] = { ...catalog[at], enabled: args.enabled as boolean };
      return null;
    }
    case "start_hosted_agent_login": polls = 0;
      return { id: "login", url: "https://example.com", code: args.provider === "grok_subscription" ? "ABCD-1234" : null };
    case "poll_hosted_login": return ++polls > 3 ? { pin: "device:1", label: "sam@example.com" } : null;
    case "hosted_login": return args.provider === "devin" ? null : { pin: "one", label: "Anthropic, OpenAI" };
    case "save_hosted_login": case "answer_hosted_login": return null;
    case "agent_auth_options": return [{ id: "api_key", label: "API key", needsKey: true, command: null, hint: null }];
    case "recheck_gh": return true;
    case "get_integrations": return { github: empty ? null : { userId: "sam" } };
    case "agent_availability": case "list_servers": return [];
    default: return null;
  }
});

const key = (id: string, name: string, provider: string, models: string[]): Connection =>
  ({ id, name, provider, models, baseUrl: "https://example.com/v1", headerNames: [], enabled: true });
const overview = { user: { id: "sam", email: "sam@example.com" }, claudeSubscriptions: true,
  macLogins: true, agentLogins: ["grok_subscription", "pi_keys", "antigravity", "devin"],
  versions: empty ? {} : { chatgpt: "one", github: "two", pi_keys: "three" } } as unknown as Overview;

function Demo() {
  const read = useAccounts("");
  const [state, setState] = useState<ModelState>({
    admin: true, organization: [], allowPersonal: !flags.has("off"), allowOverride: false, spread: false, fallback: "next", override: null, disabled: [],
    personal: empty ? [] : [key("a", "Kimi Code", "kimi", ["kimi-k2.5"]), key("b", "Google", "google", ["gemini-3-pro", "gemini-3-flash"])],
  });
  const change = async (action: Action) => {
    if (action.op === "save") {
      const { apiKey: _, headers, ...draft } = action.draft;
      const saved = { ...draft, id: action.id ?? crypto.randomUUID(), headerNames: headers.map(h => h.name), enabled: true };
      setState(s => ({ ...s, personal: [...s.personal.filter(c => c.id !== action.id), saved] }));
    } else if (action.op === "remove") setState(s => ({ ...s, personal: s.personal.filter(c => c.id !== action.id) }));
    else if (action.op === "toggle") setState(s => ({ ...s, personal: s.personal.map(c => c.id === action.id ? { ...c, enabled: !c.enabled } : c) }));
    else if (action.op === "policy") setState(s => ({ ...s, ...action.patch }));
  };
  const cloud = !flags.has("local");
  return <main className="h-dvh overflow-y-auto bg-background text-foreground">
    <div className="settings-page" data-page="models">
      <div className="mb-6"><DemoThemeBar /></div>
      <header className="settings-heading"><h1>Models</h1></header>
      <div className="settings-body"><div className="settings-stack">
        <YourConnections read={read} retryKeys={() => {}} cloud={cloud ? { overview, workspace: "one" } : undefined}
          keys={cloud ? { state, change, catalog: [], check: async () => ["model-one", "model-two"] } : undefined} />
        <section className="settings-section"><h2>Local agents</h2><AccountList read={read} /></section>
      </div></div>
    </div>
  </main>;
}

ReactDOM.createRoot(document.getElementById("root")!).render(<TooltipProvider><Demo /></TooltipProvider>);
