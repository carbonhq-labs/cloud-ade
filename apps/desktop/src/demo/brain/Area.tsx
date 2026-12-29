import { useState } from "react";
import { MessageSquare, MoreHorizontal, Pencil, Plus, SquareArrowOutUpRight, Trash2, X } from "./icons";

import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import Spinner from "@/components/ui/spinner";
import Accounts from "./Accounts";
import { AREAS, count, type AreaId, type Fact, type Section } from "./data";
import { AgentMark, AREA_ICONS, Card, Chip, Cite, ItemIcon, Page, PrivateMark, RowButton, Rows, SectionTitle, TextArea } from "./parts";
import { useBrain, useLater } from "./store";

function FactRow({ fact }: { fact: Fact }) {
  const { facts, items, owner, set, say, open, record, reviews } = useBrain();
  const [text, setText] = useState<string | null>(null);
  const save = () => {
    const next = text!.trim();
    setText(null);
    if (!next || next === fact.text) return;
    if (!owner) {
      set({ reviews: [...reviews, { id: crypto.randomUUID(), kind: "held", area: fact.area, section: fact.section, text: next, from: "Your suggestion", quote: fact.quote, why: `It would replace “${fact.text}”`, date: "Today" }] });
      return say("Sent to an owner. The fact stays as it is until then.");
    }
    set({ facts: facts.map(f => f.id === fact.id ? { ...f, text: next, edited: "You" } : f) });
    record(`edited “${next}”`);
    say("Saved. Your wording stays, even when the source changes.", () => set(s => ({ facts: s.facts.map(f => f.id === fact.id ? fact : f) })));
  };
  const remove = () => {
    set({ facts: facts.filter(f => f.id !== fact.id) });
    record(`deleted “${fact.text}”`);
    say("Deleted. Agents won’t repeat it.", () => set(s => ({ facts: [...s.facts, fact] })));
  };
  if (text !== null) return <form className="grid gap-2 px-3.5 py-3" onSubmit={e => { e.preventDefault(); save(); }}><TextArea autoFocus aria-label="Fact" className="min-h-16" value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === "Escape") setText(null); }} />
    <div className="flex items-center justify-end gap-2"><Button size="sm" type="button" variant="ghost" onClick={() => setText(null)}>Cancel</Button><Button size="sm" type="submit">{owner ? "Save" : "Suggest"}</Button></div></form>;
  return <div className="group flex items-start gap-3 px-3.5 py-3"><div className="min-w-0 flex-1"><p className="text-ui leading-relaxed text-pretty">{fact.text}</p>
    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1"><Cite itemId={fact.itemId} quote={fact.quote} date={fact.date} from={fact.from} />{fact.edited && <span className="text-xs text-muted-foreground">Edited by {fact.edited === "You" ? "you" : fact.edited}</span>}{fact.isNew && <Chip tone="new">New</Chip>}</div></div>
    <DropdownMenu><DropdownMenuTrigger asChild><Button size="icon-sm" variant="ghost" aria-label="Fact options" className="text-muted-foreground opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"><MoreHorizontal /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-max"><DropdownMenuItem onSelect={() => setText(fact.text)}><Pencil />{owner ? "Edit" : "Suggest a change"}</DropdownMenuItem>
        {items.some(i => i.id === fact.itemId) && <DropdownMenuItem onSelect={() => open({ kind: "item", id: fact.itemId, quote: fact.quote })}><SquareArrowOutUpRight />Open source</DropdownMenuItem>}
        {owner && <DropdownMenuItem variant="destructive" onSelect={remove}><Trash2 />Delete</DropdownMenuItem>}</DropdownMenuContent></DropdownMenu>
  </div>;
}

