import { ChevronRight, Documents, Library, Plus, RefreshCw } from "./icons";

import { Button } from "@/components/ui/button";
import Spinner from "@/components/ui/spinner";
import { useState } from "react";
import { count, number, type Source } from "./data";
import { Card, Chip, Meter, Page, PrivateMark, RowButton, Rows, SectionTitle, SourceIcon, STATUS, Tile } from "./parts";
import { BRAIN } from "./settingsTab";
import { useBrain, useLater } from "./store";

function sizeOf(source: Source) {
  if (source.target) return `${number(source.pages)} of ${number(source.target)} pages`;
  return source.kind === "live" ? "Nothing copied" : count(source.pages, "page");
}

export function useRetry() {
  const { set, say } = useBrain();
  const later = useLater();
  const [trying, setTrying] = useState(false);
  const retry = (source: Source) => {
    setTrying(true);
    later(() => {
      setTrying(false);
      set(s => ({ sources: s.sources.map(x => x.id === source.id ? { ...x, status: "current", problem: undefined, updated: "Just now" } : x) }));
      say(`${source.name} is up to date again.`);
    }, 1100);
  };
  return { trying, retry };
}

export default function Sources() {
  const { sources, items, facts, open, go, openSettings, used, total, left, full } = useBrain();
  const { trying, retry } = useRetry();
  const broken = sources.filter(s => s.problem);
  const list = (title: string, rows: Source[]) => rows.length > 0 && <section className="flex flex-col gap-2">
    <SectionTitle>{title}</SectionTitle>
    <Rows label={title}>
      {rows.map(source => <RowButton key={source.id} onClick={() => go({ at: "source", id: source.id })}>
        <Tile><SourceIcon source={source} /></Tile>
        <span className="min-w-0 flex-1"><span className="flex items-center gap-1.5"><span className="truncate font-medium">{source.name}</span>{source.visibility === "me" && <PrivateMark />}</span>
          <span className="block truncate text-muted-foreground">{source.detail} · {source.updated}</span></span>
        <span className="hidden text-muted-foreground tabular-nums @xl:block">{sizeOf(source)}</span>
        <span className="flex justify-end @2xl:w-36"><Chip tone={STATUS[source.status].tone}>{STATUS[source.status].label}</Chip></span>
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </RowButton>)}
    </Rows>
  </section>;

  return <Page wide icon={<Library />} title="Sources" description="Everything the Brain learns from, and how fresh it is." actions={<Button onClick={() => open({ kind: "add" })}><Plus />Add a source</Button>}>
    {broken.map(source => <Card key={source.id} role="alert" className="flex flex-wrap items-center gap-3 px-3.5 py-3 text-ui">
      <SourceIcon source={source} className="text-destructive" />
      <span className="min-w-0 flex-1 basis-60"><span className="block font-medium">{source.name}: {source.problem!.text}</span><span className="text-muted-foreground">{source.problem!.next}. What it already read still works.</span></span>
      <Button size="sm" variant="secondary" disabled={trying} onClick={() => retry(source)}>{trying ? <Spinner className="size-3.5" /> : <RefreshCw />}{trying ? "Trying…" : "Try now"}</Button>
    </Card>)}
    <Card className="grid gap-2.5 px-3.5 py-3 text-ui">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1"><span className="tabular-nums"><strong className="font-medium">{number(used)}</strong> of {count(total, "page")}</span>
        <button type="button" className="cursor-pointer rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50" onClick={() => openSettings(BRAIN)}>{full ? "Full. New pages wait." : `${number(left)} left`}</button></div>
      <Meter limit value={used} max={total} label="Pages used" />
    </Card>
    {list("Copied into the Brain", sources.filter(s => s.kind !== "live"))}
    {list("Read live, never copied", sources.filter(s => s.kind === "live"))}
    <section className="flex flex-col gap-2">
      <SectionTitle>Everything saved</SectionTitle>
      <Rows>
        <RowButton onClick={() => go({ at: "items" })}><Tile><Documents className="size-4" /></Tile><span className="min-w-0 flex-1"><span className="block font-medium">All documents</span><span className="block truncate text-muted-foreground">Search, mark and move them. {count(items.length, "key document")} filed.</span></span><ChevronRight aria-hidden className="size-4 text-muted-foreground" /></RowButton>
        <RowButton onClick={() => go({ at: "area", id: "business" })}><Tile><SourceIcon source={{ kind: "profile" }} /></Tile><span className="min-w-0 flex-1"><span className="block font-medium">Company profile</span><span className="block truncate text-muted-foreground">{count(facts.filter(f => f.area === "business").length, "fact")} about what you sell</span></span><ChevronRight aria-hidden className="size-4 text-muted-foreground" /></RowButton>
        <RowButton onClick={() => go({ at: "source", id: "s-notes" })}><Tile><SourceIcon source={{ kind: "notes" }} /></Tile><span className="min-w-0 flex-1"><span className="block font-medium">Your notes</span><span className="block truncate text-muted-foreground">Written here, by you and the team</span></span><ChevronRight aria-hidden className="size-4 text-muted-foreground" /></RowButton>
      </Rows>
    </section>
  </Page>;
}
