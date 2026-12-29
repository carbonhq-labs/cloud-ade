import { useState } from "react";
import { Bot, CircleHelp, Documents, Files, Inbox, Library, MessageSquare, Network, Plug, Plus, ShoppingBag, LayoutGrid, type Icon as IconType } from "./icons";

import NavButtons from "@/components/layout/NavButtons";
import { RAIL_W } from "@/components/layout/Rail";
import TabStrip from "@/components/layout/TabStrip";
import { ItemTab } from "@/components/layout/ViewTabs";
import WindowToolbar from "@/components/layout/WindowToolbar";
import { SidebarToggle } from "@/components/Sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useDragReorder } from "@/hooks/useDragReorder";
import { useDigitHotkey, useHotkey } from "@/hooks/useHotkey";
import { IS_MAC } from "@/lib/platform";
import { AREAS, type OrgAtom, type Source } from "./data";
import { AREA_ICONS } from "./parts";
import { useBrain, type Page, type ThreadRow } from "./store";

export type Place = "home" | "brain" | "spaces";
export const placeOf = (page: Page): Place => ["thread", "new", "atom", "market"].includes(page.at) ? "home" : page.at === "artifacts" ? "spaces" : "brain";

type Tab = { id: number; page: Page };
type Trail = { tabs: Tab[]; active: number; past: Page[]; at: number };
const same = (a: Page, b: Page) => a === b || JSON.stringify(a) === JSON.stringify(b);

/// Moves the trail to a page opened anywhere in the app: back or forward along it,
/// else a step on. Each place keeps its own tabs, as in the app.
function follow(trail: Trail, page: Page): Trail {
  const here = trail.tabs.find(t => t.id === trail.active)!;
  const near = [trail.at - 1, trail.at + 1].find(i => trail.past[i] === page);
  const past = near !== undefined ? trail.past : [...trail.past.slice(0, trail.at + 1), page];
  const moved = near !== undefined ? { past, at: near } : same(trail.past[trail.at], page) ? { past: trail.past.map((p, i) => i === trail.at ? page : p), at: trail.at } : { past, at: past.length - 1 };
  const kept = trail.tabs.find(t => t.page === page) ?? (placeOf(here.page) === placeOf(page) ? here : trail.tabs.filter(t => placeOf(t.page) === placeOf(page)).at(-1));
  if (kept) return { ...moved, active: kept.id, tabs: trail.tabs.map(t => t.id === kept.id ? { ...t, page } : t) };
  const id = Math.max(...trail.tabs.map(t => t.id)) + 1;
  return { ...moved, active: id, tabs: [...trail.tabs, { id, page }] };
}

const LOOKS: Partial<Record<Page["at"], [string, IconType]>> = {
  overview: ["Overview", LayoutGrid], loose: ["Not organized", CircleHelp], org: ["Org chart", Network], review: ["To review", Inbox],
  sources: ["Sources", Library], items: ["Everything saved", Documents], connect: ["Other AIs", Plug],
  new: ["New thread", MessageSquare], artifacts: ["Artifacts", Files], market: ["Marketplace", ShoppingBag],
};
type Named = { sources: Source[]; threads: ThreadRow[]; atoms: OrgAtom[] };
function lookOf(page: Page, { sources, threads, atoms }: Named): [string, IconType] {
  if (page.at === "area") return [AREAS.find(a => a.id === page.id)!.label, AREA_ICONS[page.id]];
  if (page.at === "source") return [sources.find(s => s.id === page.id)?.name ?? "Source", Library];
  if (page.at === "thread") return [threads.find(t => t.id === page.id)?.title ?? "Thread", MessageSquare];
  if (page.at === "atom") return [atoms.find(a => a.id === page.id)?.name ?? "Atom", Bot];
  return LOOKS[page.at] ?? ["Brain", LayoutGrid];
}

/// The Mac's own three, which a browser tab has not got.
export function WindowButtons() {
  return IS_MAC && <div aria-hidden className="absolute top-1/2 left-[13px] flex -translate-y-1/2 gap-[8.5px]">
    {["#ff5f57", "#febc2e", "#28c840"].map(color => <span key={color} className="size-3.5 rounded-full" style={{ background: color, boxShadow: "inset 0 0 0 0.5px rgb(0 0 0 / 0.2)" }} />)}
  </div>;
}

