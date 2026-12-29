import { useState } from "react";
import { Check, Download, Trash2 } from "./icons";

import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import SettingRow from "@/components/settings/SettingRow";
import Spinner from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { machinesOf } from "@/lib/projectMachines";
import { cn } from "@/lib/utils";
import Upkeep from "./Upkeep";
import { COMPANY, count, number, PLANS, short, type PlanId } from "./data";
import { Guarded, Meter, RowButton, SettingsSection, SourceIcon } from "./parts";
import { useBrain, useLater } from "./store";

const RIGHTS: [string, boolean, boolean][] = [["Read and add items", true, true], ["Edit and delete their own items", true, true], ["Edit and delete anything shared", false, true], ["Decide what is in To review", false, true], ["Connect apps for the workspace", false, true]];

/// The Brain's page in Settings, under the heading the app draws.
export default function Access() {
  const { page, plan, extra, total, used, left, full, sources, owner, log, projects, brainOff, set, go, open, say, record } = useBrain();
  const later = useLater();
  const [work, setWork] = useState<"export" | "exported" | "delete" | null>(null);
  const [typed, setTyped] = useState("");
  const [removing, setRemoving] = useState(false);
  const waiting = sources.filter(s => s.status === "waiting").reduce((sum, s) => sum + (s.target ?? 0) - s.pages, 0);
  const heavy = [...sources].filter(s => s.pages > 0).sort((a, b) => b.pages - a.pages).slice(0, 5);
  const move = (next: PlanId) => {
    if (used > PLANS[next].pages + extra) return say(`${next} holds ${short(PLANS[next].pages)} pages, and ${number(used)} are used. Remove a source first.`);
    set({ plan: next });
    record(`moved to ${next}`);
    say(`You’re on ${next}.${waiting ? " Waiting pages continue now." : ""}`);
  };
  const allow = (paths: string[], name: string, on: boolean) => {
    set({ brainOff: [...brainOff.filter(p => !paths.includes(p)), ...on ? [] : paths] });
    record(`turned the Brain ${on ? "on" : "off"} for ${name}`);
  };
  const erase = () => {
    setWork("delete");
    later(() => { set({ sources: [], items: [], facts: [], reviews: [], connected: [], threads: [], sent: {} }); setWork(null); setRemoving(false); record("deleted the Brain"); say("Deleted: copies, facts, search data and app access."); }, 1800);
  };
  if (page.at === "locked") return <SettingsSection title="No workspace"><div className="settings-card settings-rows"><SettingRow asGroup id="brain-locked" label="The Brain needs a Cloud workspace" description="It lives there, so your team shares it."><Button size="sm" onClick={() => go({ at: "setup" })}>Create or join</Button></SettingRow></div></SettingsSection>;
  return <>
    <SettingsSection title="Projects" note={owner ? "This applies to everyone in the workspace, from the next message." : "Only an owner can change this."}>
      <div className="settings-card settings-rows">{projects.map(project => {
        const { name, path } = project, off = brainOff.includes(path), id = `brain-${path}`;
        return <div key={path}><SettingRow id={id} label={name} description={off ? "Threads here don’t read the Brain" : "Threads here look things up in the Brain"}>
          <Switch id={id} disabled={!owner} checked={!off} onCheckedChange={on => allow(machinesOf(project).map(p => p.path), name, on)} /></SettingRow></div>;
      })}</div></SettingsSection>

    <SettingsSection title="Pages">
      <div className="settings-card grid gap-3 p-4"><div className="flex flex-wrap items-baseline justify-between gap-2"><span className="text-xl font-medium tracking-tight tabular-nums">{number(used)}<span className="ml-1.5 text-ui font-normal tracking-normal text-muted-foreground">of {count(total, "page")}</span></span><span className="text-muted-foreground">Uploads {sources.some(s => s.kind === "uploads") ? "6.2" : "0"} of {PLANS[plan].storage} GB</span></div>
        <Meter value={used} max={total} limit label="Pages used" className="h-2" />
        <p className="text-pretty text-muted-foreground">{full ? <span role="alert" className="text-foreground">The plan is full, so {waiting ? count(waiting, "new page") : "new pages"} wait. Search and everything saved keep working, and nothing is deleted.</span> : `${number(left)} left. Synced and uploaded files share it. A page is about 400 words, and a document can be any size.`}</p>
        <div className="flex flex-wrap gap-2"><Guarded size="sm" variant={full ? "default" : "outline"} allowed={owner} reason="Only an owner can buy pages" onClick={() => open({ kind: "pages" })}>Buy more pages</Guarded>{full && <Button size="sm" variant="ghost" onClick={() => go({ at: "sources" })}>Remove a source</Button>}</div></div>
      <div role="group" aria-label="What uses the most" className="settings-card settings-rows overflow-hidden">{heavy.map(s => <RowButton key={s.id} onClick={() => go({ at: "source", id: s.id })}><SourceIcon source={s} className="text-muted-foreground" /><span className="w-40 shrink-0 truncate">{s.name}</span><Meter className="hidden flex-1 @lg:block" value={s.pages} max={heavy[0].pages} label={`${s.name}’s share`} /><span className="ml-auto w-24 text-right text-muted-foreground tabular-nums">{number(s.pages)}</span></RowButton>)}</div></SettingsSection>

    <SettingsSection title="Plan"><div className="grid gap-3 @2xl:grid-cols-3">{(Object.keys(PLANS) as PlanId[]).map(id => { const p = PLANS[id], here = id === plan; return <div key={id} className={cn("settings-card flex flex-col gap-3 p-4", here && "outline-2 outline-foreground")}><div className="flex items-baseline justify-between"><h3 className="font-medium">{id}</h3><span className="text-muted-foreground">${p.price} a month</span></div><ul className="grid gap-1"><li className="tabular-nums">{short(p.pages)} pages</li><li className="text-muted-foreground">About {short(Math.round(p.pages / 3))} documents</li><li className="text-muted-foreground">{p.storage} GB of uploads</li></ul>
      {here ? <span className="mt-auto flex h-7 items-center gap-1.5 text-muted-foreground"><Check className="size-3.5" />Your plan</span> : <Guarded size="sm" variant="outline" className="mt-auto self-start" allowed={owner} reason="Only an owner can change the plan" onClick={() => move(id)}>Move to {id}</Guarded>}</div>; })}</div></SettingsSection>

    <Upkeep />

    <SettingsSection title="Who can do what" note="Items marked “Only me” stay hidden from owners too. Shared Atoms and automations read shared items only."><div className="settings-card overflow-x-auto"><table className="w-full text-left text-ui"><thead className="text-muted-foreground"><tr className="border-b border-hairline [&>th]:px-3.5 [&>th]:py-2 [&>th]:font-normal"><th><span className="sr-only">Right</span></th><th className="w-24 text-center">Members</th><th className="w-24 text-center">Owners</th></tr></thead><tbody>{RIGHTS.map(([label, member, boss]) => <tr key={label} className="border-b border-hairline last:border-0 [&>td]:px-3.5 [&>td]:py-2.5"><td>{label}</td>{[member, boss].map((yes, i) => <td key={i} className="text-center">{yes ? <Check aria-label="Yes" className="mx-auto size-4" /> : <span className="text-muted-foreground">No</span>}</td>)}</tr>)}</tbody></table></div></SettingsSection>

    <SettingsSection title="Changes"><div className="settings-card settings-rows">{log.map((line, i) => <div key={i} className="flex gap-3"><span className="min-w-0 flex-1"><span className="font-medium">{line.who}</span> {line.what}</span><span className="shrink-0 text-muted-foreground">{line.when}</span></div>)}</div></SettingsSection>

    <SettingsSection title="Leave with everything"><div className="settings-card settings-rows">
      <div><SettingRow asGroup id="brain-export" label="Export" description={work === "exported" ? "Ready. The link works for a week." : "Uploaded files, the text of synced ones, and facts and notes as Markdown"}><Guarded size="sm" variant="outline" allowed={owner} reason="Only an owner can export the Brain" disabled={work === "export"} onClick={() => { if (work === "exported") return say("This would download carbon-brain.zip."); setWork("export"); later(() => setWork("exported"), 1800); }}>{work === "export" ? <Spinner className="size-3.5" /> : <Download />}{work === "export" ? "Packing…" : work === "exported" ? "Download" : "Export"}</Guarded></SettingRow></div>
      <div><SettingRow asGroup id="brain-delete" label="Delete the Brain" description="Copies, facts, search data and app access. Originals stay in their apps."><Guarded size="sm" variant="destructive" allowed={owner} reason="Only an owner can delete the Brain" onClick={() => { setTyped(""); setRemoving(true); }}><Trash2 />Delete</Guarded></SettingRow></div></div></SettingsSection>
    <AlertDialog open={removing} onOpenChange={next => { if (work !== "delete") setRemoving(next); }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Delete the {COMPANY} Brain?</AlertDialogTitle><AlertDialogDescription>This can’t be undone. Type {COMPANY} to confirm.</AlertDialogDescription></AlertDialogHeader><Input aria-label="Workspace name" value={typed} disabled={work === "delete"} onChange={e => setTyped(e.target.value)} />
      <AlertDialogFooter><AlertDialogCancel disabled={work === "delete"}>Cancel</AlertDialogCancel><Button size="sm" variant="destructive" disabled={typed !== COMPANY || work === "delete"} onClick={erase}>{work === "delete" && <Spinner className="size-3.5" />}{work === "delete" ? "Deleting…" : "Delete everything"}</Button></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </>;
}
