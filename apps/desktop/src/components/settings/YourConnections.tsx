import { useTranslate } from "@/lib/i18n";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, Plus } from "lucide-react";
import AgentIcon from "@/components/AgentIcon";
import GitHubIcon from "@/components/GitHubIcon";
import AgentCloudLogin from "@/components/cloud/AgentCloudLogin";
import { HostedLogins } from "@/components/cloud/HostedLogins";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { setAgentEnabled, useEnabledAgents } from "@/hooks/useEnabledAgents";
import { loadAcpAgents, setAcpAgentEnabled, useAcpAgents, useAcpAgentStatus } from "@/lib/acpAgents";
import { acpSignIns, agentLogins, cloudProviders, takesAgentLogin } from "@/lib/cloudAccounts";
import { AGENT_NAMES } from "@/lib/model";
import { LOCAL_MACHINE, LOCAL_MACHINE_LOWER } from "@/lib/platform";
import { invoke, LOCAL } from "@/lib/transport";
import type { Overview } from "@/lib/workspaceCloud";
import type { Account, AcpAgent, Harness } from "@/types/events";
import { AccountList, CONNECTION_AGENTS, GithubAccount, type useAccounts } from "./AccountsSettings";
import { AgentRow } from "./AgentsSettings";
import { SettingsHeaderSlot } from "./headerAction";
import { Endpoint, frame, plans, ProviderIcon, ProviderList, providerOf, type Provider, type SignIn } from "./ModelConnectionDrawer";
import type { Action, Connection, Draft, ModelState } from "./modelConnections";
import { ConnectionRow, connectionCount, useModelAction } from "./OrganizationModels";
import SettingRow from "./SettingRow";

/// Coding plans pi can run on this computer, by what pi calls each.
const PI_PLANS: Record<string, string> = { kimi: "kimi-coding", opencode: "opencode-go" };
/// Agents that take their own sign-in when a thread first needs one.
const ACP: Record<string, { name: string; host: string }> = acpSignIns;

/// What search can name here whether or not it is connected.
const ROWS = [...CONNECTION_AGENTS.map(h => AGENT_NAMES[h]), "GitHub", ...Object.values(ACP).map(a => a.name),
  ...plans.filter(p => PI_PLANS[p.id]).map(p => p.name)].join("|");

type Cloud = { overview: Overview; workspace: string };
type Keys = {
  state: ModelState;
  catalog: string[];
  change: (action: Action) => Promise<void>;
  check: (draft: Draft, id?: string) => Promise<string[]>;
};
/// `managed` came from a row, so there is no picker behind it to go back to.
type View = { signIn: string; managed?: boolean } | { provider: Provider; initial?: Connection } | "picker";
type Row = SignIn & { harness?: Harness; detail: string; where: string };

