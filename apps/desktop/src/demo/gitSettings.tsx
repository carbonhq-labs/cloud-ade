import { mockIPC } from "@tauri-apps/api/mocks";
import { useState, useSyncExternalStore } from "react";
import ReactDOM from "react-dom/client";
import AgentPreferences from "@/components/settings/AgentPreferences";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { firstPrompt } from "@/lib/agentPreferences";
import { usePrFeedbackSync } from "@/lib/prFeedback";
import { loadOverview, managedCloud, request, signOut, useCloudAccount } from "@/lib/workspaceCloud";
import "../App.css";
import "@/components/settings/settings.css";

/// What `set_pr_feedback` last carried to "this Mac", shown under the page.
let sent: unknown = null;
const listeners = new Set<() => void>();
mockIPC((cmd, payload) => {
  const { cmd: inner, args } = (payload ?? {}) as { cmd?: string; args?: { feedback?: unknown } };
  const name = cmd === "server_invoke" ? inner : cmd;
  if (name === "pr_bots_seen") return { coderabbitai: new Date(Date.now() - 2 * 3600e3).toISOString(), "github-actions": "2026-12-01T09:00:00Z" };
  if (name === "set_pr_feedback") {
    sent = args?.feedback ?? (payload as { feedback?: unknown })?.feedback;
    for (const l of listeners) l();
    return null;
  }
  if (name === "list_servers") return [];
  return null;
});

/// Signs up a fresh account on the local Carbon Cloud and gives it a paid workspace it administers.
async function signInAsAdmin() {
  const email = `admin-${Date.now()}@carbon.test`;
  await request("api/auth/sign-up/email", { email, password: "correct horse battery", name: "Matthieu" });
  await request("workspace", { name: "Matthieu's workspace" });
  const workspace = (await loadOverview()).workspaces[0].id;
  // The demo cloud's fixture billing confirms a checkout on a POST to its URL.
  const checkout = await request<{ url: string }>("checkout", { workspace, plan: "plus" });
  await fetch(new URL(checkout.url, import.meta.env.VITE_CARBON_CLOUD_URL), { method: "POST" });
  await loadOverview();
}

function Demo() {
  usePrFeedbackSync();
  const { w, overview } = useCloudAccount(true);
  const [error, setError] = useState("");
  const feedback = useSyncExternalStore(l => { listeners.add(l); return () => listeners.delete(l); }, () => sent);
  return <TooltipProvider><main className="h-dvh overflow-y-auto bg-background text-foreground">
    <div className="settings-page" data-page="git">
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <DemoThemeBar />
        {managedCloud ? <>
          <Button size="sm" onClick={() => signInAsAdmin().catch(e => setError(String(e)))}>Sign in as admin</Button>
          <Button size="sm" variant="ghost" onClick={() => void signOut()}>No workspace</Button>
        </> : <span className="text-muted-foreground">Set VITE_CARBON_CLOUD_URL to a local Carbon Cloud for the Org tab.</span>}
        {error && <span className="text-destructive">{error}</span>}
      </div>
      <header className="settings-heading">
        <h1>Git & pull requests</h1>
        <p className="text-ui text-muted-foreground">How the agent commits and handles pull requests</p>
      </header>
      <div className="settings-body">
        <AgentPreferences key={`${overview?.user.id}-${w?.id}`} section="git" />
      </div>
      <details className="mt-8 text-ui">
        <summary>What the agent and this Mac receive</summary>
        <pre className="mt-2 whitespace-pre-wrap">{JSON.stringify(feedback, null, 2)}</pre>
        <pre className="mt-2 whitespace-pre-wrap">{firstPrompt("Fix the login bug", overview?.user.id, "local:/demo", null, "0193f2a4-7b1c-7d3e-9f00-123456789abc")}</pre>
      </details>
    </div>
  </main></TooltipProvider>;
}

ReactDOM.createRoot(document.getElementById("root")!).render(<Demo />);
