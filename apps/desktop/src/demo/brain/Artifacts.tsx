import { useState, type CSSProperties, type ReactNode } from "react";
import { Brain, Check, CircleMinus, Columns3, LayoutGrid, List, MessageSquare, MoreHorizontal, Search } from "./icons";

import Segmented from "@/components/Segmented";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SelectField } from "@/components/ui/select-field";
import { AREAS, count, type AreaId, type SpaceKind, type Visibility } from "./data";
import { AgentMark, Chip, Empty, Rows, Tile, VisibilityField } from "./parts";
import { FILES, follow, held, itemId, KINDS, kindOf, SPACES, toItem, type SpaceFile } from "./spaces";
import { useBrain } from "./store";

function Save({ file, onClose }: { file: SpaceFile; onClose: () => void }) {
  const { set, say, record, full } = useBrain();
  const save = () => {
    set(s => {
      const source = s.sources.find(x => x.id === SPACES);
      const item = toItem(file, visibility, { area, sourceId: source ? SPACES : "s-uploads", date: "Today", isNew: true, key: true });
      const items = [item, ...s.items], now = held(items);
      return { items, sources: s.sources.map(x => x === source ? { ...x, except: x.except?.filter(id => id !== file.id), pages: now.pages, detail: count(now.files, "file") } : x) };
    });
    record(`saved ${file.name} to the Brain`);
    say(`Saved to ${AREAS.find(a => a.id === area)!.label}.`);
    onClose();
  };
  const [area, setArea] = useState<AreaId>(file.area);
  const [visibility, setVisibility] = useState<Visibility>("workspace");
  return <Dialog open onOpenChange={next => { if (!next) onClose(); }}><DialogContent><DialogHeader><DialogTitle>Save to the Brain</DialogTitle><DialogDescription>Agents can then learn from {file.name}.</DialogDescription></DialogHeader>
    <div className="flex items-center justify-between gap-3"><span className="text-ui font-medium">Area</span><SelectField<AreaId> label="Area" size="sm" value={area} onChange={setArea} options={AREAS.filter(a => a.id !== "people").map(a => ({ value: a.id, label: a.label }))} /></div><VisibilityField value={visibility} onChange={setVisibility} />{full && <p role="alert" className="text-ui">The plan is full. It is saved now and can be found once there is room.</p>}
    <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button onClick={save}>Save</Button></div></DialogContent></Dialog>;
}