/// Everything the reader's agents run on: accounts signed in to, then keys pasted in.
export default function YourConnections({ read, cloud, keys, keysError, retryKeys }: {
  read: ReturnType<typeof useAccounts>;
  /// Only where a sign-in can be saved for Cloud.
  cloud?: Cloud;
  /// `null` while the workspace's are loading, absent without a workspace.
  keys?: Keys | null;
  keysError?: string;
  retryKeys: () => void;
}) {
  const tr = useTranslate();
  const [view, setView] = useState<View>();
  const add = useRef<HTMLButtonElement>(null);
  const opener = useRef<Element | null>(null);
  const shown = !!view;
  // The dialog has no trigger of its own, so nothing else puts focus back.
  useEffect(() => {
    if (!shown) return;
    const from = opener.current;
    const fallback = add.current;
    return () => {
      (from instanceof HTMLElement && from.isConnected ? from : fallback)?.focus();
    };
  }, [shown]);
  function open(view: View) {
    opener.current = document.activeElement;
    setView(view);
  }
  const enabled = useEnabledAgents();
  const acp = useAcpAgents();
  const { busy, error, run } = useModelAction(keys?.change);
  const { agents, github } = read;
  const state = keys?.state;
  const versions = cloud?.overview.versions;
  const savesToCloud = (id: string) => id === "codex" || id === "github" || id === "claude_code" && !!cloud?.overview.claudeSubscriptions;
  const login = (id: string) => cloud && takesAgentLogin(cloud.overview, id) ? id : undefined;
  function saved(id: string) {
    const agent = login(id);
    return !!(agent ? versions?.[agentLogins[agent]] : id === "codex" ? versions?.chatgpt : id === "github" ? versions?.github
      : id === "claude_code" && cloud?.overview.claudeSubscriptions && versions?.claude_subscription);
  }
  const where = (here: boolean, inCloud: boolean) =>
    !cloud ? "" : !here ? "Cloud only" : inCloud ? `${LOCAL_MACHINE} and Cloud` : `${LOCAL_MACHINE} only`;

  function row(id: string, name: string, host: string, icon: ReactNode, accounts: Account[] | null, harness?: Harness, failed = false): Row {
    const inCloud = saved(id);
    // Not read yet, or not readable: nothing is known about this computer either way.
    if (!accounts) return { id, name, host, icon, harness, connected: inCloud, where: "Saved in Cloud",
      detail: failed ? tr("Couldn’t check {{0}}", LOCAL_MACHINE_LOWER) : tr("Checking {{0}}…", LOCAL_MACHINE_LOWER) };
    // A check that failed is not a sign-out, so the row stays and says so.
    const known = accounts.filter(a => a.state !== "logged_out");
    const onHere = known.length > 0 || failed;
    const detail = failed || known.some(a => a.state === "unknown") ? "Couldn’t check this sign-in"
      : harness === "pi" ? known.map(a => a.label).join(", ")
      : known[0]?.detail ?? known[0]?.authType ?? "";
    return { id, name, host, icon, harness, detail, connected: inCloud || onHere,
      where: where(onHere, inCloud) };
  }
  const signIns: Row[] = [
    ...CONNECTION_AGENTS.map(h => {
      const agent = agents?.find(a => a.harness === h);
      return row(h, AGENT_NAMES[h], cloudProviders[h as "codex"].host, <AgentIcon harness={h} brand className="size-5" />,
        agents && (agent?.accounts ?? []), h, agents ? !!agent?.error : !!read.error);
    }),
    row("github", "GitHub", "github.com", <GitHubIcon className="size-5" />,
      github.account === null ? null : github.account ? [github.account] : [], undefined, github.account === null && !!github.error),
    ...Object.entries(ACP).map(([id, { name, host }]) => {
      const agent = acp.find(a => a.harness === id);
      const here = !!agent?.enabled;
      return { id, name, host, icon: <AgentIcon harness={id as Harness} brand className="size-5" />, connected: here || saved(id),
        detail: here && !agent.installed ? tr("Not installed") : "", where: where(here, saved(id)) };
    }),
  ];
  const connected = signIns.filter(s => s.connected);
  const personal = state?.personal ?? [];
  const allowed = !!state?.allowPersonal;
  const pi = agents?.find(a => a.harness === "pi");
  const holds = (provider: string) => !!pi?.accounts.some(a => a.provider === provider && a.state !== "logged_out");
  const checking = agents === null && !read.error || github.account === null && !github.error || keys === null && !keysError;
  const close = () => { setView(undefined); void read.refresh(); };
  const back = () => setView("picker");
  // Without a workspace there is nowhere to keep a key but pi's own store.
  const offered = keys === undefined ? plans.filter(p => PI_PLANS[p.id]) : allowed ? undefined : [];

  function saveHere(provider: string) {
    const off = (note: string) => ({ on: false, note });
    if (!agents) return off(read.error ? "Couldn’t check pi, which runs these models here." : "Checking pi…");
    if (!pi?.installed) return off("Install pi to run these models here.");
    // A pi that couldn't be read may hold a sign-in, so saving over it is asked for, never assumed.
    const replaces = !!pi.error || holds(provider);
    return { on: !replaces, note: replaces ? "Replaces any sign-in pi already has for this provider."
      : "Also saves the key in pi, which runs these models here.",
      save: (key: string) => invoke<void>("add_agent_account", { harness: "pi", provider, auth: "api_key", key }, LOCAL) };
  }

  function drawer(view: View) {
    if (view === "picker") return <ProviderList signIns={signIns} chooseSignIn={signIn => setView({ signIn })}
      choose={provider => setView({ provider })} offered={offered}
      note={state ? allowed ? undefined : tr("Your organization has turned off your own coding plans and API keys.")
        : keys === null ? keysError ? tr("Couldn’t load coding plans and API keys.") : tr("Loading coding plans and API keys…") : undefined} />;
    if ("signIn" in view) {
      const { id, name, icon, harness } = signIns.find(s => s.id === view.signIn)!;
      const agent = login(id);
      return <Panel title={name} icon={icon} back={view.managed ? undefined : back}>
        {id in ACP ? <AcpPanel agent={acp.find(a => a.harness === id)} close={close} />
          : harness ? <AccountList read={read} only={LOCAL} focusAgent={harness} /> : <GithubAccount github={github} />}
        {cloud && (agent || savesToCloud(id)) && <section className="space-y-2">
          <h3 className="font-medium">Cloud</h3>
          {agent ? <AgentCloudLogin {...cloud} id={agent} /> : <HostedLogins {...cloud} initial={id as "codex"} done={close} />}
        </section>}
        {harness && <PickerSwitch harness={harness} enabled={enabled} />}
      </Panel>;
    }
    const { provider, initial } = view;
    const inPi = PI_PLANS[provider.id];
    if (!keys) return <Panel title={provider.name} icon={<ProviderIcon provider={provider.id} />} back={back}>
      <p className="text-muted-foreground">{tr("pi runs these models on")} {LOCAL_MACHINE_LOWER}.
        {holds(inPi) && tr(" A new key replaces the sign-in pi already has for this provider.")}</p>
      <AccountList read={read} only={LOCAL} focusAgent="pi" provider={inPi} />
    </Panel>;
    return <Endpoint provider={provider} initial={initial} back={back} close={close} catalog={keys.catalog}
      check={draft => keys.check(draft, initial?.id)}
      save={draft => keys.change({ op: "save", scope: "personal", id: initial?.id, draft })}
      saveHere={inPi ? saveHere(inPi) : undefined} />;
  }

  return <fieldset disabled={busy} className="min-w-0 text-ui wrap-anywhere">
    <section className="settings-section" data-setting="Your connections" data-setting-rows={ROWS}>
      <header>
        <h2>{tr("Your connections")}</h2>
        <p className="text-muted-foreground">{tr("Accounts, coding plans and API keys your agents use.")}</p>
      </header>
      {error && <p role="alert" className="px-4 text-destructive">{error}</p>}
      <div className="settings-card settings-rows">
        <div className="flex min-h-14 items-center justify-between gap-2">
          {checking ? tr("Checking connections…") : connectionCount(connected.length + personal.length + (versions?.anthropic ? 1 : 0))}
          <Button size="icon-sm" variant="ghost" aria-label={tr("Add a connection")} ref={add} onClick={() => open("picker")}><Plus /></Button>
        </div>
        {connected.map(({ id, name, icon, harness, detail, where }) => {
          const on = !!harness && enabled.includes(harness);
          return <div key={id} data-setting={name} className="flex items-center gap-3">
            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted">{icon}</span>
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{name}</p>
              <p className="truncate text-muted-foreground">{[detail, where].filter(Boolean).join(" · ")}</p>
            </div>
            <Button size="sm" variant="outline" aria-label={tr("Manage {{0}}", name)} onClick={() => open({ signIn: id, managed: true })}>{tr("Manage")}</Button>
            {harness && <Switch aria-label={tr("Show {{0}} in the agent picker", name)} checked={on}
              disabled={on && enabled.length === 1} onCheckedChange={value => setAgentEnabled(harness, value)} />}
          </div>;
        })}
        {versions?.anthropic && <div className="flex items-center gap-3">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted"><ProviderIcon provider="anthropic" className="size-5" /></span>
          {tr("Anthropic API key")}
        </div>}
        {personal.map((connection, index) => <ConnectionRow key={connection.id} connection={connection}
          first={index === 0} last={index === personal.length - 1} run={run} editable={allowed} personal
          edit={() => open({ provider: providerOf(connection), initial: connection })} />)}
        {state && <SettingRow label="Spread usage across my subscriptions" id="spread-usage"
          description={tr("Spread threads across your keys and plans for the same model. Each thread keeps the one it starts with.")}>
          <Switch id="spread-usage" disabled={!allowed} checked={allowed && state.spread}
            onCheckedChange={spread => run({ op: "policy", patch: { spread } })} />
        </SettingRow>}
        {(read.error || github.error) && <p role="alert" className="text-destructive">{read.error ?? github.error}</p>}
        {keysError && <div role="alert" className="flex items-center justify-between gap-2">
          {keysError} <Button size="sm" onClick={retryKeys}>{tr("Retry")}</Button>
        </div>}
      </div>
    </section>
    <Dialog open={!!view} onOpenChange={open => { if (!open) close(); }}>{view && drawer(view)}</Dialog>
  </fieldset>;
}

