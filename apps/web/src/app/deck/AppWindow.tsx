import type { ReactNode } from "react";
import {
  ArrowLeft, ArrowRight, CircleDot, Cloud, Ellipsis, FileDiff, GitMerge, GitPullRequest, Globe, Laptop, Mic, Plus, Search,
  Server, Square, SquarePen,
} from "lucide-react";
import { ClaudeGlyph } from "@/components/ClaudeGlyph";
import { FxGlyph } from "@/components/FxGlyph";
import { GrokGlyph } from "@/components/GrokGlyph";
import { OpenAIGlyph } from "@/components/OpenAIGlyph";
import { PiGlyph } from "@/components/PiGlyph";
import { FilesGlyph, HomeGlyph, PenNibGlyph, TerminalGlyph, TimerGlyph } from "@/components/app/glyphs";
import { TrafficLights, cx } from "@/components/app/Window";
import { AtomAvatar } from "@/components/atoms/AtomAvatar";
import type { ATOM_COLORS, AtomLook } from "@/components/atoms/looks";
import { BrainGlyph } from "./BrainGlyph";
import a from "./app-window.module.css";

/// The desktop app's window as it ships today, copied by class from
/// `apps/desktop/src/components`. The site's own drawing in `components/app`
/// is an older app, and the home page still uses it.

const RAIL = 52;
const SIDEBAR = 240;

const AGENTS = { claude: ClaudeGlyph, codex: OpenAIGlyph, pi: PiGlyph, fx: FxGlyph, grok: GrokGlyph };
export type Agent = keyof typeof AGENTS;

const MACHINES = { mac: Laptop, cloud: Cloud, server: Server };
export type Machine = keyof typeof MACHINES;

const PROJECTS = { carbon: "#05a5b2", "carbonhq.sh": "#f97316", "launch-video": "#8b5cf6" };

// Cells of a 4 × 4 grid, lit in turn: `dotMotions.ts`.
const MOTIONS = {
  working: { ms: 1200, path: Array.from({ length: 16 }, (_, i) => (i * 3) % 16) },
  editing: { ms: 1440, path: [0, 1, 2, 3, 6, 5, 4, 8, 9, 10, 11, 14, 13, 12] },
  running: { ms: 960, path: [4, 5, 6, 7, 11, 10, 9, 8] },
  reading: { ms: 1600, path: Array.from({ length: 16 }, (_, i) => i) },
};
export type Activity = keyof typeof MOTIONS;

/// The app's working mark: a dot running round a small grid.
export function Dots({ state }: { state: Activity }) {
  const { ms, path } = MOTIONS[state];
  return (
    <svg viewBox="0 0 11 11" aria-hidden className={cx("size-[11px] shrink-0 text-foreground", a.dots)} fill="currentColor">
      {path.map((cell, i) => (
        <circle key={i} cx={1 + (cell % 4) * 3} cy={1 + Math.floor(cell / 4) * 3} r={1}
          style={{ animationDuration: `${ms}ms`, animationDelay: `${Math.round((i / path.length - 1) * ms)}ms` }} />
      ))}
    </svg>
  );
}

export function Pull({ number, state = "open" }: { number: number; state?: "open" | "merged" | "running" }) {
  const Icon = state === "merged" ? GitMerge : GitPullRequest;
  return (
    <span className={cx("flex shrink-0 items-center gap-0.5 text-xs leading-4",
      state === "merged" ? "text-accent-merged" : state === "running" ? "text-accent-command" : "text-accent-add")}>
      <Icon className="size-3" />#{number}
    </span>
  );
}

/// One row under Atoms: the avatar with its agent's mark, and the last thing it said.
export function AtomRow({ look, tint, name, agent, preview, age, activity }: {
  look: AtomLook; tint: keyof typeof ATOM_COLORS; name: string; agent: Agent; preview: string; age?: string; activity?: Activity;
}) {
  const Icon = AGENTS[agent];
  return (
    <div className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5">
      <span className="relative grid size-8 shrink-0 place-items-center overflow-hidden rounded-[5px]">
        <AtomAvatar look={look} tint={tint} size={32} presence={activity ? "working" : "idle"} decorative />
        <Icon className="absolute right-px bottom-px size-2.5 fill-current" />
      </span>
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex items-center justify-between gap-2 text-sm leading-5 text-foreground/80">
          <span className="truncate">{name}</span>
          {activity ? <Dots state={activity} /> : <span className="text-xs text-muted-foreground">{age}</span>}
        </span>
        <span className={cx("text-xs leading-4 text-muted-foreground", a.fade)}>{preview}</span>
      </span>
    </div>
  );
}

