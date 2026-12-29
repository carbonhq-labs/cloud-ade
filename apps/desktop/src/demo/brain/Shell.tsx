import { lazy, Suspense, useState, type CSSProperties, type ReactNode } from "react";
import { Palette } from "./icons";

import AppShell, { SidebarFrame, SlidingSidebar } from "@/components/layout/AppShell";
import { useSidebarResize } from "@/components/ResizeHandle";
import Segmented from "@/components/Segmented";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SelectField } from "@/components/ui/select-field";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { writeDraft } from "@/hooks/useDraft";
import { useHotkey } from "@/hooks/useHotkey";
import { useTheme } from "@/hooks/useTheme";
import { focusComposerEnd } from "@/lib/composerFocus";
import BrainRail from "./BrainRail";
import Dialogs from "./Dialogs";
import HomeSidebar, { HomeWorkspace } from "./HomeSidebar";
import { BrainBody, BrainNav, Toast } from "./Pages";
import { SUGGESTED } from "./answers";
import { BRAIN } from "./settingsTab";
import { useBrain, type Page } from "./store";
import Titlebar, { placeOf } from "./Titlebar";

const Settings = lazy(() => import("./Settings"));
const Setup = lazy(() => import("./Setup"));
const Thread = lazy(() => import("./Thread"));
const AtomChat = lazy(() => import("./Thread").then(m => ({ default: m.AtomChat })));
const NewThread = lazy(() => import("./Composer").then(m => ({ default: m.HomeComposer })));
const Artifacts = lazy(() => import("./Artifacts"));
const Market = lazy(() => import("./Market"));

/// Every demo page, and where each one opens the same app.
export const DEMOS: { file: string; label: string; page: Page; settings?: typeof BRAIN }[] = [
  { file: "brain", label: "Overview", page: { at: "overview" } },
  { file: "brain-start", label: "Start", page: { at: "setup" } },
  { file: "brain-sources", label: "Sources", page: { at: "sources" } },
  { file: "brain-areas", label: "Areas", page: { at: "area", id: "business" } },
  { file: "brain-people", label: "People", page: { at: "area", id: "people" } },
  { file: "brain-review", label: "To review", page: { at: "review" } },
  { file: "brain-threads", label: "Threads", page: { at: "thread", id: "renewal" } },
  { file: "brain-connect", label: "Other AIs", page: { at: "connect" } },
  { file: "brain-access", label: "Brain settings", page: { at: "overview" }, settings: BRAIN },
  { file: "brain-artifacts", label: "Artifacts", page: { at: "artifacts" } },
  { file: "brain-marketplace", label: "Marketplace", page: { at: "market" } },
];

function Body() {
  const { page } = useBrain();
  switch (page.at) {
    case "new": return <NewThread />;
    case "thread": return <Thread key={page.id} id={page.id} />;
    case "atom": return <AtomChat key={page.id} id={page.id} />;
    case "market": return <Market />;
    default: return <BrainBody />;
  }
}

function Workspace({ collapsed, width, handle }: { collapsed: boolean; width: number; handle: ReactNode }) {
  const { page } = useBrain();
  if (page.at === "locked") return <main className="content-backdrop flex min-w-0 flex-1"><Suspense fallback={null}><BrainBody /></Suspense></main>;
  if (page.at === "artifacts") return <Suspense fallback={null}><Artifacts collapsed={collapsed} width={width} handle={handle} /></Suspense>;
  const place = placeOf(page);
  return <div className="spaces-workspace" style={{ "--spaces-sidebar-w": `${width}px` } as CSSProperties}>
    <div className="spaces-body">
      {place === "home" ? <SlidingSidebar open={!collapsed} ready><SidebarFrame><HomeSidebar /></SidebarFrame></SlidingSidebar> : <div className="spaces-sidebar-frame" data-open={!collapsed} inert={collapsed || undefined}>
        <aside aria-label="Brain" className="spaces-sidebar"><BrainNav /></aside>{!collapsed && handle}
      </div>}
      <main className="content-backdrop spaces-main library-pane"><Suspense fallback={null}><Body /></Suspense></main>
    </div>
  </div>;
}

