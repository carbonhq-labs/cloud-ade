import { useLayoutEffect, useRef, useState } from "react";
import { Maximize, Minus, Plus, Search, X } from "./icons";

import { StillAtomAvatar } from "@/components/atoms/AtomAvatar";
import ProfileAvatar from "@/components/profile/ProfileAvatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { Chip } from "./parts";
import { useBrain } from "./store";

const W = 228, H = 60, GAP = 20, DROP = 56;
type Card = { id: string; name: string; role: string; parent: string | null; look?: string; isNew?: boolean };
type Placed = Card & { x: number; y: number };

/// Each branch takes the width its children need, and a parent stands over the middle of them.
function place(cards: Card[]): Placed[] {
  const placed: Placed[] = [];
  const lay = (card: Card, left: number, depth: number): number => {
    const children = cards.filter(c => c.parent === card.id);
    let right = left;
    for (const child of children) right = lay(child, right, depth + 1) + GAP;
    const width = Math.max(W, children.length ? right - GAP - left : 0);
    const kids = placed.filter(p => p.parent === card.id);
    const x = kids.length ? (kids[0].x + kids[kids.length - 1].x) / 2 : left;
    placed.push({ ...card, x, y: depth * (H + DROP) });
    return left + width;
  };
  let left = 0;
  for (const root of cards.filter(c => !c.parent)) left = lay(root, left, 0) + GAP;
  return placed;
}

