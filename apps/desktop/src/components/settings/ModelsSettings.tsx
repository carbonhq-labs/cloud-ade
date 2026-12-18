import { useEffect, useState } from "react";
import AgentIcon from "@/components/AgentIcon";
import GitHubIcon from "@/components/GitHubIcon";
import { HostedLogins } from "@/components/cloud/HostedLogins";
import ModelSelector from "@/components/composer/ModelSelector";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { useComposerPrefs } from "@/hooks/useComposerPrefs";
import { setAgentEnabled, useEnabledAgents } from "@/hooks/useEnabledAgents";
import { isAcp } from "@/lib/acpAgents";
import { cacheFxModels, readFxModelCache, recordFxPick, repairFxModel } from "@/lib/fxModelPrefs";
import { AGENT_NAMES, rememberedModel, usableEffort, usableModel } from "@/lib/model";
import { invoke, listen, LOCAL } from "@/lib/transport";
import { request, loadOverview, nativeMac, useCloudAccount, type Overview } from "@/lib/workspaceCloud";
import type { Harness, Model } from "@/types/events";
import OrganizationModels from "./OrganizationModels";
import type { ModelState } from "./modelConnections";
import AccountsSettings from "./AccountsSettings";
import { drawer } from "./ConnectionCard";

export default function ModelsSettings({ cwd = "" }: { cwd?: string }) {
  const { overview, w } = useCloudAccount(true);
  const shared = nativeMac && overview?.hosted?.setup && overview.privateTasks && overview.macLogins && w?.owner && w.plan;
  return <div className="settings-stack">
    <section className="settings-section" data-setting="Defaults">
      <header><h2>Defaults</h2><p className="text-muted-foreground">New threads start with your last composer choices.</p></header>
      <div className="settings-card settings-rows">
        <div className="flex flex-wrap items-center justify-between gap-2" data-setting="New Thread">
          <span>New Thread</span>
          <DefaultModel />
        </div>
      </div>
    </section>
    {shared && <SharedConnections key={JSON.stringify([overview.user.id, w.id])} overview={overview} workspace={w.id} />}
    {overview && w?.modelSettings && <WorkspaceModels key={JSON.stringify([overview.user.id, w.id])} workspace={w.id} />}
    <section className="settings-section" data-setting={shared ? "Local agents" : "Your connections"}>
      <h2>{shared ? "Local agents" : "Your connections"}</h2>
      <AccountsSettings cwd={cwd} shared={shared ? { claude: !!overview.claudeSubscriptions } : undefined} />
    </section>
  </div>;
}

type SavedModels = ModelState & { revision: string };

async function configure<T>(workspace: string, models: object) {
  const { ticket } = await request<{ ticket: string }>("onboarding/setup", { workspace, models: true });
  return request<T>("provision", { models }, ticket);
}

function WorkspaceModels({ workspace }: { workspace: string }) {
  const [state, set] = useState<SavedModels>();
  const [details, list] = useState<Model[]>([]);
  const [error, fail] = useState("");
  const [generation, refresh] = useState(0);
  useEffect(() => {
    let live = true;
    fail("");
    void configure<SavedModels>(workspace, { op: "read" }).then(result => {
      if (live) set(result);
    }).catch(e => { if (live) fail(e.message); });
    void Promise.all(["claude_code", "codex"].map(harness =>
      invoke<Model[]>("list_models", { harness }, LOCAL).catch(() => [])))
      .then(rows => { if (live) list(rows.flat().filter(Boolean)); });
    return () => { live = false; };
  }, [workspace, generation]);
  if (error) return <div role="alert">{error} <Button size="sm" onClick={() => refresh(n => n + 1)}>Retry</Button></div>;
  if (!state) return <p role="status">Loading model connections…</p>;
  const revision = state.revision;
  return <OrganizationModels state={state} details={details} catalog={details.map(m => m.id)}
    change={async action => {
      try {
        set(await configure<SavedModels>(workspace, { ...action, revision }));
        void loadOverview().catch(() => fail("Refresh to see your new model choices."));
      } catch (e) {
        if ((e as { status?: number }).status === 409) refresh(n => n + 1);
        throw e;
      }
    }}
    check={async (draft, id) => (await configure<{ models: string[] }>(workspace, { op: "check", draft, id, revision })).models} />;
}

