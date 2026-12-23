import { useEffect, useState } from "react";
import { Check, ChevronDown, Terminal } from "lucide-react";
import AgentIcon from "@/components/AgentIcon";
import GitHubIcon from "@/components/GitHubIcon";
import { Button, ButtonBase } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import CloudClaudeSetup from "@/components/settings/CloudClaudeSetup";
import CommandChip from "@/components/settings/CommandChip";
import { cloudAccountState, cloudProviders, providerIds, type CloudProvider } from "@/lib/cloudAccounts";
import { invoke, LOCAL } from "@/lib/transport";
import { loadOverview, nativeMac, type Overview } from "@/lib/workspaceCloud";
import type { AcpAgentCatalog, AgentAccounts } from "@/types/events";
import CodexDeviceLogin from "./CodexDeviceLogin";

type Props = { overview: Overview; workspace: string };
type Checked = { pin: string; label: string };
const endpoint = import.meta.env.VITE_CARBON_CLOUD_URL?.replace(/\/$/, "");

export function ManageLogins(props: Props) {
  const [open, setOpen] = useState(false);
  return <Dialog open={open} onOpenChange={setOpen}>
    <Button type="button" variant="outline" onClick={() => setOpen(true)}>Cloud connections</Button>
    <DialogContent className="grid max-h-[90dvh] w-[94vw] grid-cols-1 gap-4 overflow-y-auto text-ui">
      <DialogTitle>Cloud connections</DialogTitle>
      <DialogDescription>{props.overview.user.email ?? props.overview.user.name}</DialogDescription>
      {open && <HostedLogins {...props} done={() => setOpen(false)} manage />}
    </DialogContent>
  </Dialog>;
}