function FactSection({ area, section }: { area: AreaId; section: Section }) {
  const { facts, items, open, set, say, record, keeper } = useBrain();
  const later = useLater();
  const [draft, setDraft] = useState<"reading" | NonNullable<Section["drafts"]> | null>(null);
  const rows = facts.filter(f => f.area === area && f.section === section.title);
  const write = () => { setDraft("reading"); later(() => setDraft(section.drafts ?? []), 1300); };
  const keep = (lines: NonNullable<Section["drafts"]>) => {
    set({ facts: [...facts, ...lines.map((line): Fact => ({ id: crypto.randomUUID(), area, section: section.title, text: line.text, itemId: line.sourceId, quote: line.quote, date: items.find(i => i.id === line.sourceId)?.date ?? "Today", isNew: true }))] });
    record(`accepted a draft for ${section.title}`);
    setDraft(null);
    say(`${section.title} is filled in.`);
  };
  return <section className="flex flex-col gap-2">
    <SectionTitle trailing={rows.length > 0 && <Button size="icon-xs" variant="ghost" aria-label={`Add to ${section.title}`} onClick={() => open({ kind: "knowledge", area, section: section.title })}><Plus /></Button>}>{section.title}</SectionTitle>
    {rows.length > 0 ? <Rows label={section.title}>{rows.map(f => <FactRow key={f.id} fact={f} />)}</Rows>
      : draft === "reading" ? <Card role="status" className="flex items-center gap-2.5 px-3.5 py-4 text-ui"><Spinner className="size-4" />Reading what is already here</Card>
      : draft ? <Card className="overflow-hidden"><div className="flex items-center gap-2 border-b border-hairline px-3.5 py-2 text-ui text-muted-foreground"><Pencil aria-hidden className="size-3.5" />{draft.length ? "Draft. Nothing is saved yet." : "Nothing here supports a draft yet."}</div>
          {draft.map((line, i) => <div key={line.text} className="flex items-start gap-2 border-b border-hairline px-3.5 py-3"><div className="min-w-0 flex-1"><p className="text-ui leading-relaxed text-pretty">{line.text}</p><div className="mt-1"><Cite itemId={line.sourceId} quote={line.quote} /></div></div><Button size="icon-xs" variant="ghost" aria-label="Leave this line out" onClick={() => setDraft(draft.filter((_, j) => j !== i))}><X /></Button></div>)}
          <div className="flex justify-end gap-2 px-3.5 py-2.5"><Button size="sm" variant="ghost" onClick={() => setDraft(null)}>Discard</Button>{draft.length ? <Button size="sm" onClick={() => keep(draft)}>Accept</Button> : <Button size="sm" onClick={() => open({ kind: "add" })}>Add a source</Button>}</div></Card>
      : <Card className="flex flex-wrap items-center gap-3 px-3.5 py-3.5 text-ui"><p className="min-w-0 flex-1 basis-56 text-muted-foreground">{section.hint} Nothing yet.</p><Button size="sm" variant="ghost" onClick={() => keeper ? write() : open({ kind: "keeper" })}><Pencil />Draft it</Button><Button size="sm" variant="outline" onClick={() => open({ kind: "knowledge", area, section: section.title })}><Plus />Add it</Button></Card>}
  </section>;
}

export function SavedHere({ id }: { id: AreaId }) {
  const { items, open, fresh } = useBrain();
  const area = AREAS.find(a => a.id === id)!;
  const saved = items.filter(i => i.area === id);
  return <aside aria-label="About this area" className="flex min-w-0 flex-col gap-7">
    <section className="flex flex-col gap-2"><SectionTitle trailing={<Button size="icon-xs" variant="ghost" aria-label={`Add to ${area.label}`} onClick={() => open({ kind: "knowledge", area: id })}><Plus /></Button>}>Saved here</SectionTitle>
      {saved.length ? <Rows>{saved.map(item => <RowButton key={item.id} className="gap-2 py-2" onClick={() => open({ kind: "item", id: item.id })}><ItemIcon kind={item.kind} className="size-3.5 text-muted-foreground" /><span className="min-w-0 flex-1 truncate">{item.title}</span>{item.visibility === "me" && <PrivateMark />}</RowButton>)}</Rows> : <p className="text-ui text-muted-foreground">Nothing yet.</p>}</section>
    <section className="flex flex-col gap-2"><SectionTitle>Who uses it</SectionTitle>
      {fresh ? <p className="text-ui text-muted-foreground">Nobody yet.</p> : <><Rows>{area.readers.map(reader => <div key={reader.name} className="flex items-center gap-2 px-3.5 py-2 text-ui"><AgentMark {...reader} size={18} /><span className="min-w-0 flex-1 truncate">{reader.name}</span><span className="text-muted-foreground tabular-nums">{reader.reads}</span></div>)}</Rows><p className="text-xs text-muted-foreground">Reads this week</p></>}</section>
  </aside>;
}

export default function Area({ id }: { id: AreaId }) {
  const { facts, compose } = useBrain();
  const area = AREAS.find(a => a.id === id)!;
  const Icon = AREA_ICONS[id];
  return <Page wide icon={<Icon />} title={area.label} description={<>{area.description} <span className="tabular-nums">{count(facts.filter(f => f.area === id).length, "fact")}.</span></>}
    actions={<Button variant="outline" onClick={() => compose(`About ${area.label.toLowerCase()}: `)}><MessageSquare />Start a thread</Button>}>
    <div className="grid items-start gap-x-10 gap-y-8 @4xl:grid-cols-[minmax(0,1fr)_250px]"><div className="flex min-w-0 flex-col gap-8">{id === "customers" && <Accounts />}{area.sections.map(section => <FactSection key={section.title} area={id} section={section} />)}</div><SavedHere id={id} /></div>
  </Page>;
}
