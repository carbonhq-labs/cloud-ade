import { useState } from "react";
import { CircleHelp, Documents, Plus, Search, Star } from "./icons";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { AREAS, count, type AreaId, type Item } from "./data";
import { Empty, ItemIcon, Page, PrivateMark, Rows } from "./parts";
import { useBrain } from "./store";

const LOOSE = "none";
const areaOptions = [...AREAS.map(a => ({ value: a.id as string, label: a.label })), { value: LOOSE, label: "Not organized" }];

export function useMove() {
  const { set, say, record } = useBrain();
  return (item: Item, area: AreaId | null) => {
    if (area === item.area) return;
    set(s => ({ items: s.items.map(i => i.id === item.id ? { ...i, area, moved: true } : i), facts: s.facts.map(f => f.itemId === item.id && area ? { ...f, area, section: AREAS.find(a => a.id === area)!.sections[0]?.title ?? f.section } : f) }));
    const label = AREAS.find(a => a.id === area)?.label ?? "Not organized";
    record(`moved ${item.title} to ${label}`);
    say(`Moved to ${label}. The Brain won’t move it back.`, () => set(s => ({ items: s.items.map(i => i.id === item.id ? item : i) })));
  };
}

/// Every key document, or only the ones the Brain could not place.
export default function Items({ loose = false }: { loose?: boolean }) {
  const { items, set, open, say } = useBrain();
  const move = useMove();
  const [query, setQuery] = useState("");
  const pool = loose ? items.filter(i => !i.area) : items;
  const found = pool.filter(i => `${i.title} ${i.passage}`.toLowerCase().includes(query.trim().toLowerCase()));
  return <Page wide icon={loose ? <CircleHelp /> : <Documents />} title={loose ? "Not organized" : "All documents"}
    description={loose ? "The Brain wasn’t sure where these go. They can already be found. Pick an area to file them." : "Everything synced can be found by search. Facts are written only from key documents, marked with a star."}
    actions={<Button onClick={() => open({ kind: "knowledge" })}><Plus />Add</Button>}>
    <div className="relative max-w-sm"><Search aria-hidden className="absolute top-2 left-2.5 size-4 text-muted-foreground" /><Input aria-label="Search documents" placeholder="Search documents" className="pl-8" value={query} onChange={e => setQuery(e.target.value)} /></div>
    {found.length === 0 ? <Empty icon={loose ? CircleHelp : Documents} title={query ? "No document matches" : "Everything has a place"}>{query ? "Try another word, or ask in a thread." : "New items land here when the Brain isn’t sure."}</Empty>
      : <Rows label={count(found.length, "document")}>{found.map(item => <div key={item.id} className="flex items-center gap-2 px-2 py-1.5 text-ui">
        <Tooltip><TooltipTrigger asChild><Button size="icon-sm" variant="ghost" aria-label={item.key ? `Stop writing facts from ${item.title}` : `Write facts from ${item.title}`} aria-pressed={!!item.key} onClick={() => {
          set(s => ({ items: s.items.map(i => i.id === item.id ? { ...i, key: !i.key } : i) }));
          say(item.key ? "No new facts will be written from it." : "Marked as key. Its facts are next to be written.");
        }}><Star className={cn(item.key ? "fill-current text-foreground" : "text-muted-foreground")} /></Button></TooltipTrigger><TooltipContent>{item.key ? "Key document: facts are written from it" : "Write facts from this document"}</TooltipContent></Tooltip>
        <button type="button" onClick={() => open({ kind: "item", id: item.id })} className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md px-1.5 py-1.5 text-left outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/50">
          <ItemIcon kind={item.kind} className="text-muted-foreground" /><span className="min-w-0 flex-1"><span className="flex items-center gap-1.5"><span className="truncate font-medium">{item.title}</span>{item.visibility === "me" && <PrivateMark />}</span><span className="block truncate text-muted-foreground">{item.passage}</span></span>
          <span className="hidden shrink-0 text-muted-foreground @2xl:block">{item.by} · {item.date}</span></button>
        <SelectField label={`Area for ${item.title}`} size="sm" variant="ghost" className="w-32" value={item.area ?? LOOSE} options={areaOptions} onChange={value => move(item, value === LOOSE ? null : value as AreaId)} />
      </div>)}</Rows>}
  </Page>;
}
