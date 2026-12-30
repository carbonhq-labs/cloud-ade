import type { AgentAccounts, Harness } from "@/types/events";
import type { Overview } from "./workspaceCloud";

export function cloudAccountState(agent: AgentAccounts | null | undefined) {
  if (!agent || agent.error) return "unknown";
  if (!agent.installed) return "missing";
  if (agent.accounts.some((a) => a.state === "logged_in")) return "connected";
  if (agent.accounts.some((a) => a.state === "logged_out")) return "signed_out";
  // pi lists configured providers only. A fresh installation has no rows.
  return agent.harness === "pi" && !agent.accounts.length ? "signed_out" : "unknown";
}

export const cloudProviders = {
  codex: { name: "Codex", host: "chatgpt.com", title: "Connect your ChatGPT subscription",
    command: "codex login", remote: "codex login --device-auth",
    step: "Choose Sign in with ChatGPT. Complete the sign-in in your browser.",
    help: "https://developers.openai.com/codex/auth" },
  claude_code: { name: "Claude", host: "claude.ai", title: "Connect your Claude subscription",
    command: "claude auth login", remote: "claude auth login",
    step: "Choose your Claude subscription and follow the link in Terminal.",
    help: "https://code.claude.com/docs/en/authentication#generate-a-long-lived-token" },
  grok: { name: "Grok Build", host: "grok.com", title: "Connect your Grok account",
    command: "grok login", remote: "grok login --device-auth",
    step: "Open the link in Terminal and sign in with your Grok account.",
    help: "https://docs.grok.com/build/overview" },
  vibe: { name: "Mistral Vibe", host: "mistral.ai", title: "Connect your Mistral account",
    command: "vibe-acp --setup", remote: "vibe-acp --setup",
    step: "Choose browser sign-in and finish connecting your Mistral account.",
    help: "https://docs.mistral.ai/vibe/code/cli/" },
  pi: { name: "pi", host: "pi.dev", title: "Connect a subscription to pi",
    command: "pi", remote: "pi",
    step: "Type /login in pi, choose Sign in with an account, then select your provider and finish signing in.",
    help: "https://docs.pi.dev/latest/subscriptions" },
  fx: { name: "fx", host: "fx.sh", title: "Connect a subscription to fx",
    command: "fx login", remote: "fx login",
    step: "Choose your provider in Terminal and follow its sign-in instructions.",
    help: "https://fx.sh/docs/getting-started/authentication" },
  github: { name: "GitHub", host: "github.com", title: "Connect your GitHub account",
    command: "gh auth login --hostname github.com --git-protocol https --web",
    remote: "gh auth login --hostname github.com --git-protocol https --web",
    step: "Copy the one-time code from Terminal, open the link and authorize GitHub CLI.",
    help: "https://cli.github.com/manual/gh_auth_login" },
};

export type CloudProvider = keyof typeof cloudProviders;
export const providerIds = Object.keys(cloudProviders) as CloudProvider[];

/// ACP agents whose sign-in Carbon knows, beside the ones it runs itself.
export const acpSignIns = {
  "acp:antigravity-acp": { name: "Google Antigravity", host: "antigravity.google" },
  "acp:devin": { name: "Devin", host: "devin.ai" },
};
export type AcpSignIn = keyof typeof acpSignIns;

export const cloudAgentName = (harness: string): string | undefined =>
  cloudProviders[harness as CloudProvider]?.name ?? acpSignIns[harness as AcpSignIn]?.name;

/// The connection each agent saves for Cloud, on a service that lists it in `agentLogins`.
export const agentLogins = {
  grok: "grok_subscription", pi: "pi_keys", "acp:antigravity-acp": "antigravity", "acp:devin": "devin",
} as const;
export type LoginAgent = keyof typeof agentLogins;

export const offersAgentLogin = (overview: Overview, id: LoginAgent) => !!overview.agentLogins?.includes(agentLogins[id]);
/// One saved before the service stopped offering it can still be taken off.
export const takesAgentLogin = (overview: Overview, id: string): id is LoginAgent =>
  Object.hasOwn(agentLogins, id) && (offersAgentLogin(overview, id as LoginAgent) || !!overview.versions[agentLogins[id as LoginAgent]]);

/// What the service calls each saved sign-in when a thread starts on it.
const signIns = [
  { agent: "codex", harness: "codex", connection: "chatgpt", label: "Codex · ChatGPT subscription" },
  { agent: "claude_subscription", harness: "claude_code", connection: "claude_subscription", label: "Claude Code · Claude subscription" },
  { agent: "grok", harness: "grok", connection: "grok_subscription", label: "Grok Build · Grok subscription" },
  { agent: "pi", harness: "pi", connection: "pi_keys", label: "pi · API keys" },
  { agent: "pi_grok", harness: "pi", connection: "grok_subscription", label: "pi · Grok subscription" },
  { agent: "antigravity", harness: "acp:antigravity-acp", connection: "antigravity", label: "Google Antigravity" },
  { agent: "devin", harness: "acp:devin", connection: "devin", label: "Devin" },
] as const;

/// The sign-ins the reader has saved that this service still runs.
export function savedSignIns(overview: Overview) {
  if (!overview.macLogins) return [];
  return signIns.flatMap(signIn => {
    const { connection } = signIn;
    const version = overview.versions[connection];
    const runs = connection === "chatgpt" || (connection === "claude_subscription" ? overview.claudeSubscriptions : overview.agentLogins?.includes(connection));
    return runs && version ? [{ ...signIn, version }] : [];
  });
}

/// The agents a private Cloud thread can start on: Claude Code and Codex always, then the reader's own
/// that Cloud offers, and any saved there, which need not be turned on for this Mac.
export function cloudAgents(overview: Overview, enabled: Harness[]): Harness[] {
  const saved = new Set<string>(savedSignIns(overview).map(s => s.harness));
  const runs = (h: Harness) => h === "claude_code" || h === "codex" || saved.has(h) ||
    (Object.hasOwn(agentLogins, h) && offersAgentLogin(overview, h as LoginAgent));
  const own = enabled.filter(runs);
  return [...own, ...([...saved] as Harness[]).filter(h => !own.includes(h) && Object.hasOwn(agentLogins, h))];
}

export type CloudLoginSettings = { disabled: CloudProvider[]; codex: boolean; claude: boolean };
