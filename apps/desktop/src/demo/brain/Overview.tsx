import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { CircleHelp, Laptop, Plug, Plus } from "./icons";

import { StillAtomAvatar } from "@/components/atoms/AtomAvatar";
import { BrainGlyph18 } from "@/components/icons/nucleo";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { AREAS, count, number, TOOLS } from "./data";
import { AgentMark, AREA_ICONS, Card, Chip, Guarded, Page, SourceIcon, STATUS } from "./parts";
import { useBrain } from "./store";

type Edge = { from: string; to: string };
type Line = Edge & { d: string };

function Node({ id, icon, title, detail, trailing, onClick, lit, dim, onHover }: {
  id: string; icon: ReactNode; title: string; detail?: ReactNode; trailing?: ReactNode; onClick: () => void; lit: boolean; dim: boolean; onHover: (id: string | null) => void;
}) {
  return <button type="button" data-node={id} onClick={onClick} onPointerEnter={() => onHover(id)} onPointerLeave={() => onHover(null)} onFocus={() => onHover(id)} onBlur={() => onHover(null)}
    className={cn("relative flex min-h-13 w-full cursor-pointer items-center gap-2.5 rounded-lg bg-card px-3 py-2 text-left text-ui shadow-[0_0_0_1px_var(--hairline-strong)] transition-[background-color,opacity] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50",
      lit && "bg-accent", dim && "opacity-45")}>
    <span className="grid size-5 shrink-0 place-items-center text-muted-foreground">{icon}</span>
    <span className="min-w-0 flex-1"><span className="block truncate font-medium">{title}</span>{detail && <span className="block truncate text-xs text-muted-foreground">{detail}</span>}</span>
    {trailing}
  </button>;
}

