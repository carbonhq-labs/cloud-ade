import type { ReactNode } from "react";
import { ClaudeGlyph } from "@/components/ClaudeGlyph";
import { OpenAIGlyph } from "@/components/OpenAIGlyph";
import { FilesGlyph, PenNibGlyph } from "@/components/app/glyphs";
import { AddTab, ItemTab } from "@/components/app/Tabs";
import { AtomAvatar } from "@/components/atoms/AtomAvatar";
import { PageWindow } from "./AppWindow";
import { BrainGlyph, type BrainIcon } from "./BrainGlyph";
import { Frame } from "./Windows";

const SIDEBAR = 184;
const COLUMN = 204;
const GAP = 52;
const HEAD = 36;
const ROW = 60;

type Item = { id: string; icon: ReactNode; title: string; detail: string; chip?: string };

// eslint-disable-next-line @next/next/no-img-element
const logo = (src: string) => <img src={src} alt="" width={16} height={16} />;

const SOURCES: Item[] = [
  { id: "notion", icon: logo("/deck/logos/notion.webp"), title: "Notion", detail: "299,000 documents" },
  { id: "drive", icon: logo("/deck/logos/gdrive.webp"), title: "Google Drive", detail: "24,600 documents" },
  { id: "uploads", icon: <BrainGlyph name="uploads" />, title: "Uploads", detail: "18,240 documents" },
  { id: "site", icon: logo("/icon-dark.svg"), title: "carbonhq.sh", detail: "42 pages" },
  { id: "spaces", icon: <FilesGlyph className="size-4" />, title: "Spaces", detail: "21 documents" },
  { id: "canvas", icon: <PenNibGlyph className="size-4" />, title: "Canvas", detail: "6 boards" },
  { id: "slack", icon: logo("/deck/logos/slack.webp"), title: "Slack", detail: "Read when an agent asks" },
];

const AREAS: (Item & { id: BrainIcon })[] = [
  { id: "business", icon: <BrainGlyph name="business" />, title: "Business", detail: "What we sell", chip: "+1" },
  { id: "customers", icon: <BrainGlyph name="customers" />, title: "Customers", detail: "Who we build for" },
  { id: "people", icon: <BrainGlyph name="people" />, title: "People", detail: "Who to ask", chip: "+2" },
  { id: "voice", icon: <BrainGlyph name="voice" />, title: "Voice", detail: "How we sound" },
  { id: "playbooks", icon: <BrainGlyph name="playbooks" />, title: "Playbooks", detail: "How to do the work" },
  { id: "learnings", icon: <BrainGlyph name="learnings" />, title: "Learnings", detail: "What we decided", chip: "+2" },
];

const AGENTS: Item[] = [
  { id: "sage", icon: <AtomAvatar look="tripod" tint="blue" size={20} presence="idle" decorative />, title: "Sage", detail: "Looks after the Brain" },
  { id: "archie", icon: <AtomAvatar look="halo" tint="orange" size={20} presence="idle" decorative />, title: "Archie", detail: "69 reads this week" },
  { id: "claude", icon: <ClaudeGlyph className="size-4 fill-current" />, title: "Claude Code", detail: "31 reads this week" },
  { id: "codex", icon: <OpenAIGlyph className="size-4 fill-current" />, title: "Codex", detail: "14 reads this week" },
  { id: "outside", icon: <BrainGlyph name="plug" />, title: "Claude", detail: "Outside Carbon · 32 reads" },
];

const FEEDS: Record<string, BrainIcon[]> = {
  notion: ["business", "customers", "playbooks", "learnings"], drive: ["customers", "people", "learnings"], uploads: ["business", "voice"],
  site: ["business", "voice"], spaces: ["voice", "playbooks"], canvas: ["playbooks"], slack: ["people", "learnings"],
};
const READS: Partial<Record<BrainIcon, string[]>> = {
  business: ["sage", "archie", "claude"], customers: ["sage", "archie"], people: ["archie", "outside"], voice: ["archie", "claude"],
  playbooks: ["claude", "codex"], learnings: ["codex", "outside"],
};

