import { useTranslate } from "@/lib/i18n";
import { useEffect, useState } from "react";
import { ArrowLeft, ChevronRight, Laptop, Plus, Server, Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { LOCAL_MACHINE, LOCAL_MACHINE_LOWER } from "@/lib/platform";
import { useLocalServer, useServers } from "@/lib/servers";
import { useMoveOptions } from "@/lib/threadMoves";
import { invoke, LOCAL } from "@/lib/transport";
import { localOnlyBuild, useCloudAccount, transferScope } from "@/lib/workspaceCloud";
import PairPhoneDialog from "./PairPhoneDialog";
import ServersSettings, { AddServer, Dot, statusOf } from "./ServersSettings";

export default function DevicesSettings({ reveal }: { reveal?: string }) {
  const tr = useTranslate();
  const remotes = useServers().filter(s => !s.id.startsWith("cloud-"));
  const local = useLocalServer();
  const [name, rename] = useState(LOCAL_MACHINE);
  const [adding, add] = useState(false);
  const [pairing, pair] = useState(false);
  const [picked, pick] = useState("");
  const { overview, w } = useCloudAccount(true);
  const scope = transferScope(overview?.user.id ?? "", w?.id ?? "");
  const { checkpoints, automatic, update, message } = useMoveOptions(scope);
  useEffect(() => {
    void invoke<string>("local_machine_name", {}, LOCAL).then(value => {
      if (value && value !== "Carbon server") rename(value);
    }).catch(() => {});
  }, []);
  useEffect(() => { pick(reveal === "Remote access" ? LOCAL : ""); }, [reveal]);
  if (picked) return <div className="settings-stack">
    <Button className="self-start" size="sm" variant="ghost" onClick={() => pick("")}><ArrowLeft />{tr("Your devices")}</Button>
    <ServersSettings initial={picked} reveal={reveal === "Remote access" ? reveal : undefined} />
  </div>;
  const devices = [local,...remotes];
  return <div className="settings-stack device-settings">
    <section className="settings-section" data-setting="Your devices">
      <header><h2>{tr("Your devices")}</h2><p>{tr("The machines you paired to this organization")}</p></header>
      <div className="settings-card settings-rows">
        <div className="flex items-center justify-between">{devices.length} {devices.length === 1 ? tr("device") : tr("devices")}
          <Button size="icon-sm" className="-mr-2" data-setting="Add server" variant="ghost" aria-label={tr("Add device")} onClick={() => add(true)}><Plus /></Button>
        </div>
        {devices.map((s,i) => {
          const status = s ? statusOf(s) : { tone:"busy" as const, label:tr("Connecting…") };
          const Icon = i ? Server : Laptop;
          return <button key={s?.id ?? LOCAL} className="flex w-full items-center gap-3 text-left hover:bg-foreground/5" onClick={() => pick(i && s ? s.id : LOCAL)}>
            <span className="grid size-8 shrink-0 place-items-center rounded-md bg-foreground/8"><Icon className="size-4" /></span>
            <span className="truncate">{i ? s?.name : name}
              <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground"><Dot tone={status.tone} className="size-1.5" />{status.label}{!i && ", " + LOCAL_MACHINE_LOWER}</span>
            </span>
            <ChevronRight className="ml-auto size-3 text-muted-foreground" />
          </button>;
        })}
        <div className="flex items-center gap-3" data-setting="Pair an iPhone">
          <span className="grid size-8 shrink-0 place-items-center rounded-md bg-foreground/8"><Smartphone className="size-4" /></span>
          <span className="min-w-0">{tr("Pair an iPhone")}
            <span className="mt-0.5 block text-xs text-muted-foreground">{tr("Scan a QR code in Carbon for iOS to reach")} {LOCAL_MACHINE_LOWER}{tr("’s sessions")}</span>
          </span>
          <Button size="sm" className="ml-auto" variant="secondary" aria-label={tr("Pair an iPhone")} onClick={() => pair(true)}>{tr("Pair")}</Button>
        </div>
      </div>
    </section>
    {!localOnlyBuild && !!w?.plan && <section className="settings-section" data-setting="Moving threads">
      <header><h2>{tr("Moving threads")}</h2><p>{tr("How a device thread’s workspace moves between this device and the cloud")}</p></header>
      <div className="settings-card settings-rows">
        <label className="flex items-center justify-between gap-6" data-setting="Cloud checkpoints">
          <span>{tr("Cloud checkpoints")}<span className="mt-0.5 block text-muted-foreground">{tr("Keep an encrypted Cloud copy of conversations and uncommitted changes for 24 hours in linked private projects. Carbon respects .gitignore so you can continue a thread while this device is offline.")}</span></span>
          <Switch aria-label={tr("Cloud checkpoints")} checked={!!checkpoints} disabled={!w?.modelSettings} onCheckedChange={on => update({ checkpoints: on ? Date.now() : 0 })} />
        </label>
        <label className="flex items-center justify-between gap-6">
          <span>{tr("Let Carbon move threads between this device and the cloud")}<span className="mt-0.5 block text-muted-foreground">{tr("If the local agent is missing, the thread offers to continue in Cloud on a metered machine. Finished work returns in a new worktree when commits match.")}</span></span>
          <Switch aria-label={tr("Let Carbon move threads")} checked={automatic} disabled={!w?.modelSettings} onCheckedChange={automatic => update({ automatic })} />
        </label>
      </div>
      {!w?.modelSettings ? <p className="px-4 text-muted-foreground">{tr("Connect a hosted workspace to move threads.")}</p> :
        message && <p role="status" className="px-4 text-muted-foreground">{message}</p>}
    </section>}
    {pairing && <PairPhoneDialog onClose={() => pair(false)} />}
    {adding && <AddServer onClose={() => add(false)} />}
  </div>;
}
