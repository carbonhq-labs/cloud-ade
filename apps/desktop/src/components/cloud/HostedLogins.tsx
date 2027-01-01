import { translate as tr, useLanguage } from "@/lib/i18n";
import { useEffect, useState } from "react";
import { Check, ChevronDown, Terminal } from "lucide-react";
import AgentIcon from "@/components/AgentIcon";
import GitHubIcon from "@/components/GitHubIcon";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import CloudClaudeSetup from "@/components/settings/CloudClaudeSetup";
import CommandChip from "@/components/settings/CommandChip";
import { acpSignIns, agentLogins, cloudAccountState, cloudAgentName, cloudProviders, providerIds, savedSignIns, takesAgentLogin, type AcpSignIn, type CloudProvider } from "@/lib/cloudAccounts";
import { invoke, LOCAL } from "@/lib/transport";
import { loadOverview, nativeMac, type Overview } from "@/lib/workspaceCloud";
import type { AcpAgent, AcpAgentCatalog, AgentAccounts } from "@/types/events";
import AgentCloudLogin from "./AgentCloudLogin";
import CodexDeviceLogin from "./CodexDeviceLogin";

type Props = { overview: Overview; workspace: string };
type Row = CloudProvider | AcpSignIn;
type Checked = { pin: string; label: string };
const endpoint = import.meta.env.VITE_CARBON_CLOUD_URL?.replace(/\/$/, "");