/// The curves from each row of one column to the rows it feeds in the next.
function wires(from: Item[], to: Item[], column: number, joins: Record<string, string[] | undefined>) {
  const middle = (i: number) => HEAD + i * ROW + 26;
  const x = COLUMN * (column + 1) + GAP * column;
  return from.flatMap((item, i) => (joins[item.id] ?? []).map((id) => {
    const a = middle(i), b = middle(to.findIndex((t) => t.id === id));
    return `M${x} ${a}C${x + GAP / 2} ${a} ${x + GAP / 2} ${b} ${x + GAP} ${b}`;
  }));
}
const WIRES = [...wires(SOURCES, AREAS, 0, FEEDS), ...wires(AREAS, AGENTS, 1, READS)].join("");

function Column({ title, items }: { title: string; items: Item[] }) {
  return (
    <div className="flex shrink-0 flex-col gap-2 text-ui" style={{ width: COLUMN }}>
      <span className="flex h-7 items-center px-0.5 text-muted-foreground">{title}</span>
      {items.map((item) => (
        <span key={item.id} className="flex h-13 items-center gap-2.5 rounded-lg bg-card px-3 shadow-[0_0_0_1px_rgb(255_255_255/0.12)]">
          <span className="grid size-5 shrink-0 place-items-center text-muted-foreground">{item.icon}</span>
          <span className="grid min-w-0 flex-1">
            <span className="truncate leading-5 font-medium">{item.title}</span>
            <span className="truncate text-xs text-muted-foreground">{item.detail}</span>
          </span>
          {item.chip && <span className="flex h-5 items-center gap-1.5 rounded-md bg-muted px-1.5 text-xs"><i className="size-1.5 rounded-full bg-[#81a6ff]" />{item.chip}</span>}
        </span>
      ))}
    </div>
  );
}

function Link({ icon, lit, children }: { icon: BrainIcon; lit?: boolean; children: ReactNode }) {
  return <span className={`flex h-7 items-center gap-1.5 rounded-md px-2 ${lit ? "bg-sidebar-accent" : ""}`}><BrainGlyph name={icon} className="size-3.5" />{children}</span>;
}

/// Carbon Brain's overview as designed: what it reads, what it knows and who asks
/// it, copied from the desktop app's prototype in `src/demo/brain`.
export function BrainWindow() {
  return (
    <Frame label={["Carbon Brain, in development: sources on the left feed what it knows, which agents on the right read", "Carbon Brain, en développement : les sources à gauche alimentent ce qu’il sait, que lisent les agents à droite"]} width={1010}>
      <PageWindow
        place="brain"
        sidebar={SIDEBAR}
        tabs={<><ItemTab icon={<BrainGlyph name="overview" className="size-3.5" />} label="Overview" active /><AddTab /></>}
      >
        <div className="flex shrink-0 flex-col gap-px border-r border-hairline bg-surface-frame/50 px-2 py-3 text-ui text-sidebar-foreground/80" style={{ width: SIDEBAR }}>
          <Link icon="search">Search</Link>
          <Link icon="overview" lit>Overview</Link>
          <span className="mt-4 mb-1 px-2 text-xs text-muted-foreground">Areas</span>
          {AREAS.map((area) => <Link key={area.id} icon={area.id}>{area.title}</Link>)}
          <Link icon="org">Org chart</Link>
          <span className="mt-4 mb-1 px-2 text-xs text-muted-foreground">Manage</span>
          <Link icon="review">To review</Link>
          <Link icon="sources">Sources</Link>
          <Link icon="plug">Other AIs</Link>
        </div>
        <div className="min-w-0 flex-1 overflow-hidden px-6 pt-7">
          <p className="flex items-center gap-2.5 text-xl font-semibold tracking-tight"><BrainGlyph name="brain" className="size-5 text-muted-foreground" />Brain</p>
          <p className="mt-1.5 mb-6 text-ui text-muted-foreground">What Carbon knows, where it came from and who reads it.</p>
          <div className="relative flex" style={{ gap: GAP }}>
            <svg aria-hidden className="absolute inset-0 size-full overflow-visible" fill="none"><path d={WIRES} className="stroke-foreground/20" /></svg>
            <Column title="Sources" items={SOURCES} />
            <Column title="What it knows" items={AREAS} />
            <Column title="Agents" items={AGENTS} />
          </div>
        </div>
      </PageWindow>
    </Frame>
  );
}