/// Spaces with the three kinds the Brain plan adds: audio, documents, and text and code.
export default function Artifacts({ collapsed, width, handle }: { collapsed: boolean; width: number; handle: ReactNode }) {
  const { say, go, open, items, facts, sources, set, record } = useBrain();
  const source = sources.find(s => s.id === SPACES);
  const inBrain = (file: SpaceFile) => items.some(i => i.id === itemId(file));
  const [kind, setKind] = useState<SpaceKind | "all">("all");
  const [by, setBy] = useState("Anyone");
  const [grid, setGrid] = useState(true);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState<SpaceFile | null>(null);
  const shown = FILES.filter(f => (kind === "all" || f.kind === kind) && (by === "Anyone" || f.by === by) && f.name.toLowerCase().includes(query.trim().toLowerCase()));
  const openChat = (file: SpaceFile) => file.id === "w1" ? go({ at: "thread", id: "renewal" }) : say(`This would open the chat “${file.chat}”.`);
  const leaveOut = (file: SpaceFile) => {
    const before = { items, facts, sources };
    const id = itemId(file);
    const next = source && { ...source, except: [...source.except ?? [], file.id] };
    const kept = next ? follow({ items, facts }, next, source) : { items: items.filter(i => i.id !== id), facts: facts.filter(f => f.itemId !== id) };
    const now = held(kept.items);
    set({ ...kept, sources: sources.map(s => s === source ? { ...next!, pages: now.pages, detail: count(now.files, "file") } : s) });
    record(`left ${file.name} out of the Brain`);
    say(`The Brain no longer reads ${file.name}.`, () => set(before));
  };
  const menu = (file: SpaceFile) => <DropdownMenu><DropdownMenuTrigger asChild><Button size="icon-sm" variant="ghost" aria-label={`Options for ${file.name}`}><MoreHorizontal /></Button></DropdownMenuTrigger><DropdownMenuContent align="end" className="w-max">{inBrain(file) ? <DropdownMenuItem onSelect={() => leaveOut(file)}><CircleMinus />Leave out of the Brain</DropdownMenuItem> : <DropdownMenuItem onSelect={() => setSaving(file)}><Brain />Save to the Brain</DropdownMenuItem>}<DropdownMenuItem onSelect={() => openChat(file)}><MessageSquare />Open its chat</DropdownMenuItem></DropdownMenuContent></DropdownMenu>;
  const nav = [{ id: "all" as const, label: "All", Icon: Columns3 }, ...KINDS];
  return <div className="spaces-workspace" style={{ "--spaces-sidebar-w": `${width}px` } as CSSProperties}><div className="spaces-body">
    <div className="spaces-sidebar-frame" data-open={!collapsed} inert={collapsed || undefined}><aside aria-label="Spaces" className="spaces-sidebar"><label className="spaces-nav spaces-search-field mb-3"><Search /><input aria-label="Search Spaces" placeholder="Search" value={query} onChange={e => setQuery(e.target.value)} /></label>{nav.map(({ id, label, Icon }) => <button key={id} type="button" className="spaces-nav" aria-current={kind === id ? "page" : undefined} onClick={() => setKind(id)}><Icon />{label}<span className="ml-auto text-xs font-normal text-muted-foreground tabular-nums">{id === "all" ? FILES.length : FILES.filter(f => f.kind === id).length}</span></button>)}</aside>{!collapsed && handle}</div>
    <main className="content-backdrop spaces-main library-pane"><header className="spaces-header"><h1 className="text-xl font-semibold tracking-tight">{nav.find(n => n.id === kind)!.label}</h1><Button variant="outline" className="ml-auto" onClick={() => open({ kind: "spaces" })}><Brain />{source ? "What the Brain reads" : "Add to the Brain"}</Button></header>
      <div className="spaces-list-tools"><span className="text-ui text-muted-foreground">Made by</span><SelectField label="Made by" size="sm" value={by} onChange={setBy} options={["Anyone", ...new Set(FILES.map(f => f.by))].map(value => ({ value, label: value }))} /><Segmented label="Layout" className="ml-auto" value={grid ? "grid" : "list"} onPick={v => setGrid(v === "grid")} options={[{ value: "list", label: "List view", content: <List className="size-3.5" /> }, { value: "grid", label: "Grid view", content: <LayoutGrid className="size-3.5" /> }]} /></div>
      <div className="min-h-0 flex-1 overflow-y-auto px-(--library-content-inset) pt-1 pb-16">{shown.length === 0 ? <Empty icon={Columns3} title="Nothing here">Try another kind or another maker.</Empty>
        : grid ? <div className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-x-4 gap-y-6">{shown.map(file => { const Icon = kindOf(file.kind).Icon; return <article key={file.id} className="min-w-0"><button type="button" onClick={() => openChat(file)} className="relative flex aspect-[4/3] w-full items-start cursor-pointer overflow-hidden rounded-lg bg-card p-3.5 text-left shadow-[0_0_0_1px_var(--hairline-strong)] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50"><span className={file.kind === "code" ? "line-clamp-5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-muted-foreground" : "line-clamp-5 text-ui leading-relaxed text-muted-foreground"}>{file.text}</span><Icon aria-hidden className="absolute bottom-3 left-3.5 size-4 text-muted-foreground" />{inBrain(file) && <span className="absolute right-3 bottom-3"><Chip tone="on">In the Brain</Chip></span>}</button><div className="mt-2 flex items-start gap-1"><div className="min-w-0 flex-1"><h2 className="truncate text-ui font-medium">{file.name}</h2><p className="truncate text-xs text-muted-foreground">{file.by} · {file.date}</p></div>{menu(file)}</div></article>; })}</div>
        : <Rows>{shown.map(file => { const Icon = kindOf(file.kind).Icon; return <div key={file.id} className="flex items-center gap-3 px-3.5 py-2 text-ui"><Tile><Icon className="size-4" /></Tile><button type="button" onClick={() => openChat(file)} className="min-w-0 flex-1 cursor-pointer rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"><span className="block truncate font-medium">{file.name}</span><span className="block truncate text-muted-foreground">From “{file.chat}”</span></button>{inBrain(file) && <Check aria-label="In the Brain" className="size-4 text-muted-foreground" />}<span className="hidden w-32 items-center gap-2 @2xl:flex"><AgentMark name={file.by} look={file.look} size={18} /><span className="truncate">{file.by}</span></span><span className="w-20 text-right text-muted-foreground">{file.date}</span>{menu(file)}</div>; })}</Rows>}</div>
    </main></div>
    {saving && <Save file={saving} onClose={() => setSaving(null)} />}</div>;
}
