import { setBoardEnabled } from "@/lib/board/enabled";
import { mockIPC } from "@tauri-apps/api/mocks";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import SettingsPage, { type SettingsTab } from "@/components/SettingsPage";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { useIntegrations } from "@/hooks/useIntegrations";
import { SERVICES } from "@/lib/integrationCatalog";
import type { IntegrationsView, McpApp, McpServerEntry, McpSource, Project } from "@/types/events";
import "../App.css";

// `?gh=missing|out`, `?linear=off`, `?projects=none`, `?mcp=many` start in the other states.
const params = new URLSearchParams(location.search);
const gh = params.get("gh");
let linear = params.get("linear") !== "off";
const view = (): IntegrationsView => ({
  githubError: null,
  github: gh ? null : { tracker: "github", userId: "matthieu-pm", userName: "Matthieu", orgName: "github.com" },
  linear: linear ? { tracker: "linear", userId: "u1", userName: "Matthieu", orgName: "Carbon" } : null,
});

const project = (name: string, remote: string | null): Project => ({
  path: `/Users/demo/carbon/${name}`, name, folders: [], icon: null, color: null, pinned: false, space: null,
  lastSelected: new Date().toISOString(), remote,
});
const projects = params.get("projects") === "none" ? [] : [
  project("ade", "github.com/carbonhq-labs/ade"),
  project("carbon-cloud-rehearsal", "github.com/carbonhq-labs/carbon-cloud-rehearsal"),
  project("ade-review", "github.com/carbonhq-labs/carbon-cloud-rehearsal"),
  project("cloud-ade", "github.com/carbonhq-labs/cloud-ade"),
  project("dotfiles", "github.com/matthieu-pm/dotfiles"),
  project("notes", null),
];

const paper: McpServerEntry = { name: "paper", transport: "http", url: "https://mcp.paper.design", command: null, args: [], env: [], headers: [], enabled: true, inherited: false };
const sources: McpSource[] = [{ id: "carbon:", file: "carbon", owner: "claude_code", readers: ["claude_code", "codex"], project: null,
  path: "/Users/demo/.carbon/mcp.json", label: "Carbon", servers: [paper], error: null, transports: ["stdio", "http", "sse"] }];
const signedIn = new Set(["paper"]);
if (params.get("mcp") === "many") {
  sources.push({ ...sources[0], id: "carbon:/Users/demo/carbon/ade", project: "/Users/demo/carbon/ade",
    servers: [{ ...paper, name: "neon", url: "https://mcp.neon.tech/mcp" }] });
  const at = (name: string, url: string, more: Partial<McpServerEntry> = {}): McpServerEntry => ({ ...paper, name, url, ...more });
  sources[0].servers.push(
    at("sentry", "https://mcp.sentry.dev/mcp"),
    at("my-supabase", "https://mcp.supabase.com/mcp?project_ref=demo"),
    at("render", "https://mcp.render.com/mcp", { headers: [{ name: "Authorization", value: "Bearer bad" }] }),
    at("notion", "https://notion.internal.example/mcp"),
    at("vercel", "https://mcp.vercel.com", { enabled: false }),
  );
  signedIn.add("my-supabase");
}
/// A key holding "bad" is refused; a browser service waits for its sign-in.
const demoStatus = (s: McpServerEntry) => {
  const how = SERVICES.find(service => service.url === s.url)?.connect.how;
  if (how === "browser" || how === "app" || !how) return signedIn.has(s.name) ? "connected" : "needs_auth";
  return s.headers.some(h => h.value.includes("bad")) ? "needs_auth" : "connected";
};
let polls = 0;
const badApps = new Set<string>();
/// Apps whose provider shows its own error and never calls back.
const lostApps = new Set<string>();

// Only the bridge is faked; the page, hooks and rows are shipping code.
mockIPC(async (command, payload) => {
  if (command.startsWith("plugin:opener|")) return;
  const request = payload as { cmd: string; args: Record<string, unknown> };
  const { cmd, args } = command === "server_invoke" ? request : { cmd: command, args: payload as Record<string, unknown> };
  switch (cmd) {
    case "list_servers": case "list_open_apps": return [];
    case "local_server": case "transcription_status": return null;
    case "get_integrations": return view();
    case "recheck_gh": return gh !== "missing";
    case "run_gh_login": return;
    case "connect_linear": linear = true; return view();
    case "disconnect_linear": linear = false; return view();
    case "board_status": return { on: true, url: null, channels: 4, following: 1, working: 0, tokens: [] };
    case "board_overview": return { state: "on", channels: [], counts: { inbox: 0, threads: 0, mentions: 0, tasks: 0 } };
    case "list_mcp_servers": return structuredClone(sources);
    case "mcp_server_status": return { statuses: sources[0].servers.map(s => ({ owner: "claude_code", project: null, name: s.name,
      status: demoStatus(s) })), extras: [], errors: [] };
    case "start_mcp_login": polls = 0; return { id: String(args.name), url: "https://example.com/sign-in" };
    case "mcp_login_status": if (++polls < 3 || lostApps.has(String(args.id))) return { status: "waiting" };
      if (badApps.has(String(args.id))) return { status: "failed", message: "Sign-in was refused. Try again." }; signedIn.add(String(args.id)); return { status: "complete" };
    case "logout_mcp_server": signedIn.delete(String(args.name)); return;
    case "save_mcp_server": {
      const name = (args.server as McpServerEntry).name;
      if ((args.app as McpApp | null)?.clientId.includes("bad")) badApps.add(name); else badApps.delete(name);
      if ((args.app as McpApp | null)?.clientId.includes("lost")) lostApps.add(name); else lostApps.delete(name);
      sources[0].servers = [...sources[0].servers.filter(s => s.name !== (args.server as McpServerEntry).name), args.server as McpServerEntry];
      return;
    }
    case "remove_mcp_server": sources[0].servers = sources[0].servers.filter(s => s.name !== args.name); return;
  }
  console.log("unmocked", cmd, args);
  return null;
}, { shouldMockEvents: true });

const noop = () => {};

function Demo() {
  const [tab, setTab] = useState<SettingsTab>("integrations");
  const integrations = useIntegrations(true);
  return (
    <div className="flex h-screen flex-col">
      <DemoThemeBar />
      <div className="min-h-0 flex-1">
        <SettingsPage open onClose={noop} tab={tab} onTabChange={setTab} rail={null} navigation={null}
          fullscreen projects={projects}
          autoHidePanel={false} onAutoHidePanelChange={noop} panelSide="right" onPanelSideChange={noop}
          integrations={integrations} updateStatus={null} updateManual="idle" updateBlocked={false}
          onCheckUpdates={noop} onInstallUpdate={noop} updateChannel="stable" onBetaUpdatesChange={noop} cwd="" />
      </div>
    </div>
  );
}

// Board is an experiment, off until switched on.
void setBoardEnabled(true, []).catch(() => {});
createRoot(document.getElementById("root")!).render(<TooltipProvider><Demo /></TooltipProvider>);
