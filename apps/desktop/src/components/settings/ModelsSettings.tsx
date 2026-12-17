import { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import AgentIcon from "@/components/AgentIcon";
import { HostedLogins } from "@/components/cloud/HostedLogins";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { SelectField } from "@/components/ui/select-field";
import { useComposerPrefs } from "@/hooks/useComposerPrefs";
import { useEnabledNativeAgents } from "@/hooks/useEnabledAgents";
import { AGENT_NAMES, EFFORT_LABELS, rememberedModel, usableEffort, usableModel } from "@/lib/model";
import { invoke, LOCAL } from "@/lib/transport";
import { nativeMac, openCloudSettings, useCloudAccount, type Overview } from "@/lib/workspaceCloud";
import type { Model } from "@/types/events";
import { drawer } from "./ConnectionCard";

const models = {
  codex: ["gpt-6.1-sol", "gpt-6-astra", "gpt6_astra", "gpt-6-luna"],
  claude_code: ["opus", "sonnet", "haiku", "fable"],
};
type Agent = keyof typeof models;

export default function ModelsSettings() {
  const { overview, w } = useCloudAccount(true);
  if (!overview?.hosted || !overview.privateTasks || !w?.owner || !w.plan) {
    return <Button variant="outline" onClick={() => openCloudSettings.emit("cloudAccount")}>Open Cloud account</Button>;
  }
  return <Models key={JSON.stringify([overview.user.id, w.id])} overview={overview} workspace={w.id} />;
}

function Models({ overview, workspace }: { overview: Overview; workspace: string }) {
  const [initial, setInitial] = useState<Agent>();
  const [prefs, patch] = useComposerPrefs();
  const enabled = useEnabledNativeAgents();
  const { versions, macLogins, claudeSubscriptions } = overview;
  const connected: { agent: Agent; label: string; subscription: boolean }[] = [];
  if (macLogins && versions.chatgpt) connected.push({ agent: "codex", label: "ChatGPT subscription", subscription: true });
  if (macLogins && claudeSubscriptions && versions.claude_subscription) connected.push({ agent: "claude_code", label: "Claude subscription", subscription: true });
  if (versions.anthropic) connected.push({ agent: "claude_code", label: "Anthropic API key", subscription: false });
  const agents = [...new Set(connected.map(c => c.agent))].filter(a => enabled.includes(a));
  const selected = agents.find(a => a === prefs.harness);
  const manage = !!(overview.hosted?.setup && nativeMac && macLogins);
  return <div className="settings-stack text-ui">
    <section className="settings-section" data-setting="Defaults">
      <header><h2>Defaults</h2><p className="text-muted-foreground">New tasks on this Mac start with your last composer choices.</p></header>
      <div className="settings-card settings-rows">
        {agents.length ? <div className="flex flex-wrap items-center gap-2">
          <span className="mr-auto">New task</span>
          <SelectField size="sm" label="Default agent" placeholder="Choose agent" value={selected ?? null}
            options={agents.map(value => ({ value, label: AGENT_NAMES[value] }))} onChange={harness => patch({ harness })} />
          {selected && overview.privateModels && <ModelControls key={selected} agent={selected} />}
        </div> : <div className="text-muted-foreground">{connected.length ? "Turn on a connected agent in Agent settings." : "Connect an agent to choose a default model."}</div>}
      </div>
    </section>
    <section className="settings-section" data-setting="Your connections">
      <header><h2>Your connections</h2><p className="text-muted-foreground">Available to your private Cloud tasks.</p></header>
      <div className="settings-card settings-rows">
        <div className="flex items-center justify-between gap-2">
          {connected.length === 0 ? "No connections" : connected.length === 1 ? "1 connection" : `${connected.length} connections`}
          <Button size="sm" variant="outline" disabled={!manage}
            onClick={() => setInitial(versions.chatgpt && claudeSubscriptions ? "claude_code" : "codex")}><Plus />Add a connection</Button>
        </div>
        {connected.map(({ agent, label, subscription }) => <div key={label} className="flex items-center gap-3">
          <AgentIcon harness={agent} className="size-5" brand />
          <div className="mr-auto">{AGENT_NAMES[agent]}<p className="text-muted-foreground">{label}</p></div>
          {subscription && <Button size="sm" variant="outline" disabled={!manage} onClick={() => setInitial(agent)}>Manage</Button>}
        </div>)}
      </div>
    </section>
    <Dialog open={manage && !!initial} onOpenChange={open => { if (!open) setInitial(undefined); }}>
      <DialogContent className={`${drawer} content-start`}>
        <DialogTitle>Cloud connections</DialogTitle>
        <DialogDescription>{overview.user.email ?? overview.user.name}</DialogDescription>
        {initial && <HostedLogins overview={overview} workspace={workspace} initial={initial} manage done={() => setInitial(undefined)} />}
      </DialogContent>
    </Dialog>
  </div>;
}

function ModelControls({ agent }: { agent: Agent }) {
  const [prefs, patch] = useComposerPrefs();
  const [list, setList] = useState<Model[]>();
  useEffect(() => {
    let live = true;
    void invoke<Model[]>("list_models", { harness: agent }, LOCAL).then(rows => {
      if (live) setList(rows.filter(row => models[agent].includes(row.id)));
    }).catch(() => { if (live) setList([]); });
    return () => { live = false; };
  }, [agent]);
  if (!list?.length) return <span className="text-muted-foreground">{list ? "Models unavailable" : "Loading models…"}</span>;
  const id = usableModel(list, rememberedModel(prefs.modelByHarness, agent), agent);
  const model = list.find(m => m.id === id);
  const efforts = model?.efforts.filter(e => ["low", "medium", "high", "xhigh", "max"].includes(e) ||
    (e === "ultra" && agent === "codex" && id !== "gpt-6-luna")) ?? [];
  return <>
    <SelectField size="sm" label="Default model" value={id} options={list.map(m => ({ value: m.id, label: m.label }))}
      onChange={value => patch({ modelByHarness: { ...prefs.modelByHarness, [agent]: value } })} />
    {model && efforts.length > 0 && <SelectField size="sm" label="Default effort"
      value={usableEffort({ ...model, efforts }, prefs.effortByModel[id] ?? null, "high")}
      options={efforts.map(value => ({ value, label: EFFORT_LABELS[value] }))}
      onChange={value => patch({ effortByModel: { ...prefs.effortByModel, [id]: value } })} />}
  </>;
}
