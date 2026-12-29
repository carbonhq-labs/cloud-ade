import { lazy, useEffect, type ReactNode } from "react";
import { Inbox, LayoutGrid, Library, Network, Plug, Search, X } from "./icons";

import ShortcutKeys from "@/components/ShortcutKeys";
import { Button } from "@/components/ui/button";
import { AREAS } from "./data";
import { AREA_ICONS } from "./parts";
import { useBrain } from "./store";
import "@/components/spaces/spaces.css";

const Overview = lazy(() => import("./Overview"));
const Sources = lazy(() => import("./Sources"));
const SourcePage = lazy(() => import("./SourcePage"));
const Area = lazy(() => import("./Area"));
const Items = lazy(() => import("./Items"));
const People = lazy(() => import("./People"));
const OrgChart = lazy(() => import("./OrgChart"));
const Review = lazy(() => import("./Review"));
const Connect = lazy(() => import("./Connect"));
const Locked = lazy(() => import("./Locked"));

function NavRow({ icon, label, current, onClick, trailing }: { icon: ReactNode; label: string; current?: boolean; onClick: () => void; trailing?: ReactNode }) {
  return <button type="button" className="spaces-nav" aria-current={current ? "page" : undefined} onClick={onClick}>
    {icon}<span className="truncate">{label}</span>{trailing !== undefined && <span className="ml-auto pl-2 text-xs font-normal text-muted-foreground tabular-nums">{trailing}</span>}
  </button>;
}

/// The Brain's own sidebar.
export function BrainNav() {
  const { page, go, open, facts, people, reviews, sources, atoms, owner } = useBrain();
  const label = "spaces-section-label mt-5! mb-1.5!";
  const broken = sources.some(s => s.status === "problem" || s.status === "waiting");
  return <>
    <button type="button" className="spaces-nav" onClick={() => open({ kind: "search" })}><Search />Search<ShortcutKeys ids={["search"]} className="ml-auto" /></button>
    <NavRow icon={<LayoutGrid />} label="Overview" current={page.at === "overview"} onClick={() => go({ at: "overview" })} />
    <div className="-mx-2 min-h-0 flex-1 overflow-y-auto px-2">
      <div className={label}>Areas</div>
      {AREAS.map(area => {
        const Icon = AREA_ICONS[area.id];
        return <NavRow key={area.id} icon={<Icon />} label={area.label} current={page.at === "area" && page.id === area.id} onClick={() => go({ at: "area", id: area.id })}
          trailing={area.id === "people" ? people.length : facts.filter(f => f.area === area.id).length} />;
      })}
      <NavRow icon={<Network />} label="Org chart" current={page.at === "org"} onClick={() => go({ at: "org" })} trailing={people.filter(p => p.group === "Team").length + atoms.length} />
      <div className={label}>Manage</div>
      <NavRow icon={<Inbox />} label="To review" current={page.at === "review"} onClick={() => go({ at: "review" })}
        trailing={owner && reviews.length ? <span className="text-foreground">{reviews.length}</span> : undefined} />
      <NavRow icon={<Library />} label="Sources" current={["sources", "source", "items", "loose"].includes(page.at)} onClick={() => go({ at: "sources" })}
        trailing={broken ? <span role="img" aria-label="A source needs attention" className="inline-block size-1.5 rounded-full bg-accent-command" /> : sources.length} />
      <NavRow icon={<Plug />} label="Other AIs" current={page.at === "connect"} onClick={() => go({ at: "connect" })} />
    </div>
  </>;
}

/// The Brain's pages, wherever they are shown.
export function BrainBody() {
  const { page } = useBrain();
  switch (page.at) {
    case "overview": return <Overview />;
    case "sources": return <Sources />;
    case "source": return <SourcePage key={page.id} id={page.id} />;
    case "items": return <Items />;
    case "loose": return <Items loose />;
    case "area": return page.id === "people" ? <People /> : <Area key={page.id} id={page.id} />;
    case "org": return <OrgChart />;
    case "review": return <Review />;
    case "connect": return <Connect />;
    case "locked": return <Locked />;
    default: return null;
  }
}

export function Toast() {
  const { toast, set } = useBrain();
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => set({ toast: null }), 6000);
    return () => clearTimeout(timer);
  }, [toast, set]);
  if (!toast) return null;
  return <div key={toast.id} role="status" className="fixed right-5 bottom-5 z-50 flex max-w-sm items-center gap-3 rounded-xl border border-border bg-popover py-2.5 pr-2.5 pl-4 text-ui text-popover-foreground shadow-card backdrop-blur-xl animate-in fade-in-0 slide-in-from-bottom-2 motion-reduce:animate-none">
    <span className="min-w-0">{toast.text}</span>
    {toast.undo && <Button size="sm" variant="secondary" onClick={() => { toast.undo?.(); set({ toast: null }); }}>Undo</Button>}
    <Button size="icon-xs" variant="ghost" aria-label="Dismiss" onClick={() => set({ toast: null })}><X /></Button>
  </div>;
}