/// One row under Threads: its title over its project, agent, machine and pull request.
export function ThreadRow({ title, project, agent, machine = "mac", age, activity, pull, mark, active }: {
  title: string; project: keyof typeof PROJECTS; agent: Agent; machine?: Machine; age?: string; activity?: Activity;
  pull?: ReactNode; mark?: "unread" | "asking"; active?: boolean;
}) {
  const Icon = AGENTS[agent];
  const Device = MACHINES[machine];
  return (
    <div className={cx("relative flex min-h-13 w-full shrink-0 items-center rounded-md py-1.5 pr-2",
      active ? "bg-sidebar-accent text-sidebar-accent-foreground" : "text-sidebar-foreground/80")}>
      <span className="flex w-2 shrink-0 items-center self-stretch">
        {mark && <span className={cx("h-1.5 w-0.5 rounded-[1px]", mark === "asking" ? "bg-accent-command" : "bg-accent-add")} />}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex h-5 items-center gap-1.5">
          <span className={cx("min-w-0 flex-1 text-sm leading-5", a.fade)}>{title}</span>
          {activity ? <Dots state={activity} /> : <span className="shrink-0 text-xs leading-4 text-muted-foreground/75">{age}</span>}
        </span>
        <span className="flex h-4 items-center gap-1.5 text-xs leading-4 text-muted-foreground/75">
          <span className="grid size-3.5 shrink-0 place-items-center rounded-[3px] bg-current/10 text-[10px] leading-none font-semibold tracking-tight"
            style={{ color: PROJECTS[project] }}>{project.slice(0, 2).toUpperCase()}</span>
          <span className="min-w-0 flex-1 truncate">{project}</span>
          <Icon className="size-3 shrink-0 fill-current text-muted-foreground/55" />
          <Device className="size-3 shrink-0 text-muted-foreground/55" strokeWidth={1.75} />
          {pull}
        </span>
      </span>
    </div>
  );
}

const Small = ({ children }: { children: ReactNode }) =>
  <span className="grid size-6 shrink-0 place-items-center text-muted-foreground">{children}</span>;

function Heading({ children }: { children: ReactNode }) {
  return (
    <div className="flex shrink-0 items-center gap-1 pr-2 pl-4 text-ui">
      <span className="mr-auto">{children}</span>
      <Small><Plus className="size-4" /></Small>
      <Small><Ellipsis className="size-4" /></Small>
    </div>
  );
}

function Sidebar({ atoms, threads }: { atoms: ReactNode; threads: ReactNode }) {
  return (
    <div className="flex shrink-0 flex-col overflow-hidden border-r border-hairline bg-surface-frame/50" style={{ width: SIDEBAR }}>
      <div className="flex h-11 shrink-0 items-center gap-1 pr-2 pl-4">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/icon-dark.svg" alt="" width={20} height={20} className="mr-auto" />
        <Small><Search className="size-3.5" /></Small>
        <Small><SquarePen className="size-3.5" /></Small>
      </div>
      <div className="mt-3 mb-2"><Heading>Atoms</Heading></div>
      <div className="px-2">{atoms}</div>
      <div className="mt-4 mb-1"><Heading>Threads</Heading></div>
      <div className="flex min-h-0 flex-1 flex-col gap-px overflow-hidden px-2 pb-3">{threads}</div>
    </div>
  );
}

const Door = ({ lit, children }: { lit?: boolean; children: ReactNode }) => (
  <span className={cx("grid size-9 place-items-center rounded-lg", lit ? "bg-sidebar-accent text-foreground" : "text-muted-foreground")}>{children}</span>
);

export type Place = "home" | "brain" | "design";

/// The doors a released build draws: Brain and Board stay off until switched on,
/// so Brain's shows on its own page alone.
function Rail({ place = "home" }: { place?: Place }) {
  return (
    <div className="flex shrink-0 flex-col items-center gap-1 pt-1" style={{ width: RAIL }}>
      <Door lit={place === "home"}><HomeGlyph /></Door>
      {place === "brain" && <Door lit><BrainGlyph name="brain" className="size-4.5" /></Door>}
      <Door><FilesGlyph /></Door>
      <Door><TimerGlyph /></Door>
      <Door lit={place === "design"}><PenNibGlyph /></Door>
      <Door><CircleDot className="size-4.5" /></Door>
      <span className="flex-1" />
      <Door>
        <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden>
          <circle cx="12" cy="12" r="9" opacity="0.18" />
          <circle cx="12" cy="12" r="9" pathLength="100" strokeLinecap="round" strokeDasharray="100" strokeDashoffset="28" transform="rotate(-90 12 12)" />
          <path d="m12 8 4 4-4 4-4-4z" fill="currentColor" stroke="none" opacity="0.5" />
        </svg>
      </Door>
      <Door>
        <span className="grid size-6 place-items-center rounded-full bg-[color-mix(in_srgb,#f97316_86%,black)] text-[10px] leading-none font-semibold text-white">MD</span>
      </Door>
    </div>
  );
}