/// The strip above the app that belongs to the demo: which page, who is looking, and what goes wrong.
function DemoStrip() {
  const { page, owner, set, sources, reset, go, writer, left, say } = useBrain();
  const [theme, setTheme] = useState(false);
  const here = DEMOS.find(d => location.pathname.endsWith(`/${d.file}.html`)) ?? DEMOS[0];
  const fill = () => {
    if (left === 0) return;
    set({ sources: [...sources.filter(s => s.id !== "s-confluence"), { id: "s-confluence", name: "Confluence", kind: "sync", service: "confluence", detail: "Every space", scope: "Every space",
      pages: left, target: left + 84_000, status: "waiting", updated: "Just now", feeds: ["playbooks"], visibility: "source" }] });
    say("The plan is full. New pages wait.");
  };
  return <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-1.5 text-ui">
    <span className="font-medium">Carbon Brain demo</span>
    <SelectField label="Demo page" size="sm" value={here.file} options={DEMOS.map(d => ({ value: d.file, label: d.label }))} onChange={file => { location.href = `/demo/${file}.html`; }} />
    <span className="hidden text-muted-foreground lg:inline">Real facts and team, made-up customers and numbers.</span>
    <div className="ml-auto flex flex-wrap items-center gap-1.5">
      {(page.at === "new" || page.at === "thread" || page.at === "atom") && <DropdownMenu>
        <DropdownMenuTrigger asChild><Button size="sm" variant="ghost">Try a question</Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" onCloseAutoFocus={e => { e.preventDefault(); focusComposerEnd(); }}>{SUGGESTED.map(q => <DropdownMenuItem key={q} onSelect={() => writeDraft(page.at === "new" ? null : page.id, q)}>{q}</DropdownMenuItem>)}</DropdownMenuContent>
      </DropdownMenu>}
      <Segmented label="Looking as" value={owner ? "owner" : "member"} onPick={who => set({ owner: who === "owner" })} options={[{ value: "owner", label: "Owner" }, { value: "member", label: "Member" }]} />
      <Button size="sm" variant="ghost" aria-pressed={page.at === "locked"} onClick={() => go(page.at === "locked" ? { at: "overview" } : { at: "locked" })}>{page.at === "locked" ? "With workspace" : "No workspace"}</Button>
      <Button size="sm" variant="ghost" onClick={() => set({ writer: { ...writer, mac: !writer.mac } })}>{writer.mac ? "Mac offline" : "Mac online"}</Button>
      <Button size="sm" variant="ghost" onClick={fill}>Fill the plan</Button>
      <Button size="sm" variant="ghost" onClick={() => reset(here.page, here.settings)}>Reset</Button>
      <Tooltip><TooltipTrigger asChild><Button size="icon-sm" variant="ghost" aria-label="Theme" aria-pressed={theme} onClick={() => setTheme(!theme)}><Palette /></Button></TooltipTrigger><TooltipContent>Theme</TooltipContent></Tooltip>
    </div>
    {theme && <DemoThemeBar />}
  </header>;
}

export default function Shell() {
  const { page, settings, open, openSettings } = useBrain();
  useTheme();
  const [collapsed, setCollapsed] = useState(false);
  const { style, handle } = useSidebarResize();
  const width = Number(style.width);
  const toggle = () => setCollapsed(value => !value);
  useHotkey("sidebar.toggle", toggle);
  useHotkey("settings", () => openSettings(), { enabled: page.at !== "setup" });
  useHotkey("search", () => open({ kind: "search" }), { enabled: !settings && placeOf(page) !== "home" && page.at !== "setup" && page.at !== "locked", page: true });
  return <HomeWorkspace><div className="flex h-screen flex-col bg-background text-foreground">
    <DemoStrip />
    {/* Each part waits by itself, or a page still loading hides the whole window. */}
    <Suspense fallback={null}>
      {page.at === "setup" ? <Setup /> : <>{settings && <div className="min-h-0 flex-1"><Suspense fallback={null}><Settings collapsed={collapsed} onToggle={toggle} /></Suspense></div>}<div hidden={!!settings} className="min-h-0 flex-1">
        <AppShell rail={<BrainRail />} sidebar={null} footer={null} pageOpen page={<Workspace collapsed={collapsed} width={width} handle={handle} />}
          header={<Titlebar sidebar={collapsed || page.at === "locked" ? 0 : width} collapsed={collapsed} onToggle={toggle} />}>{null}</AppShell>
      </div></>}
    </Suspense>
    <Suspense fallback={null}><Dialogs /></Suspense>
    <Toast />
  </div></HomeWorkspace>;
}
