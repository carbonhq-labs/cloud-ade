import { useTranslate } from "@/lib/i18n";
import { useEffect, useState, type ComponentProps } from "react";
import { ProviderSettings } from "@/components/cloud/Connections";
import ModelSelector from "@/components/composer/ModelSelector";
import { useComposerPrefs } from "@/hooks/useComposerPrefs";
import { useEnabledAgents } from "@/hooks/useEnabledAgents";
import { isAcp } from "@/lib/acpAgents";
import { cacheFxModels, readFxModelCache, recordFxPick, repairFxModel } from "@/lib/fxModelPrefs";
import { rememberedModel, usableEffort, usableModel } from "@/lib/model";
import { invoke, listen, LOCAL } from "@/lib/transport";
import { request, loadOverview, nativeMac, useCloudAccount, useCloudPlan } from "@/lib/workspaceCloud";
import type { Harness, Model } from "@/types/events";
import OrganizationModels from "./OrganizationModels";
import { AccountList, useAccounts } from "./AccountsSettings";
import type { Action, Draft, ModelState } from "./modelConnections";
import YourConnections from "./YourConnections";

export default function ModelsSettings({ cwd = "" }: { cwd?: string }) {
  const tr = useTranslate();
  const { overview, w } = useCloudAccount(true);
  const hasPlan = useCloudPlan();
  const read = useAccounts(cwd);
  const cloud = nativeMac && overview?.hosted?.setup && overview.privateTasks && overview.macLogins && w?.owner && w.plan
    ? { overview, workspace: w.id } : undefined;
  const scope = overview && JSON.stringify([overview.user.id, w?.id]);
  return <div className="settings-stack">
    <section className="settings-section" data-setting="Defaults">
      <header><h2>{tr("Defaults")}</h2><p className="text-muted-foreground">{tr("New threads start with your last composer choices.")}</p></header>
      <div className="settings-card settings-rows">
        <div className="flex flex-wrap items-center justify-between gap-2" data-setting="New Thread">
          <span>{tr("New Thread")}</span>
          <DefaultModel />
        </div>
      </div>
    </section>
    {overview && w?.modelSettings
      ? <WorkspaceConnections key={scope} workspace={w.id} read={read} cloud={cloud} />
      : <YourConnections key={scope} read={read} cloud={cloud} retryKeys={() => {}} />}
    {hasPlan && <ProviderSettings />}
    <section className="settings-section" data-setting="Local agents">
      <h2>{tr("Local agents")}</h2>
      <AccountList read={read} />
    </section>
  </div>;
}

type SavedModels = ModelState & { revision: string };

async function configure<T>(workspace: string, models: object) {
  const { ticket } = await request<{ ticket: string }>("onboarding/setup", { workspace, models: true });
  return request<T>("provision", { models }, ticket);
}

/// The reader's connections and the workspace's, which are read and changed as one.
function WorkspaceConnections({ workspace, read, cloud }: Pick<ComponentProps<typeof YourConnections>, "read" | "cloud"> & { workspace: string }) {
  const [state, set] = useState<SavedModels>();
  const [details, list] = useState<Model[]>([]);
  const [error, fail] = useState("");
  const [generation, refresh] = useState(0);
  const [saving, setSaving] = useState(false);
  const retry = () => refresh(n => n + 1);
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
  const revision = state?.revision;
  const keys = state && {
    state, catalog: details.map(m => m.id),
    change: async (action: Action) => {
      setSaving(true);
      try {
        set(await configure<SavedModels>(workspace, { ...action, revision }));
        void loadOverview().catch(() => fail("Refresh to see your new model choices."));
      } catch (e) {
        if ((e as { status?: number }).status === 409) retry();
        throw e;
      } finally { setSaving(false); }
    },
    check: async (draft: Draft, id?: string) =>
      (await configure<{ models: string[] }>(workspace, { op: "check", draft, id, revision })).models,
  };
  // Both halves save against one revision, so a change to either holds the other.
  return <fieldset disabled={saving} className="contents">
    <YourConnections read={read} cloud={cloud} keys={keys ?? null} keysError={error} retryKeys={retry} />
    {keys && <OrganizationModels {...keys} details={details} />}
  </fieldset>;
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