function Panel({ title, icon, back, children }: { title: string; icon: ReactNode; back?: () => void; children: ReactNode }) {
  const tr = useTranslate();
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  return <DialogContent className={frame}>
    <div className="flex items-center gap-2 px-5 py-4 pr-11">
      {back && <Button variant="ghost" size="icon-sm" className="-ml-2" aria-label={tr("Back to connections")} onClick={back}><ChevronLeft /></Button>}
      {icon}
      <DialogTitle className="truncate text-sm">{title}</DialogTitle>
      <DialogDescription className="sr-only">{tr("Connect")} {title} {tr("or change its sign-in.")}</DialogDescription>
      <div ref={setSlot} className="ml-auto flex" />
    </div>
    <div className="space-y-5 overflow-y-auto px-5 pt-2 pb-5">
      <SettingsHeaderSlot.Provider value={slot}>{children}</SettingsHeaderSlot.Provider>
    </div>
  </DialogContent>;
}

function PickerSwitch({ harness, enabled }: { harness: Harness; enabled: Harness[] }) {
  const tr = useTranslate();
  const on = enabled.includes(harness);
  return <SettingRow id="connection-picker" label="Show in the agent picker"
    description={on && enabled.length === 1 ? tr("At least one agent has to stay on.") : tr("Turn off to hide it when you start a thread.")}>
    <Switch id="connection-picker" checked={on} disabled={on && enabled.length === 1}
      onCheckedChange={value => setAgentEnabled(harness, value)} />
  </SettingRow>;
}