export function HostedLogins({ overview, workspace, done, manage, initial }: Props & { done: () => void; manage?: boolean; initial?: CloudProvider }) {
  const [agents, setAgents] = useState<AgentAccounts[]>();
  const [extra, setExtra] = useState<string[]>([]);
  const [active, setActive] = useState<CloudProvider | null>(initial ?? "github");
  const [checked, setChecked] = useState<Checked>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [drawer, setDrawer] = useState(false);
  const [codexOpen, setCodexOpen] = useState(false);
  const [claude, setClaude] = useState<{ owner: string; version: string; label: string | null }>();
  const [removing, setRemoving] = useState(false);
  const { versions } = overview;
  const owner = overview.user.id;
  const version = versions.claude_subscription;
  const label = claude && claude.owner === owner && claude.version === version ? claude.label : undefined;

  useEffect(() => {
    if (!nativeMac) return;
    let live = true;
    setError("");
    setClaude(undefined);
    if (version) void invoke<string | null>("hosted_claude_label", { owner, endpoint, version }, LOCAL)
      .catch(() => null)
      .then(label => { if (live) setClaude({ owner, version, label }); });
    if (initial) return () => { live = false; };
    void Promise.all([
      invoke<AgentAccounts[]>("agent_accounts", { cwd: "" }, LOCAL),
      invoke<AcpAgentCatalog>("list_acp_agents", { recheck: true }, LOCAL).catch(() => null),
    ]).then(([rows, acp]) => {
      if (!live) return;
      setAgents(rows);
      setExtra(acp?.agents.filter(a => a.installed).map(a => a.name) ?? []);
    }).catch(() => { if (live) setError("Couldn’t check your installed agents. Try again."); });
    return () => { live = false; };
  }, [refresh, version, owner, initial]);

  if (!nativeMac) return <p>Open Carbon on your Mac to connect GitHub and your installed agents.</p>;
  const ids = providerIds.filter(id => initial ? id === initial : id === "github" || id === "codex" || (id === "claude_code" && overview.claudeSubscriptions) ||
    agents?.some(a => a.harness === id && a.installed)).sort((a, b) => Number(b === "github") - Number(a === "github"));
  function show(id: CloudProvider | null) {
    setActive(id);
    setDrawer(false);
    setCodexOpen(false);
    setError("");
    setChecked(undefined);
    setRemoving(false);
  }
  function next(id: CloudProvider) {
    if (initial) return done();
    show(manage ? null : ids[ids.indexOf(id) + 1] ?? null);
  }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await action(); }
    catch (e) { setError(typeof e === "string" && e.length < 150 ? e : "Couldn’t confirm the connection. Check your account and retry."); }
    finally { setBusy(false); }
  }
  async function save(id: CloudProvider, provider: "github" | "chatgpt", pin: string | null) {
    await invoke("save_hosted_login", { endpoint, owner: overview.user.id, workspace, provider,
      previous: versions[provider] ?? null, checked: pin }, LOCAL);
    setChecked(undefined);
    setRemoving(false);
    const latest = await loadOverview();
    if (latest.user.id !== overview.user.id || !!latest.versions[provider] !== !!pin) throw new Error();
    if (pin) next(id);
  }

  return <fieldset disabled={busy} className="grid min-w-0 gap-3">
    {!manage && <p className="text-pretty text-muted-foreground">Start with GitHub, then choose which accounts to use in Cloud.</p>}
    <div className="min-w-0 divide-y divide-hairline rounded-lg border border-border">
      {ids.map(id => {
        const card = cloudProviders[id];
        const provider = id === "github" ? "github" : id === "codex" ? "chatgpt" : null;
        const isClaude = id === "claude_code" && !!overview.claudeSubscriptions;
        const saved = isClaude ? versions.claude_subscription : provider && versions[provider];
        const state = cloudAccountState(agents?.find(a => a.harness === id));
        const connected = !!saved && (!isClaude || !!label);
        const open = active === id;
        const locked = !manage && id !== "github" && !versions.github;
        return <div key={id}>
          <ButtonBase type="button" className="flex w-full items-center gap-2 px-3 py-3 text-left hover:bg-foreground/4 disabled:opacity-60"
            aria-expanded={open} disabled={locked} onClick={() => {
              show(open ? null : id);
              if (!open && isClaude) setDrawer(true);
            }}>
            {id === "github" ? <GitHubIcon className="size-4" /> : <AgentIcon harness={id} className="size-4" />}
            <span className="mr-auto font-medium">{card.name}</span>
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              {connected ? <><Check className="size-3.5" />Saved in Cloud</> :
                saved ? (label === undefined ? "Checking…" : "Reconnect") :
                provider || isClaude ? "Connect" : state === "connected" ? "Signed in on Mac" : "Mac only"}
            </span>
            <ChevronDown className={open ? "size-4 rotate-180" : "size-4"} />
          </ButtonBase>
          {open && isClaude && <div className="grid gap-2 px-3 pb-3">
            <p className="text-muted-foreground">{!saved ? "Use Claude Code with your own Claude subscription." :
              label === undefined ? "Checking your Claude connection…" :
              label || "Reconnect Claude to start new Cloud machines."}</p>
            {connected && <p className="text-xs text-muted-foreground">Keep Carbon open on this Mac while a new Cloud machine starts.</p>}
            <div className="flex gap-2">
              <Button type="button" size="sm" onClick={() => setDrawer(true)}>{saved ? "Manage Claude" : "Connect Claude"}</Button>
              {!manage && <Button type="button" size="sm" variant="ghost" onClick={() => next(id)}>{saved ? "Next" : "Skip for now"}</Button>}
            </div>
            <Dialog open={drawer} onOpenChange={setDrawer}>
              {drawer && <CloudClaudeSetup label={saved ? label ?? "Claude subscription" : null}
                back={() => setDrawer(false)} cancel={() => setDrawer(false)}
                done={() => { setDrawer(false); next(id); }}
                hosted={async (token, name) => {
                  await invoke("save_hosted_login", { endpoint, owner: overview.user.id, workspace,
                    provider: "claude_subscription", previous: saved ?? null, token, label: name, checked: null }, LOCAL);
                  await loadOverview();
                  setRefresh(n => n + 1);
                }} />}
            </Dialog>
          </div>}
          {open && !isClaude && <div className="grid min-w-0 gap-2 px-3 pb-3">
            {id !== "codex" && <>
              <CommandChip command={card.command} className="h-auto min-h-8 py-1 [&_code]:whitespace-normal [&_code]:break-words" />
              <p className="text-muted-foreground">{card.step}</p>
            </>}
            {id === "codex" && <p className="text-muted-foreground">Use your current Mac sign-in or connect a new account. Approving a new code changes the Codex account on this Mac. You’ll confirm Cloud access separately.</p>}
            <div className="flex flex-wrap gap-2">
              {id === "codex" ? <Button type="button" size="sm" onClick={() => {
                show("codex");
                setCodexOpen(true);
              }}>{saved ? "Reconnect Codex" : "Connect Codex"}</Button> :
              <Button type="button" size="sm" variant="outline" onClick={() => void run(async () => {
                setChecked(undefined);
                if (id === "github") await invoke("run_gh_login", { server: null }, LOCAL);
                else await invoke("open_login_terminal", { harness: id, cwd: "" }, LOCAL);
              })}><Terminal />Run in Terminal</Button>}
              <Button type="button" size="sm" variant="secondary" onClick={() => void run(async () => {
                setChecked(undefined);
                setRemoving(false);
                if (provider) {
                  const account = await invoke<Checked | null>("hosted_login", { provider }, LOCAL);
                  if (!account) return setError(id === "github" ? "Install GitHub CLI and finish signing in first." :
                    "No eligible Codex sign-in on this Mac. Choose Connect Codex to sign in with ChatGPT.");
                  setChecked(account);
                } else {
                  const rows = await invoke<AgentAccounts[]>("agent_accounts", { cwd: "" }, LOCAL);
                  setAgents(rows);
                  if (cloudAccountState(rows.find(a => a.harness === id)) !== "connected") return setError("Finish signing in on your Mac first.");
                  next(id);
                }
              })}>{id === "codex" ? "Check Mac sign-in" : "Check sign-in"}</Button>
            </div>
            {id === "codex" && codexOpen && <CodexDeviceLogin key={JSON.stringify([overview.user.id, workspace])}
              owner={overview.user.id} workspace={workspace} replacing={!!saved}
              close={() => setCodexOpen(false)} save={pin => save("codex", "chatgpt", pin)} />}
            <p className="text-xs text-pretty text-muted-foreground">{!provider
              ? "This login stays on your Mac. Carbon can’t carry it to hosted machines."
              : id === "github" ? "Cloud saves your GitHub CLI token encrypted. Its permissions may cover more than this project. Machines get repository access through Carbon."
              : "Cloud saves an encrypted copy for your private Codex machines. Trusted project code can read it. Reconnect here when it expires. Your refresh token stays on this Mac."}</p>
            {checked && provider && <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="wrap-anywhere">{checked.label}</span>
              <Button type="button" size="sm" onClick={() => void run(() => save(id, provider, checked.pin))}>
                {saved ? "Replace Cloud login" : "Use in Cloud"}</Button>
            </div>}
            {saved && provider && manage && <div className="grid gap-1">
              {removing && <p>Future tasks lose access. Existing machines may retain a copy until it expires.</p>}
              <Button type="button" variant="outline" size="sm" className="justify-self-start" onClick={() => {
                setChecked(undefined);
                if (removing) void run(() => save(id, provider, null));
                else setRemoving(true);
              }}>{removing ? "Confirm disconnect" : "Disconnect from Cloud"}</Button>
            </div>}
            {!manage && (id !== "github" || saved) && <Button type="button" size="sm" variant="ghost" className="justify-self-start"
              onClick={() => next(id)}>{saved || state === "connected" && !provider ? "Next" : "Skip for now"}</Button>}
          </div>}
        </div>;
      })}
    </div>
    {!initial && !agents && !error && <p role="status">Checking installed agents…</p>}
    {!initial && extra.length > 0 && <p className="text-muted-foreground">Use each agent’s own sign-in for {extra.join(", ")}. These ACP agents stay on your Mac.</p>}
    {!manage && !versions.chatgpt && !versions.claude_subscription && !versions.anthropic && <p className="text-muted-foreground">You can save a project now. Connect {overview.claudeSubscriptions ? "a Codex or Claude subscription" : "Codex"} to run private tasks.</p>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <div className="flex justify-end gap-2">
      {!initial && <Button type="button" variant="ghost" onClick={() => { show("github"); setRefresh(n => n + 1); }}>Check installed agents</Button>}
      <Button type="button" disabled={!manage && (!versions.github || !agents)} onClick={done}>{manage ? "Done" : "Continue to project"}</Button>
    </div>
  </fieldset>;
}