export default function OrgChart() {
  const { people, atoms, owner, set, say, record, open } = useBrain();
  const canvas = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ x: 0, y: 0, zoom: 1 });
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const team = people.filter(p => p.group === "Team");
  const nodes = place([
    ...team.map(p => ({ id: p.id, name: p.name, role: p.role, parent: p.reportsTo ?? null })),
    ...atoms.map(a => ({ id: a.id, name: a.name, role: a.role, parent: a.owner, look: a.look, isNew: a.isNew })),
  ]);
  const width = Math.max(...nodes.map(n => n.x)) + W, height = Math.max(...nodes.map(n => n.y)) + H;
  const fit = () => {
    const box = canvas.current?.getBoundingClientRect();
    if (!box) return;
    const zoom = Math.min(1.1, (box.width - 64) / width, (box.height - 150) / height);
    setView({ zoom, x: (box.width - width * zoom) / 2, y: Math.max(76, (box.height - height * zoom) / 2) });
  };
  // Only the size of the tree refits it; picking or renaming must not move the view.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(fit, [width, height]);
  const zoomTo = (factor: number) => setView(v => {
    const box = canvas.current!.getBoundingClientRect();
    const zoom = Math.min(1.8, Math.max(0.3, v.zoom * factor)), k = zoom / v.zoom, cx = box.width / 2, cy = box.height / 2;
    return { zoom, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k };
  });
  const wanted = query.trim().toLowerCase();
  const hit = (n: Card) => !wanted || `${n.name} ${n.role}`.toLowerCase().includes(wanted);
  const under = (id: string): string[] => nodes.filter(n => n.parent === id).flatMap(n => [n.id, ...under(n.id)]);
  const selected = nodes.find(n => n.id === picked);
  const options = selected ? team.filter(p => p.id !== selected.id && !under(selected.id).includes(p.id)).map(p => ({ value: p.id, label: p.name })) : [];
  const report = (to: string) => {
    if (!selected) return;
    if (selected.look) set({ atoms: atoms.map(a => a.id === selected.id ? { ...a, owner: to } : a) });
    else set({ people: people.map(p => p.id === selected.id ? { ...p, reportsTo: to } : p) });
    record(`moved ${selected.name} under ${people.find(p => p.id === to)!.name}`);
    say(selected.look ? "Moved on the chart. Its permissions and owner didn’t change." : "Saved. Everyone sees the change.");
  };
  return <div ref={canvas} className="relative min-h-0 flex-1 cursor-grab touch-none overflow-hidden bg-[radial-gradient(var(--hairline-strong)_1px,transparent_1px)] bg-[size:20px_20px] active:cursor-grabbing"
    onPointerDown={e => { if ((e.target as HTMLElement).closest("button, input, [data-panel]")) return; drag.current = { x: e.clientX - view.x, y: e.clientY - view.y }; e.currentTarget.setPointerCapture(e.pointerId); setPicked(null); }}
    onPointerMove={e => { const from = drag.current; if (from) setView(v => ({ ...v, x: e.clientX - from.x, y: e.clientY - from.y })); }} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
    onWheel={e => { if (e.ctrlKey || e.metaKey) zoomTo(e.deltaY > 0 ? 0.94 : 1.06); else setView(v => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY })); }}>
    <div className="absolute top-0 left-0 origin-top-left" style={{ width, height, transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}>
      <svg aria-hidden className="absolute inset-0 size-full overflow-visible" fill="none">{nodes.map(n => {
        const p = nodes.find(x => x.id === n.parent);
        if (!p) return null;
        const mid = p.y + H + DROP / 2;
        return <path key={n.id} d={`M${p.x + W / 2} ${p.y + H}V${mid}H${n.x + W / 2}V${n.y}`} className="stroke-foreground/20" strokeDasharray={n.look ? "3 4" : undefined} />;
      })}</svg>
      {nodes.map(n => <button key={n.id} type="button" aria-pressed={picked === n.id} onClick={() => setPicked(n.id === picked ? null : n.id)} style={{ left: n.x, top: n.y, width: W, height: H }}
        className={cn("absolute flex cursor-pointer items-center gap-2.5 rounded-xl bg-popover px-3 text-left text-ui shadow-[0_0_0_1px_var(--hairline-strong)] outline-none transition-[opacity,box-shadow] hover:shadow-[0_0_0_1px_var(--ring)] focus-visible:shadow-[0_0_0_2px_var(--ring)]", picked === n.id && "shadow-[0_0_0_2px_var(--ring)]", !hit(n) && "opacity-30")}>
        {n.look ? <StillAtomAvatar look={n.look} size={32} /> : <ProfileAvatar name={n.name} avatar={null} size={32} />}<span className="min-w-0 flex-1"><span className="block truncate font-medium">{n.name}</span><span className="block truncate text-xs text-muted-foreground">{n.role}</span></span>{n.isNew && <Chip tone="new">New</Chip>}</button>)}
    </div>
    <div data-panel className="absolute top-4 left-4 flex cursor-default flex-wrap items-center gap-3"><h1 className="text-xl font-semibold tracking-tight">Org chart</h1><div className="relative"><Search aria-hidden className="absolute top-2 left-2.5 size-4 text-muted-foreground" /><Input aria-label="Find someone on the chart" placeholder="Find someone" className="w-52 bg-popover pl-8" value={query} onChange={e => setQuery(e.target.value)} /></div></div>
    <div data-panel className="absolute bottom-4 left-1/2 flex -translate-x-1/2 cursor-default items-center gap-0.5 rounded-xl border border-border bg-popover p-1 shadow-card">
      <Button size="icon-sm" variant="ghost" aria-label="Zoom out" onClick={() => zoomTo(0.8)}><Minus /></Button><span className="w-11 text-center text-xs text-muted-foreground tabular-nums">{Math.round(view.zoom * 100)}%</span><Button size="icon-sm" variant="ghost" aria-label="Zoom in" onClick={() => zoomTo(1.25)}><Plus /></Button>
      <Tooltip><TooltipTrigger asChild><Button size="icon-sm" variant="ghost" aria-label="Fit the chart" onClick={fit}><Maximize /></Button></TooltipTrigger><TooltipContent>Fit the chart</TooltipContent></Tooltip></div>
    {selected && <div data-panel className="absolute top-4 right-4 grid w-72 cursor-default gap-3 rounded-xl border border-border bg-popover p-4 text-ui shadow-card">
      <div className="flex items-start gap-2"><div className="min-w-0 flex-1"><h2 className="font-medium">{selected.name}</h2><p className="text-muted-foreground">{selected.role}</p></div><Button size="icon-xs" variant="ghost" aria-label="Close" onClick={() => setPicked(null)}><X /></Button></div>
      {selected.parent && <div className="flex items-center justify-between gap-3"><span>{selected.look ? "Works for" : "Reports to"}</span>{owner ? <SelectField label={selected.look ? "Works for" : "Reports to"} size="sm" className="max-w-40" value={selected.parent} options={options} onChange={report} /> : <span className="text-muted-foreground">{people.find(p => p.id === selected.parent)?.name}</span>}</div>}
      <p className="text-xs text-pretty text-muted-foreground">{!owner ? "Owners can change this." : selected.look ? "Moving an Atom here doesn’t change what it may do." : "Everyone in the workspace sees the change."}</p>
      {!selected.look && <Button size="sm" variant="outline" onClick={() => open({ kind: "person", id: selected.id })}>Open profile</Button>}</div>}
  </div>;
}
