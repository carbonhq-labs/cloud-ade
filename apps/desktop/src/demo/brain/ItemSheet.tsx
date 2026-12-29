import { useState } from "react";
import { ExternalLink, History, Pencil, Trash2 } from "./icons";

import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { AREAS, count, SYNCED, type AreaId, type ItemKind, type Visibility } from "./data";
import { useMove } from "./Items";
import { Guarded, ItemIcon, Rows, SectionTitle, TextArea, Tile, VisibilityField } from "./parts";
import { useBrain } from "./store";

/// Says what the text is when the item itself is not text.
const HOW: Partial<Record<ItemKind, string>> = { image: "What the image shows", video: "What people say in it", audio: "What people say in it", slides: "Text from the slides", canvas: "Frame names, words and comments on the canvas" };

/// One saved thing: its text with the cited passage marked, where it sits and who can see it.
export default function ItemSheet({ id, quote }: { id: string; quote?: string }) {
  const { items, facts, sources, owner, set, say, open, record } = useBrain();
  const move = useMove();
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const item = items.find(i => i.id === id);
  if (!item) return null;
  const source = sources.find(s => s.id === item.sourceId);
  const written = facts.filter(f => f.itemId === id);
  const mine = item.by === "You";
  const may = owner || mine;
  const change = (patch: Partial<typeof item>) => set(s => ({ items: s.items.map(i => i.id === id ? { ...i, ...patch } : i) }));
  const at = quote ? item.passage.indexOf(quote) : -1;
  const save = () => {
    change({ passage: editing!.trim(), versions: [{ date: item.date, text: item.passage }, ...(item.versions ?? [])], date: "Today" });
    setEditing(null);
    record(`edited ${item.title}`);
    say("Saved. The earlier version is kept below.");
  };
  const remove = () => {
    const before = { items, facts };
    set({ items: items.filter(i => i.id !== id), facts: facts.filter(f => f.itemId !== id) });
    open(null);
    record(`deleted ${item.title}`);
    say(`${item.title} and ${count(written.length, "fact")} are gone.`, () => set(before));
  };
  return <SheetContent>
    <div className="flex items-start gap-3 px-5 pt-5 pr-14 pb-4"><Tile><ItemIcon kind={item.kind} /></Tile><div className="min-w-0"><SheetTitle>{item.title}</SheetTitle><SheetDescription>{source?.name ?? "Notes"} · {item.date} · {count(item.pages ?? 1, "page")}</SheetDescription></div></div>
    <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-5 pb-6 text-ui">
      {editing !== null ? <div className="grid gap-2"><TextArea autoFocus aria-label="Note" className="min-h-40" value={editing} onChange={e => setEditing(e.target.value)} /><div className="flex justify-end gap-2"><Button size="sm" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button><Button size="sm" disabled={!editing.trim()} onClick={save}>Save</Button></div></div>
        : <div className="grid gap-3">{HOW[item.kind] && <p className="text-muted-foreground">{HOW[item.kind]}</p>}<p className="leading-relaxed text-pretty whitespace-pre-wrap">{at < 0 ? item.passage : <>{item.passage.slice(0, at)}<mark className="rounded-sm bg-accent-command/25 text-inherit">{quote}</mark>{item.passage.slice(at + quote!.length)}</>}</p>
          <div className="flex gap-2">{item.kind === "note" || item.kind === "memory" || item.kind === "image" ? <Guarded size="sm" variant="outline" allowed={may} reason="Only an owner or whoever wrote it can edit" onClick={() => setEditing(item.passage)}><Pencil />Edit</Guarded>
            : <Button size="sm" variant="outline" onClick={() => say(`This would open it in ${item.kind === "canvas" ? "Design" : source?.name ?? "its app"}.`)}><ExternalLink />Open original</Button>}</div></div>}
      <div className="grid gap-3 border-t border-hairline pt-4">
        <div className="flex items-center justify-between gap-3"><span className="font-medium">Area</span><SelectField label="Area" size="sm" value={item.area ?? "none"} options={[...AREAS.map(a => ({ value: a.id as string, label: a.label })), { value: "none", label: "Not organized" }]} onChange={v => move(item, v === "none" ? null : v as AreaId)} /></div>
        {may && <VisibilityField synced={!!source?.service && SYNCED[source.service]?.follows} value={item.visibility} onChange={(visibility: Visibility) => { change({ visibility }); say(visibility === "me" ? "Only you can find it now." : "Shared. Agents can use it."); }} />}
      </div>
      {written.length > 0 && <section className="grid gap-2"><SectionTitle>Facts written from it</SectionTitle><Rows>{written.map(f => <p key={f.id} className="px-3.5 py-2.5 text-pretty">{f.text}</p>)}</Rows></section>}
      {item.versions && <section className="grid gap-2"><SectionTitle>Earlier versions</SectionTitle><Rows>{item.versions.map((v, i) => <div key={i} className="flex items-start gap-3 px-3.5 py-2.5"><History aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" /><span className="min-w-0 flex-1"><span className="block text-muted-foreground">{v.date}</span><span className="line-clamp-2">{v.text}</span></span>
        <Guarded size="sm" variant="ghost" allowed={may} reason="Only an owner or whoever wrote it can restore" onClick={() => { change({ passage: v.text, versions: [{ date: item.date, text: item.passage }, ...item.versions!.filter((_, j) => j !== i)], date: "Today" }); say(`Back to the version from ${v.date}.`); }}>Restore</Guarded></div>)}</Rows></section>}
    </div>
    <div className="flex items-center border-t border-border px-5 py-3"><Guarded size="sm" variant="destructive" allowed={may} reason="Only an owner or whoever added it can delete" onClick={() => setRemoving(true)}><Trash2 />Delete</Guarded></div>
    <AlertDialog open={removing} onOpenChange={setRemoving}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Delete {item.title}?</AlertDialogTitle><AlertDialogDescription>{written.length ? `${count(written.length, "fact")} written from it ${written.length === 1 ? "goes" : "go"} too.` : "No facts were written from it."} The original isn’t touched.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction destructive onClick={remove}>Delete</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </SheetContent>;
}