const STROKE = { fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round" } as const;

// No clip path, unlike the site's: its id would be shared with the window on
// the next slide, and a hidden slide's clip hides the shape.
function SidebarGlyph() {
  return (
    <svg viewBox="0 0 24 24" className="size-4" aria-hidden {...STROKE}>
      <path d="M9.5 5h-4A2.5 2.5 0 0 0 3 7.5v9A2.5 2.5 0 0 0 5.5 19h4z" fill="currentColor" stroke="none" />
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
    </svg>
  );
}

function PhoneGlyph() {
  return (
    <svg viewBox="0 0 18 18" className="size-4" aria-hidden {...STROKE}>
      <path d="M10.5 2H7.5V2.75H10.5V2Z" />
      <rect x="3.75" y="1.75" width="10.5" height="14.5" rx="2" />
    </svg>
  );
}

function SummaryGlyph() {
  return (
    <svg viewBox="0 0 18 18" className="size-4.5" aria-hidden {...STROKE}>
      <path d="M8.25 9h7.5M8.25 3.75h7.5M8.25 14.25h7.5" />
      <path d="M2.25 7.75v2.5L4.75 9zM2.25 13v2.5l2.5-1.25zM2.25 2.5V5l2.5-1.25z" fill="currentColor" />
    </svg>
  );
}

export function Tool({ lit, children }: { lit?: boolean; children: ReactNode }) {
  return <span className={cx("grid size-7 shrink-0 place-items-center rounded-lg", lit ? "bg-accent text-foreground" : "text-muted-foreground")}>{children}</span>;
}

const WINDOW = "app-frame relative flex h-full w-full flex-col overflow-hidden rounded-xl border border-border text-foreground shadow-window select-none";

/// The titlebar over the rail and the sidebar, with the divider standing on the sidebar's edge.
function TitlebarStart({ sidebar }: { sidebar: number }) {
  return (
      <div className="flex shrink-0 items-center" style={{ width: RAIL + sidebar + 1 }}>
        <TrafficLights className="w-[84px] shrink-0 pl-[19px]" />
        <Tool><ArrowLeft className="size-4" /></Tool>
        <span className="opacity-40"><Tool><ArrowRight className="size-4" /></Tool></span>
        <Tool><SidebarGlyph /></Tool>
        <span className="absolute h-4 w-px bg-hairline" style={{ left: RAIL + sidebar }} />
      </div>
  );
}

/// The window on a page of its own, whose sheet is all the page's: Design, Brain.
export function PageWindow({ place, tabs, tools, sidebar, children }: {
  place: Place; tabs: ReactNode; tools?: ReactNode;
  /// How wide the page's own sidebar is.
  sidebar: number; children: ReactNode;
}) {
  return (
    <div data-app-window className={WINDOW}>
      <div className="relative flex h-(--titlebar-h) shrink-0 items-center pr-2">
        <TitlebarStart sidebar={sidebar} />
        <div data-tab-strip className="-ml-0.5 flex min-w-0 flex-1 items-center gap-0.5 self-stretch overflow-hidden pl-2.5">{tabs}</div>
        {tools}
      </div>
      <div className="flex min-h-0 flex-1 pr-2 pb-2">
        <Rail place={place} />
        <div className={cx("app-sheet flex min-w-0 flex-1 overflow-hidden rounded-[8px]", a.sheet)}>{children}</div>
      </div>
    </div>
  );
}

/// The whole window: titlebar, rail, then the sheet holding the sidebar and the chat.
export function AppWindow({ tabs, atoms, threads, panel, panelBar, panelWidth = 0, children }: {
  tabs: ReactNode; atoms: ReactNode; threads: ReactNode; panel?: ReactNode; panelBar?: ReactNode; panelWidth?: number; children: ReactNode;
}) {
  return (
    <div data-app-window className={WINDOW}>
      <div className="relative flex h-(--titlebar-h) shrink-0 items-center pr-2">
        <TitlebarStart sidebar={SIDEBAR} />
        <div data-tab-strip className="-ml-0.5 flex min-w-0 flex-1 items-center gap-0.5 self-stretch overflow-hidden pl-2.5">{tabs}</div>
        <div className="flex shrink-0 items-center gap-0.5 pr-1 pl-2">
          <Tool><FileDiff className="size-4" /></Tool>
          <Tool><TerminalGlyph className="size-4" /></Tool>
          {panel && <Tool lit><GitPullRequest className="size-4" /></Tool>}
          <Tool><Globe className="size-4" /></Tool>
          <Tool><PhoneGlyph /></Tool>
          <Tool><SummaryGlyph /></Tool>
        </div>
        {panel && (
          <div className="relative flex shrink-0 items-center self-stretch" style={{ width: panelWidth + 6 }}>
            <span className="absolute left-0 h-4 w-px bg-hairline" />
            <div data-tab-strip className="flex min-w-0 flex-1 items-center gap-0.5 self-stretch overflow-hidden pl-4">{panelBar}</div>
          </div>
        )}
      </div>
      <div className="flex min-h-0 flex-1 pr-2 pb-2">
        <Rail />
        <div className="flex min-w-0 flex-1 gap-1.5">
          <div className={cx("app-sheet flex min-w-0 flex-1 overflow-hidden rounded-[8px]", a.sheet)}>
            <Sidebar atoms={atoms} threads={threads} />
            <div className="flex min-w-0 flex-1 flex-col">{children}</div>
          </div>
          {panel && <div className={cx("app-sheet flex shrink-0 overflow-hidden rounded-[8px]", a.sheet)} style={{ width: panelWidth }}>{panel}</div>}
        </div>
      </div>
    </div>
  );
}

/// The follow-up box: one pill, with what runs it in the row underneath.
export function Composer({ running, model, effort, agent, children, usage }: {
  /// Mid-turn, when an empty box offers Stop where the mic was.
  running?: boolean; agent: Agent; model: string; effort: string; children: ReactNode; usage: { full: number; tokens: string; cost: string };
}) {
  const Icon = AGENTS[agent];
  return (
    <div className="shrink-0 px-4 pb-4">
      <div className="flex items-center gap-1 rounded-[23px] border border-border bg-composer py-2 pr-2 pl-3">
        <span className="min-w-0 flex-1 truncate px-1 text-sm leading-[1.4] text-muted-foreground/75">Ask anything, @ to mention, / for commands</span>
        <span className="grid size-7 place-items-center text-muted-foreground"><Plus className="size-4" /></span>
        {running && <span className="grid size-7 place-items-center text-muted-foreground"><Mic className="size-4" /></span>}
        <span className="grid size-7 place-items-center rounded-full bg-foreground text-background">
          {running ? <Square className="size-3 fill-current" /> : <Mic className="size-4" />}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-x-0.5 px-2.5 pt-1.5 text-ui font-medium text-muted-foreground">
        <span className="flex h-7 items-center gap-1.5 px-1.5">
          <Icon className="size-3.5" />
          <span className="text-foreground">{model}</span>
          <span className="text-muted-foreground/60">{effort}</span>
          <span className={a.caret} />
        </span>
        {children}
        <span className="ml-auto flex items-center">
          <svg viewBox="0 0 24 24" className="mx-1.5 size-3.5" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden>
            <circle cx="12" cy="12" r="9" opacity="0.25" />
            <circle cx="12" cy="12" r="9" pathLength="100" strokeLinecap="round" strokeDasharray="100" strokeDashoffset={100 - usage.full} transform="rotate(-90 12 12)" />
          </svg>
          <span className="flex h-6 items-baseline gap-1 px-2 leading-6 whitespace-nowrap tabular-nums">
            <span className="text-foreground">{usage.tokens}</span> tokens <span className="ml-0.5 text-foreground/50">{usage.cost}</span>
          </span>
        </span>
      </div>
    </div>
  );
}

export function Stance() {
  return (
    <span className="flex h-7 items-center gap-1 px-1.5">
      <svg viewBox="0 0 18 18" className="size-3.5" fill="currentColor" aria-hidden>
        <path d="M14.783,2.813l-5.25-1.68c-.349-.112-.718-.111-1.066,0L3.216,2.813c-.728,.233-1.216,.903-1.216,1.667v6.52c0,3.508,4.946,5.379,6.46,5.869,.177,.057,.358,.086,.54,.086s.362-.028,.538-.085c1.516-.49,6.462-2.361,6.462-5.869V4.48c0-.764-.489-1.434-1.217-1.667Zm-2.681,4.389l-3.397,4.5c-.128,.169-.322,.276-.534,.295-.021,.002-.043,.003-.065,.003-.189,0-.372-.071-.511-.201l-1.609-1.5c-.303-.283-.32-.757-.038-1.06,.284-.303,.758-.319,1.06-.038l1.001,.933,2.896-3.836c.25-.33,.72-.396,1.051-.146,.331,.25,.396,.72,.146,1.051Z" />
      </svg>
      Auto
    </span>
  );
}

export const Transcript = ({ children }: { children: ReactNode }) =>
  <div className="flex min-h-0 flex-1 flex-col gap-12 overflow-hidden px-6 pt-6">{children}</div>;

export const Turn = ({ prompt, children }: { prompt?: string; children: ReactNode }) => (
  <div className="flex flex-col gap-[18px] text-[13px] leading-normal">
    {prompt && <div className="max-w-[85%] self-end rounded-[8px] bg-muted px-3 py-2">{prompt}</div>}
    {children}
  </div>
);

export const Worked = ({ time }: { time: string }) => <div className="text-muted-foreground/75">Worked for {time}</div>;

export { a as appStyles };