/// An agent whose sign-in is its own. Connecting it is adding it to the picker.
function AcpPanel({ agent, close }: { agent?: AcpAgent; close: () => void }) {
  const tr = useTranslate();
  const { loading, error } = useAcpAgentStatus();
  const [failure, setFailure] = useState("");
  const recheck = <Button size="sm" variant="outline" disabled={loading} onClick={() => void loadAcpAgents(true)}>
    {loading ? tr("Checking…") : tr("Check again")}
  </Button>;
  if (!agent) return <>
    <p role="status" className="text-muted-foreground">{error ?? (loading ? tr("Looking for this agent…") : tr("This agent isn’t available right now."))}</p>
    {recheck}
  </>;
  const { harness, enabled, ready } = agent;
  async function set(on: boolean) {
    setFailure("");
    try {
      await setAcpAgentEnabled(harness, on);
      close();
    } catch (reason) { setFailure(String(reason)); }
  }
  return <>
    <div className="settings-card p-4"><AgentRow agent={agent} server={LOCAL} onRemove={async () => {}} /></div>
    <p className="text-muted-foreground">{tr("Runs on")} {LOCAL_MACHINE_LOWER} {tr("with")} {agent.name}{tr("’s own sign-in. If you aren’t signed in yet, it asks on your first thread.")}</p>
    {failure && <p role="alert" className="text-destructive">{failure}</p>}
    <div className="flex justify-end gap-2">
      {!ready && recheck}
      {enabled ? <Button size="sm" variant="outline" onClick={() => void set(false)}>{tr("Disconnect")}</Button>
        : <Button size="sm" disabled={!ready} onClick={() => void set(true)}>{tr("Connect")}</Button>}
    </div>
  </>;
}