export function HostedLogins({ overview, workspace, done, initial }: Props & { done: () => void; initial?: CloudProvider }) {
  useLanguage();
  const [agents, setAgents] = useState<AgentAccounts[]>();
  const [extra, setExtra] = useState<AcpAgent[]>([]);
  const [active, setActive] = useState<Row | null>(initial ?? "github");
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
      setExtra(acp?.agents.filter(a => a.installed) ?? []);
    }).catch(() => { if (live) setError(tr("Couldn’t check your installed agents. Try again.")); });
    return () => { live = false; };
  }, [refresh, version, owner, initial]);

  if (!nativeMac) return <p>{tr("Open Carbon on your Mac to connect GitHub and your installed agents.")}</p>;
  const acp = (Object.keys(acpSignIns) as AcpSignIn[]).filter(id => !initial && takesAgentLogin(overview, id) && extra.some(a => a.harness === id));
  const ids: Row[] = [...providerIds.filter(id => initial ? id === initial : id === "github" || id === "codex" || (id === "claude_code" && overview.claudeSubscriptions) ||
    agents?.some(a => a.harness === id && a.installed)).sort((a, b) => Number(b === "github") - Number(a === "github")), ...acp];
  const onMac = extra.filter(a => !acp.some(id => id === a.harness)).map(a => a.name);
  function show(id: Row | null) {
    setActive(id);
    setDrawer(false);
    setCodexOpen(false);
    setError("");
    setChecked(undefined);
    setRemoving(false);
  }
  function next(id: Row) {
    if (initial) return done();
    show(ids[ids.indexOf(id) + 1] ?? null);
  }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await action(); }
    catch (e) { setError(typeof e === "string" && e.length < 150 ? e : tr("Couldn’t confirm the connection. Check your account and retry.")); }
    finally { setBusy(false); }
  }
  async function save(id: Row, provider: "github" | "chatgpt", pin: string | null) {
    await invoke("save_hosted_login", { endpoint, owner: overview.user.id, workspace, provider,
      previous: versions[provider] ?? null, checked: pin }, LOCAL);
    setChecked(undefined);
    setRemoving(false);
    const latest = await loadOverview();
    if (latest.user.id !== overview.user.id || !!latest.versions[provider] !== !!pin) throw new Error();
    if (pin) next(id);
  }

  return <fieldset disabled={busy} className="grid min-w-0 gap-3">
    {!initial && <p className="text-pretty text-muted-foreground">{tr("Start with GitHub, then choose which accounts to use in Cloud.")}</p>}
    <div className="min-w-0 divide-y divide-hairline rounded-lg border border-border">
      {ids.map(id => {
        const login = takesAgentLogin(overview, id) ? id : undefined;
        const card = cloudProviders[id as CloudProvider];
        const provider = id === "github" ? "github" : id === "codex" ? "chatgpt" : null;
        const isClaude = id === "claude_code" && !!overview.claudeSubscriptions;
        const saved = login ? versions[agentLogins[login]] : isClaude ? versions.claude_subscription : provider && versions[provider];
        const state = cloudAccountState(agents?.find(a => a.harness === id));
        const connected = !!saved && (!isClaude || !!label);
        const open = active === id;
        const locked = !initial && id !== "github" && !versions.github;
        return <div key={id}>
          <button type="button" className="flex w-full items-center gap-2 px-3 py-3 text-left hover:bg-foreground/4 disabled:opacity-60"
            aria-expanded={open} disabled={locked} onClick={() => {
              show(open ? null : id);
              if (!open && isClaude) setDrawer(true);
            }}>
            {id === "github" ? <GitHubIcon className="size-4" /> : <AgentIcon harness={id} brand className="size-4" />}
            <span className="mr-auto font-medium">{cloudAgentName(id)}</span>
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              {connected ? <><Check className="size-3.5" />{tr("Saved in Cloud")}</> :
                saved ? (label === undefined ? tr("Checking…") : tr("Reconnect")) :
                provider || login || isClaude ? tr("Connect") : state === "connected" ? tr("Signed in on Mac") : tr("Mac only")}
            </span>
            <ChevronDown className={open ? "size-4 rotate-180" : "size-4"} />
          </button>
          {open && isClaude && <div className="grid gap-2 px-3 pb-3">
            <p className="text-muted-foreground">{!saved ? tr("Use Claude Code with your own Claude subscription.") :
              label === undefined ? tr("Checking your Claude connection…") :
              label || tr("Reconnect Claude to start new Cloud machines.")}</p>
            {connected && <p className="text-xs text-muted-foreground">{tr("Keep Carbon open on this Mac while a new Cloud machine starts.")}</p>}
            <div className="flex gap-2">
              <Button type="button" size="sm" onClick={() => setDrawer(true)}>{saved ? tr("Manage Claude") : tr("Connect Claude")}</Button>
              {!initial && <Button type="button" size="sm" variant="ghost" onClick={() => next(id)}>{saved ? tr("Next") : tr("Skip for now")}</Button>}
            </div>
            <Dialog open={drawer} onOpenChange={setDrawer}>
              {drawer && <CloudClaudeSetup label={saved ? label ?? tr("Claude subscription") : null}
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
          {open && login && <div className="grid min-w-0 gap-2 px-3 pb-3">
            <AgentCloudLogin overview={overview} workspace={workspace} id={login} />
            <Button type="button" size="sm" variant="ghost" className="justify-self-start" onClick={() => next(id)}>{saved ? tr("Next") : tr("Skip for now")}</Button>
          </div>}
          {open && !isClaude && !login && <div className="grid min-w-0 gap-2 px-3 pb-3">
            {id !== "codex" && <>
              <CommandChip command={card.command} className="h-auto min-h-8 py-1 [&_code]:whitespace-normal [&_code]:break-words" />
              <p className="text-muted-foreground">{card.step}</p>
            </>}
            {id === "codex" && <p className="text-muted-foreground">{tr("Use your current Mac sign-in or connect a new account. Approving a new code changes the Codex account on this Mac. You’ll confirm Cloud access separately.")}</p>}
            <div className="flex flex-wrap gap-2">
              {id === "codex" ? <Button type="button" size="sm" onClick={() => {
                show("codex");
                setCodexOpen(true);
              }}>{saved ? tr("Reconnect Codex") : tr("Connect Codex")}</Button> :
              <Button type="button" size="sm" variant="outline" onClick={() => void run(async () => {
                setChecked(undefined);
                if (id === "github") await invoke("run_gh_login", { server: null }, LOCAL);
                else await invoke("open_login_terminal", { harness: id, cwd: "" }, LOCAL);
              })}><Terminal />{tr("Run in Terminal")}</Button>}
              <Button type="button" size="sm" variant="secondary" onClick={() => void run(async () => {
                setChecked(undefined);
                setRemoving(false);
                if (provider) {
                  const account = await invoke<Checked | null>("hosted_login", { provider }, LOCAL);
                  if (!account) return setError(id === "github" ? tr("Install GitHub CLI and finish signing in first.") :
                    tr("No eligible Codex sign-in on this Mac. Choose Connect Codex to sign in with ChatGPT."));
                  setChecked(account);
                } else {
                  const rows = await invoke<AgentAccounts[]>("agent_accounts", { cwd: "" }, LOCAL);
                  setAgents(rows);
                  if (cloudAccountState(rows.find(a => a.harness === id)) !== "connected") return setError(tr("Finish signing in on your Mac first."));
                  next(id);
                }
              })}>{id === "codex" ? tr("Check Mac sign-in") : tr("Check sign-in")}</Button>
            </div>
            {id === "codex" && codexOpen && <CodexDeviceLogin key={JSON.stringify([overview.user.id, workspace])}
              owner={overview.user.id} workspace={workspace} replacing={!!saved}
              close={() => setCodexOpen(false)} save={pin => save("codex", "chatgpt", pin)} />}
            <p className="text-xs text-pretty text-muted-foreground">{!provider
              ? tr("This login stays on your Mac. Carbon can’t carry it to hosted machines.")
              : id === "github" ? tr("Cloud saves your GitHub CLI token encrypted. Its permissions may cover more than this project. Your private machines use it to push and open pull requests as you.")
              : tr("Cloud saves an encrypted copy for your private Codex machines. Trusted project code can read it. Reconnect here when it expires. Your refresh token stays on this Mac.")}</p>
            {checked && provider && <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="wrap-anywhere">{checked.label}</span>
              <Button type="button" size="sm" onClick={() => void run(() => save(id, provider, checked.pin))}>
                {saved ? tr("Replace Cloud login") : tr("Use in Cloud")}</Button>
            </div>}
            {saved && provider && initial && <div className="grid gap-1">
              {removing && <p>{tr("Future tasks lose access. Existing machines may retain a copy until it expires.")}</p>}
              <Button type="button" variant="outline" size="sm" className="justify-self-start" onClick={() => {
                setChecked(undefined);
                if (removing) void run(() => save(id, provider, null));
                else setRemoving(true);
              }}>{removing ? tr("Confirm disconnect") : tr("Disconnect from Cloud")}</Button>
            </div>}
            {!initial && (id !== "github" || saved) && <Button type="button" size="sm" variant="ghost" className="justify-self-start"
              onClick={() => next(id)}>{saved || state === "connected" && !provider ? tr("Next") : tr("Skip for now")}</Button>}
          </div>}
        </div>;
      })}
    </div>
    {!initial && !agents && !error && <p role="status">{tr("Checking installed agents…")}</p>}
    {!initial && onMac.length > 0 && <p className="text-muted-foreground">{tr("Use each agent’s own sign-in for")} {onMac.join(", ")}{tr(". These ACP agents stay on your Mac.")}</p>}
    {!initial && !savedSignIns(overview).length && !versions.anthropic && <p className="text-muted-foreground">{tr("You can save a project now. Connect")} {overview.claudeSubscriptions ? tr("a Codex or Claude subscription") : "Codex"} {tr("to run private tasks.")}</p>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <div className="flex justify-end gap-2">
      {!initial && <Button type="button" variant="ghost" onClick={() => { show("github"); setRefresh(n => n + 1); }}>{tr("Check installed agents")}</Button>}
      <Button type="button" disabled={!initial && (!versions.github || !agents)} onClick={done}>{initial ? tr("Done") : tr("Continue to project")}</Button>
    </div>
  </fieldset>;
}
