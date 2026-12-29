import { useState } from "react";
import { Laptop } from "./icons";

import { StillAtomAvatar } from "@/components/atoms/AtomAvatar";
import SettingRow from "@/components/settings/SettingRow";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Chip, Guarded, Meter, SettingsSection } from "./parts";
import { useBrain } from "./store";

const JOBS = [
  { id: "file", label: "File new items", description: "Puts each one in an area, or in Not organized when unsure" },
  { id: "draft", label: "Draft empty sections", description: "Only from what is already saved, and only when asked" },
  { id: "watch", label: "Watch for conflicts", description: "Sends sources that disagree to review" },
];

/// Whose plan writes facts, how much of it is used, and why it may have stopped.
export function WriterCard() {
  const { writer, set, open, say } = useBrain();
  if (!writer.agent) return <div className="settings-card flex flex-wrap items-center gap-3 p-4"><Laptop aria-hidden className="size-4 text-muted-foreground" /><p className="min-w-0 flex-1 basis-60"><span className="block font-medium">Off</span><span className="text-muted-foreground">Items can be found by search, but no facts are written on your Mac.</span></p><Button size="sm" onClick={() => open({ kind: "writer" })}>Set up</Button></div>;
  const spent = writer.used >= writer.limit;
  const state = !writer.mac ? { tone: "warn", label: "Waiting for a Mac" } as const : writer.busy ? { tone: "off", label: "Paused while you work" } as const : spent ? { tone: "warn", label: "Limit reached" } as const : { tone: "on", label: "Writing" } as const;
  return <div className="settings-card grid gap-3 p-4"><div className="flex flex-wrap items-center gap-2"><span className="font-medium">{writer.agent === "codex" ? "Codex" : "Claude Code"} on this Mac</span><Chip tone={state.tone}>{state.label}</Chip><span className="ml-auto text-muted-foreground tabular-nums">{writer.used} of {writer.limit} turns</span></div>
    <Meter value={writer.used} max={writer.limit} label="Turns used in 5 hours" />
    <p className="text-muted-foreground">{!writer.mac ? "23 items wait. They can still be found by search." : writer.busy ? "Your own turn comes first. It goes on when you are done." : spent ? "It starts again in 2 hours and 10 minutes." : "Next: 12 items from Notion."}</p>
    <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={() => open({ kind: "writer" })}>Change</Button><Button size="sm" variant="ghost" onClick={() => set({ writer: { ...writer, busy: !writer.busy } })}>{writer.busy ? "Finish my turn" : "Pretend I start a turn"}</Button><Button size="sm" variant="ghost" onClick={() => set({ writer: { ...writer, used: spent ? 14 : writer.limit } })}>{spent ? "Free up the limit" : "Pretend the limit is reached"}</Button>
      <Button size="sm" variant="ghost" className="ml-auto" onClick={() => { set({ writer: { ...writer, agent: null } }); say("Stopped. Facts already written stay."); }}>Turn off</Button></div></div>;
}

/// Which Atom looks after the Brain, what it does there, and whose plan writes the facts.
export default function Upkeep() {
  const { owner, atoms, keeper, open, go, reviews } = useBrain();
  const [off, setOff] = useState<string[]>([]);
  const atom = atoms.find(a => a.id === keeper);
  return <><SettingsSection title="Brain Atom" note={atom && <>{atom.name} asks before changing a shared fact. {reviews.length > 0 ? <button type="button" className="cursor-pointer rounded-sm text-foreground underline underline-offset-3 outline-none focus-visible:ring-2 focus-visible:ring-ring/50" onClick={() => go({ at: "review" })}>{reviews.length} waiting now</button> : "Nothing is waiting."}</>}>
    <div className="settings-card settings-rows"><div className="flex items-center gap-3"><StillAtomAvatar look={atom?.look ?? "carbon"} size={28} /><p className="min-w-0 flex-1"><span className="block truncate font-medium">{atom?.name ?? "No one yet"}</span><span className="block text-muted-foreground">{atom ? atom.role : "New items wait in Not organized. Agents can still search."}</span></p>
      {atom && <Button size="sm" variant="ghost" onClick={() => go({ at: "atom", id: atom.id })}>Open chat</Button>}<Guarded size="sm" variant="outline" allowed={owner} reason="Only an owner can choose the Atom" onClick={() => open({ kind: "keeper" })}>{atom ? "Change" : "Choose an Atom"}</Guarded></div>
      {atom && JOBS.map(job => <div key={job.id}><SettingRow id={`job-${job.id}`} label={job.label} description={job.description}><Switch id={`job-${job.id}`} disabled={!owner} checked={!off.includes(job.id)} onCheckedChange={on => setOff(list => on ? list.filter(x => x !== job.id) : [...list, job.id])} /></SettingRow></div>)}</div>
  </SettingsSection>
    <SettingsSection title="Writing facts on your plan"><WriterCard /></SettingsSection></>;
}
