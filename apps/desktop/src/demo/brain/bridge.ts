import { HARNESS_ORDER } from "@/lib/model";
import type { SubscriptionUsage } from "@/types/events";

const soon = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const usage = (): SubscriptionUsage[] => [
  { harness: "claude_code", plan: "Max", checkedAt: new Date().toISOString(), unavailableReason: null, windows: [{ label: "5 hours", remainingPercent: 68, resetsAt: soon(3) }, { label: "Weekly", remainingPercent: 82, resetsAt: soon(60) }] },
  { harness: "codex", plan: "Pro", checkedAt: new Date().toISOString(), unavailableReason: null, windows: [{ label: "Weekly", remainingPercent: 91, resetsAt: soon(90) }] },
];
const FILES = ["src/billing/renewals.ts", "src/billing/plans.ts", "emails/renewal.mdx", "README.md"];
const PAGES = ["Pricing", "Getting a team started"].map((title, i) => ({ id: `page-${i}`, title, markdown: "", projectPaths: [], revision: 1 }));
const finds = (text: string, query: unknown) => text.toLowerCase().includes(String(query ?? "").toLowerCase());

/// Sent on `window` when a thread is renamed, since the menu asks the server and not its caller.
export const RENAMED = "brain:renamed";

/// Answers what the rail and the composer ask of the app. Loaded before both.
function answer(command: string, args: Record<string, unknown>): unknown {
  switch (command) {
    case "plugin:event|listen": return 1;
    case "subscription_usage": return usage();
    case "list_servers": case "list_issues": return [];
    case "local_server": return { id: "local", status: "connected" };
    case "agent_availability": return HARNESS_ORDER.map(harness => ({ harness, available: true }));
    case "get_integrations": return { github: { tracker: "github", userId: "matthieu", userName: "Matthieu", orgName: "github.com" }, linear: null };
    case "recheck_gh": return true;
    case "list_open_apps": case "list_mcp_servers": case "session_usage": return [];
    case "outside_usage": return { readsAgentRecords: true, runs: [] };
    case "mcp_server_status": return { statuses: [], extras: [], errors: [] };
    case "board_status": return { on: false, url: null, channels: 0, following: 0, working: 0, tokens: [] };
    case "has_worktree_setup": return true;
    case "list_worktrees": return [{ path: `${args.cwd}/.claude/worktrees/new-pricing`, branch: "new-pricing" }];
    case "search_files": return FILES.filter(path => finds(path, args.query)).map(path => ({ path, name: path.split("/").pop(), dir: path.slice(0, path.lastIndexOf("/") + 1) }));
    case "list_pages": return args.trashed ? [] : PAGES.filter(page => finds(page.title, args.query));
    case "read_page": return PAGES.find(page => page.id === args.id);
    case "rename_session": window.dispatchEvent(new CustomEvent(RENAMED, { detail: args })); return null;
    default: return null;
  }
}

Object.assign(window, {
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
  __TAURI_INTERNALS__: {
    transformCallback: () => 1,
    invoke: async (outer: string, args: Record<string, unknown> = {}) => outer === "server_invoke" ? answer(String(args.cmd), (args.args ?? {}) as Record<string, unknown>) : answer(outer, args),
  },
});
