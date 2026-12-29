import { useState } from "react";
import { ArrowLeft, ExternalLink, Pause, Play, Plus, RefreshCw, Unplug } from "./icons";

import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import Spinner from "@/components/ui/spinner";
import { count, number, SYNCED, type Source, type Visibility } from "./data";
import { Card, Chip, Guarded, ItemIcon, Meter, Page, PrivateMark, RowButton, Rows, SectionTitle, SourceIcon, STATUS, VisibilityField } from "./parts";
import { useRetry } from "./Sources";
import { BRAIN } from "./settingsTab";
import { useBrain } from "./store";

export default function SourcePage({ id }: { id: string }) {
  const { sources, items, facts, owner, set, say, go, openSettings, open, record } = useBrain();
  const { trying, retry } = useRetry();
  const [removing, setRemoving] = useState(false);
  const source = sources.find(s => s.id === id);
  if (!source) return <Page title="Source removed"><Button className="self-start" variant="outline" onClick={() => go({ at: "sources" })}><ArrowLeft />Back to sources</Button></Page>;

  const change = (patch: Partial<Source>) => set(s => ({ sources: s.sources.map(x => x.id === id ? { ...x, ...patch } : x) }));
  const inside = items.filter(i => i.sourceId === id);
  const live = source.kind === "live";
  const running = source.status === "syncing" || source.status === "waiting";
  const remove = () => {
    const before = { sources, items, facts };
    const gone = new Set(inside.map(i => i.id));
    set({ sources: sources.filter(s => s.id !== id), items: items.filter(i => !gone.has(i.id)), facts: facts.filter(f => !gone.has(f.itemId)) });
    record(`${live ? "disconnected" : "removed"} ${source.name}`);
    go({ at: "sources" });
    say(`${source.name} is ${live ? "disconnected" : "out of the Brain"}.`, () => set(before));
  };

  return <Page wide icon={<SourceIcon source={source} />} title={source.name}
    description={live ? "Agents read this when a question needs it. Nothing is copied into the Brain." : source.scope ?? source.detail}
    actions={<>
      <Button variant="ghost" onClick={() => go({ at: "sources" })}><ArrowLeft />Sources</Button>
      {running && <Button variant="outline" onClick={() => change({ status: "paused" })}><Pause />Pause</Button>}
      {source.status === "paused" && <Button variant="outline" onClick={() => change({ status: "syncing" })}><Play />Continue</Button>}
      {source.kind === "sync" && !running && <Button variant="outline" onClick={() => open({ kind: "scope", service: source.service! })}>Choose documents</Button>}
      {source.kind === "notes" && <Button onClick={() => open({ kind: "knowledge" })}><Plus />Write a note</Button>}
      {source.kind === "spaces" && <><Button variant="outline" onClick={() => go({ at: "artifacts" })}>Open Spaces</Button><Button variant="outline" onClick={() => open({ kind: "spaces" })}>Choose files</Button></>}
      {source.kind === "canvases" && <Button variant="outline" onClick={() => open({ kind: "canvases" })}>Choose canvases</Button>}
      {source.kind === "uploads" && <Button onClick={() => open({ kind: "knowledge", tab: "document" })}><Plus />Upload</Button>}
      {source.kind === "website" && <Button variant="outline" onClick={() => { change({ updated: "Just now" }); say("Read again. Nothing had changed."); }}><RefreshCw />Read again</Button>}
    </>}>
    {source.problem && <Card role="alert" className="flex flex-wrap items-center gap-3 px-3.5 py-3 text-ui"><span className="min-w-0 flex-1 basis-60"><span className="block font-medium">{source.problem.text}</span><span className="text-muted-foreground">{source.problem.next}.</span></span>
      <Button size="sm" variant="outline" onClick={() => open({ kind: "app", service: source.service! })}>Sign in again</Button>
      <Button size="sm" variant="secondary" disabled={trying} onClick={() => retry(source)}>{trying && <Spinner className="size-3.5" />}{trying ? "Trying…" : "Try now"}</Button></Card>}

    <Card className="grid gap-3 px-3.5 py-3 text-ui">
      <div className="flex flex-wrap items-center gap-2"><Chip tone={STATUS[source.status].tone}>{STATUS[source.status].label}</Chip><span className="text-muted-foreground">{source.updated}</span>
        <span className="ml-auto tabular-nums">{source.target ? `${number(source.pages)} of ${count(source.target, "page")}` : live ? "No pages used" : count(source.pages, "page")}</span></div>
      {source.target && <><Meter value={source.pages} max={source.target} label="Import" />
        <p className="text-muted-foreground">{source.status === "waiting" ? `The plan is full, so ${count(source.target - source.pages, "page")} wait. They continue by themselves once there is room.`
          : source.status === "paused" ? "Paused. It continues where it stopped, and everything already in can be found." : source.kind === "spaces" ? "This Mac writes down speech and sends the text, so keep it on until this finishes. What is already in can be found now." : source.kind === "canvases" ? "This Mac sends the text, so keep it on until this finishes. What is already in can be found now." : "This runs in Carbon Cloud, so your Mac can sleep. What is already in can be found now."}</p>
        {source.status === "waiting" && <Button size="sm" variant="secondary" className="justify-self-start" onClick={() => openSettings(BRAIN)}>See the plan</Button>}</>}
      {!live && source.kind !== "notes" && <div className="border-t border-hairline pt-3"><VisibilityField synced={!!source.service && SYNCED[source.service]?.follows} value={source.visibility} onChange={(visibility: Visibility) => { change({ visibility }); say("Saved. Agents follow the new rule from now on."); }} /></div>}
      {source.personal && <p className="border-t border-hairline pt-3 text-muted-foreground">This connection is personal. It only ever acts for you.</p>}
    </Card>

    {inside.length > 0 && <section className="flex flex-col gap-2"><SectionTitle trailing={<Button size="xs" variant="ghost" onClick={() => go({ at: "items" })}>All documents</Button>}>Key documents</SectionTitle>
      <Rows>{inside.map(item => <RowButton key={item.id} onClick={() => open({ kind: "item", id: item.id })}><ItemIcon kind={item.kind} className="text-muted-foreground" /><span className="min-w-0 flex-1 truncate">{item.title}</span>{item.visibility === "me" && <PrivateMark />}<span className="text-muted-foreground">{item.date}</span></RowButton>)}</Rows></section>}

    {source.skipped && <section className="flex flex-col gap-2"><SectionTitle>Skipped</SectionTitle>
      <Rows>{source.skipped.map(file => <div key={file.name} className="flex items-center gap-3 px-3.5 py-2.5 text-ui"><span className="min-w-0 flex-1"><span className="block truncate">{file.name}</span><span className="block text-muted-foreground">{file.reason}. It used no pages.</span></span>
        <Button size="sm" variant="ghost" onClick={() => say(`This would open it in ${source.name}.`)}><ExternalLink />Open original</Button></div>)}</Rows></section>}

    <section className="flex flex-col items-start gap-2 border-t border-hairline pt-5 text-ui">
      <p className="text-muted-foreground">{live ? "Agents lose access at once." : source.kind === "spaces" ? "Your files stay in Spaces. Only what the Brain read goes." : source.kind === "canvases" ? "Your canvases stay in their projects. Only what the Brain read goes." : source.kind === "folder" ? "Your originals are never touched. Only the copies go." : "The copies and the facts written from them leave the Brain. The originals stay where they are."}</p>
      <Guarded variant="destructive" size="sm" allowed={owner || source.visibility === "me"} reason="Only an owner can remove a shared source" onClick={() => setRemoving(true)}><Unplug />{live ? "Disconnect" : "Remove from the Brain"}</Guarded>
    </section>
    <AlertDialog open={removing} onOpenChange={setRemoving}><AlertDialogContent>
      <AlertDialogHeader><AlertDialogTitle>{live ? `Disconnect ${source.name}?` : `Remove ${source.name}?`}</AlertDialogTitle>
        <AlertDialogDescription>{live ? "Agents can’t read it until someone connects it again." : `${count(source.pages, "page")} and ${count(facts.filter(f => inside.some(i => i.id === f.itemId)).length, "fact")} leave the Brain.`}</AlertDialogDescription></AlertDialogHeader>
      <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction destructive onClick={remove}>{live ? "Disconnect" : "Remove"}</AlertDialogAction></AlertDialogFooter>
    </AlertDialogContent></AlertDialog>
  </Page>;
}