function Column({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return <section aria-label={title} className="flex min-w-0 flex-col gap-2">
    <div className="flex h-7 items-center justify-between px-0.5"><h2 className="text-ui text-muted-foreground">{title}</h2>{action}</div>
    {children}
  </section>;
}

export default function Overview() {
  const { sources, facts, items, people, atoms, connected, writer, fresh: unread, keeper, used, go, open, compose, owner } = useBrain();
  const [hover, setHover] = useState<string | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const board = useRef<HTMLDivElement>(null);
  const shown = sources.slice(0, 9);
  const loose = items.filter(i => !i.area);
  const areas = unread ? [] : AREAS;
  const agents = [
    ...atoms.slice(0, 4).map(atom => ({ id: atom.id, name: atom.name, look: atom.look })),
    { id: "claude_code", name: "Claude Code", harness: "claude_code" as const }, { id: "codex", name: "Codex", harness: "codex" as const },
  ].map(agent => ({ ...agent, reads: areas.flatMap(a => a.readers.filter(r => r.name === agent.name)).reduce((sum, r) => sum + r.reads, 0) }));

  const edges: Edge[] = [
    ...shown.flatMap(s => s.feeds.map(area => ({ from: s.id, to: area }))),
    ...areas.flatMap(area => area.readers.flatMap(reader => {
      const agent = agents.find(a => a.name === reader.name);
      return agent ? [{ from: area.id, to: agent.id }] : [];
    })),
  ];
  const wiring = edges.map(e => `${e.from}>${e.to}`).join(" ");
  const measure = useCallback(() => {
    const host = board.current;
    if (!host) return;
    const box = host.getBoundingClientRect();
    const at = (id: string) => host.querySelector(`[data-node="${id}"]`)?.getBoundingClientRect();
    setLines(wiring.split(" ").flatMap(pair => {
      const [from, to] = pair.split(">");
      const a = at(from), b = at(to);
      // Stacked columns have nothing to join across.
      if (!a || !b || b.left <= a.right) return [];
      const x1 = a.right - box.left, y1 = a.top + a.height / 2 - box.top, x2 = b.left - box.left, y2 = b.top + b.height / 2 - box.top, bend = (x2 - x1) / 2;
      return [{ from, to, d: `M${x1} ${y1}C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}` }];
    }));
  }, [wiring]);
  useLayoutEffect(() => {
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(board.current!);
    return () => observer.disconnect();
  }, [measure]);

  const touches = (id: string) => !hover || hover === id || edges.some(e => (e.from === hover && e.to === id) || (e.to === hover && e.from === id));
  const node = (id: string) => ({ id, lit: hover === id, dim: !touches(id), onHover: setHover });
  const waiting = !writer.agent ? "Facts aren’t being written. Let your Claude Code or Codex plan do it while your Mac is on."
    : !writer.mac ? "No Mac is on, so 23 items wait for their facts. You can still find them by search." : null;

  return <Page wide icon={<BrainGlyph18 />} title="Brain" description={<>What Carbon knows, where it came from and who reads it. <span className="tabular-nums">{count(used, "page")}, {count(facts.length, "fact")}.</span></>}
    actions={<Button onClick={() => open({ kind: "add" })}><Plus />Add a source</Button>}>
    {waiting && <Card className="flex flex-wrap items-center gap-3 px-3.5 py-2.5 text-ui"><Laptop aria-hidden className="size-4 text-muted-foreground" /><span className="min-w-0 flex-1 basis-60">{waiting}</span>
      {!writer.agent && <Button size="sm" variant="secondary" onClick={() => open({ kind: "writer" })}>Set up</Button>}</Card>}
    {!keeper && <Card className="flex flex-wrap items-center gap-3 px-3.5 py-2.5 text-ui"><StillAtomAvatar look="carbon" size={24} /><span className="min-w-0 flex-1 basis-60">No Atom looks after the Brain, so new items wait in Not organized.</span><Guarded size="sm" variant="secondary" allowed={owner} reason="Only an owner can choose the Atom" onClick={() => open({ kind: "keeper" })}>Choose an Atom</Guarded></Card>}
    <div ref={board} className="relative grid items-start gap-x-16 gap-y-8 @3xl:grid-cols-3 @6xl:gap-x-24">
      <svg aria-hidden className="pointer-events-none absolute inset-0 size-full overflow-visible" fill="none">
        {lines.map(line => {
          const lit = hover === line.from || hover === line.to;
          return <path key={`${line.from}>${line.to}`} d={line.d} className={cn("transition-[stroke,opacity]", lit ? "stroke-foreground/60" : "stroke-foreground/15", hover && !lit && "opacity-40")} strokeWidth={lit ? 1.5 : 1} />;
        })}
      </svg>
      <Column title="Sources" action={<Button size="xs" variant="ghost" onClick={() => go({ at: "sources" })}>All {sources.length}</Button>}>
        {shown.map(source => <Node key={source.id} {...node(source.id)} icon={<SourceIcon source={source} />} title={source.name} onClick={() => go({ at: "source", id: source.id })}
          detail={source.target ? `${number(source.pages)} of ${number(source.target)} pages` : source.kind === "live" ? source.detail : count(source.pages, "page")}
          trailing={source.status === "current" || source.status === "live" ? null : <Chip tone={STATUS[source.status].tone}>{STATUS[source.status].label}</Chip>} />)}
      </Column>
      <Column title="What it knows">
        {AREAS.map(area => {
          const Icon = AREA_ICONS[area.id];
          const inside = area.id === "people" ? people.length : items.filter(i => i.area === area.id).length;
          const known = facts.filter(f => f.area === area.id).length;
          const fresh = area.id === "people" ? (unread ? 0 : 2) : items.filter(i => i.area === area.id && i.isNew).length;
          return <Node key={area.id} {...node(area.id)} icon={<Icon className="size-4" />} title={area.label} onClick={() => go({ at: "area", id: area.id })}
            detail={area.id === "people" ? count(inside, "contact") : [known && count(known, "fact"), inside && count(inside, "item")].filter(Boolean).join(", ") || "Nothing yet"} trailing={fresh > 0 && <Chip tone="new">+{fresh} this week</Chip>} />;
        })}
        <Node {...node("loose")} icon={<CircleHelp className="size-4" />} title="Not organized" detail={loose.length ? count(loose.length, "item") : "Nothing yet"} onClick={() => go({ at: "loose" })} />
      </Column>
      <Column title="Agents">
        {agents.map(agent => <Node key={agent.id} {...node(agent.id)} icon={<AgentMark {...agent} />} title={agent.name}
          detail={agent.id === keeper ? "Looks after the Brain" : agent.reads ? `${agent.reads} reads this week` : "No reads yet"} onClick={() => "harness" in agent ? compose() : go({ at: "atom", id: agent.id })} />)}
        {connected.map(tool => <Node key={tool.id} {...node(tool.id)} icon={<Plug className="size-4" />} title={TOOLS.find(t => t.id === tool.tool)!.name} detail={`Outside Carbon · ${tool.reads} reads`} onClick={() => go({ at: "connect" })} />)}
        <Button variant="ghost" className="justify-start px-3 text-muted-foreground" onClick={() => open({ kind: "tool" })}><Plus />Connect another AI</Button>
      </Column>
    </div>
  </Page>;
}