/// This place's tabs and the pages walked through, following whatever page is opened.
function useTabs(enabled: boolean) {
  const { page, go, sources, threads, atoms } = useBrain();
  const [trail, setTrail] = useState<Trail>({ tabs: [{ id: 0, page }], active: 0, past: [page], at: 0 });
  if (trail.tabs.find(t => t.id === trail.active)!.page !== page) setTrail(follow(trail, page));

  const place = placeOf(page);
  const mine = (t: Tab) => placeOf(t.page) === place;
  const tabs = trail.tabs.filter(mine);
  const drag = useDragReorder(tabs, t => t.id, (tab, _delta, to) => {
    const rest = tabs.filter(t => t.id !== tab.id);
    rest.splice(to, 0, tab);
    setTrail(s => ({ ...s, tabs: [...s.tabs.filter(t => !mine(t)), ...rest] }));
  }, "x");
  const step = (delta: number) => go(tabs[(tabs.findIndex(t => t.id === trail.active) + delta + tabs.length) % tabs.length].page);
  const add = () => {
    const fresh: Page = { at: place === "home" ? "new" : "overview" };
    setTrail(s => ({ ...s, tabs: [...s.tabs, { id: Math.max(...s.tabs.map(t => t.id)) + 1, page: fresh }] }));
    go(fresh);
  };
  const close = (tab: Tab) => {
    const i = tabs.findIndex(t => t.id === tab.id), next = tabs[i + 1] ?? tabs[i - 1];
    const lit = tab.id === trail.active;
    setTrail(s => { const kept = lit ? follow(s, next.page) : s; return { ...kept, tabs: kept.tabs.filter(t => t.id !== tab.id) }; });
    if (lit) go(next.page);
  };
  useHotkey("tab.prev", () => step(-1), { page: true, enabled });
  useHotkey("tab.next", () => step(1), { page: true, enabled });
  useHotkey("tab.close", () => close(tabs.find(t => t.id === trail.active)!), { page: true, enabled: enabled && tabs.length > 1 });
  useDigitHotkey("tab.pick", slot => { const tab = tabs[slot === 8 ? tabs.length - 1 : slot]; if (tab) go(tab.page); }, { page: true, enabled });

  const strip = (alignX: number) => <TabStrip listRef={drag.list} alignX={alignX} label="Tabs">
    {drag.shown.map((tab, i) => {
      const [label, Icon] = lookOf(tab.page, { sources, threads, atoms });
      return <ItemTab key={tab.id} icon={<Icon className="size-3.5 shrink-0 text-muted-foreground" />} label={label} active={tab.id === trail.active} onPick={() => go(tab.page)}
        onClose={tabs.length > 1 ? () => close(tab) : undefined} onPointerDown={e => drag.start(e, i)} transform={drag.offset(i)} held={drag.drag?.from === i} gliding={!!drag.drag && drag.drag.from !== i} />;
    })}
    {(place === "brain" || place === "home") && page.at !== "locked" && <Tooltip delayDuration={700}>
      <TooltipTrigger asChild><button type="button" aria-label="New tab" onClick={add} className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"><Plus className="size-3.5" /></button></TooltipTrigger>
      <TooltipContent side="bottom">New tab</TooltipContent>
    </Tooltip>}
  </TabStrip>;
  return { trail, strip };
}

/// The Brain's tabs alone, for a window that has its own top row.
export function BrainTabs({ alignX, enabled }: { alignX: number; enabled: boolean }) {
  return useTabs(enabled).strip(alignX);
}

/// The window's top row: window buttons, back and forward, the sidebar toggle and this place's tabs.
export default function Titlebar({ sidebar, collapsed, onToggle }: { sidebar: number; collapsed: boolean; onToggle: () => void }) {
  const { settings, go } = useBrain();
  const { trail, strip } = useTabs(!settings);
  const move = (delta: number) => { const next = trail.past[trail.at + delta]; if (next) go(next); };
  useHotkey("nav.back", () => move(-1), { page: true, enabled: !settings });
  useHotkey("nav.forward", () => move(1), { page: true, enabled: !settings });

  const edge = sidebar ? RAIL_W + sidebar : 0;
  return <WindowToolbar fullscreen={false}>
    <WindowButtons />
    <div className="flex shrink-0 items-center">
      <NavButtons canBack={trail.at > 0} canForward={trail.at < trail.past.length - 1} onBack={() => move(-1)} onForward={() => move(1)} />
      <SidebarToggle onToggle={onToggle} expanded={!collapsed} />
    </div>
    <span aria-hidden className={edge ? "toolbar-divider absolute h-4 w-px shrink-0 bg-hairline" : "toolbar-divider h-4 w-px shrink-0 bg-hairline"} style={edge ? { left: edge } : undefined} />
    {strip(edge ? edge + 9 : 0)}
  </WindowToolbar>;
}