function DefaultModel() {
  const [prefs, patch] = useComposerPrefs();
  const enabled = useEnabledAgents(LOCAL);
  const harness = enabled.includes(prefs.harness) ? prefs.harness : enabled[0];
  const [result, setResult] = useState<{ harness: Harness; models: Model[] }>();
  const [generation, reload] = useState(0);
  const refresh = () => reload(n => n + 1);
  useEffect(() => {
    const off = listen("models_changed", ({ server }) => { if (server === LOCAL) refresh(); });
    return () => { void off.then(stop => stop()).catch(() => {}); };
  }, []);
  useEffect(() => {
    if (isAcp(harness)) return;
    let live = true;
    void invoke<Model[]>("list_models", { harness }, LOCAL).catch(() => []).then(models => {
      if (!live) return;
      if (harness === "fx" && models) cacheFxModels(models);
      setResult({ harness, models: models ?? [] });
    });
    return () => { live = false; };
  }, [harness, generation]);
  const models = result?.harness === harness ? result.models : [];
  const remembered = rememberedModel(prefs.modelByHarness, harness);
  const id = harness === "fx" ? repairFxModel(models, remembered) : usableModel(models, remembered, harness);
  const model = models.find(m => m.id === id);
  const saved = prefs.effortByModel[id] ?? null;
  return <div data-setting="Default model">
    <ModelSelector server={LOCAL} harness={harness} models={models} modelId={id}
      effort={model ? usableEffort(model, saved, "high") : saved}
      fast={prefs.fast} fastNote={null} onFastChange={fast => patch({ fast })}
      isNewSession busy={false} loadingModels={!isAcp(harness) && result?.harness !== harness}
      onHarnessChange={harness => patch({ harness })}
      onChange={(modelId, effort) => {
        if (harness === "fx") recordFxPick(models[0]?.provider, modelId);
        patch({ harness, modelByHarness: { ...prefs.modelByHarness, [harness]: modelId },
          ...(effort && { effortByModel: { ...prefs.effortByModel, [modelId]: effort } }) });
      }}
      onRefreshModels={() => void invoke("refresh_models", {}, LOCAL).catch(() => {}).then(refresh)}
      onReloadModels={refresh}
      onSeedProvider={provider => {
        const cached = readFxModelCache()[provider];
        if (cached?.length) setResult({ harness: "fx", models: cached });
      }} />
  </div>;
}

type SharedProvider = "codex" | "claude_code" | "github";

function SharedConnections({ overview, workspace }: { overview: Overview; workspace: string }) {
  const [initial, setInitial] = useState<SharedProvider>();
  const enabled = useEnabledAgents();
  const { versions, claudeSubscriptions } = overview;
  const rows: SharedProvider[] = ["codex"];
  if (claudeSubscriptions) rows.push("claude_code");
  rows.push("github");
  return <section className="settings-section" data-setting="Your connections">
    <header><h2>Your connections</h2><p className="text-muted-foreground">Connect once for this Mac and Cloud.</p></header>
    <div className="settings-card settings-rows">
      {rows.map(id => {
        const label = id === "github" ? "GitHub" : AGENT_NAMES[id];
        const saved = id === "github" ? versions.github : id === "codex" ? versions.chatgpt : versions.claude_subscription;
        const on = id !== "github" && enabled.includes(id);
        return <div key={id} data-setting={label} className="flex items-center gap-3">
          {id === "github" ? <GitHubIcon className="size-5" /> : <AgentIcon harness={id} className="size-5" brand />}
          <div className="mr-auto">{label}
            <p className="text-muted-foreground">{saved ? "Saved in Cloud" : "Not connected to Cloud"}</p>
          </div>
          <Button size="sm" variant="outline" aria-label={`${saved ? "Manage" : "Connect"} ${label}`}
            onClick={() => setInitial(id)}>{saved ? "Manage" : "Connect"}</Button>
          {id !== "github" && <Switch aria-label={`Show ${label} in the agent picker`} checked={on}
            disabled={on && enabled.length === 1} onCheckedChange={value => setAgentEnabled(id, value)} />}
        </div>;
      })}
      {versions.anthropic && <div className="flex items-center gap-3">
        <AgentIcon harness="claude_code" className="size-5" brand />Anthropic API key
      </div>}
    </div>
    <Dialog open={!!initial} onOpenChange={open => { if (!open) setInitial(undefined); }}>
      <DialogContent className={`${drawer} content-start`}>
        <DialogTitle>Connections</DialogTitle>
        <DialogDescription>{overview.user.email ?? overview.user.name}</DialogDescription>
        {initial && <HostedLogins overview={overview} workspace={workspace} initial={initial} manage done={() => setInitial(undefined)} />}
      </DialogContent>
    </Dialog>
  </section>;
}
