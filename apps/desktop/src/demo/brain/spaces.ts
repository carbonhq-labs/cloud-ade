import { AudioLines, BookOpen, Clapperboard, CodeXml, FileText, Image, Presentation, type Icon as IconType } from "./icons";

import type { AreaId, Fact, Item, ItemKind, Source, SpaceKind, Visibility } from "./data";

/// What Spaces holds, and how the Brain reads each kind.
export const KINDS: { id: SpaceKind; label: string; Icon: IconType; item: ItemKind; read: string }[] = [
  { id: "pages", label: "Pages", Icon: FileText, item: "page", read: "Their text" },
  { id: "slides", label: "Slides", Icon: Presentation, item: "slides", read: "Text and speaker notes, slide by slide" },
  { id: "images", label: "Images", Icon: Image, item: "image", read: "A written description you can edit" },
  { id: "videos", label: "Videos", Icon: Clapperboard, item: "video", read: "What people say, written down on this Mac" },
  { id: "audio", label: "Audio", Icon: AudioLines, item: "audio", read: "What people say, written down on this Mac" },
  { id: "documents", label: "Documents", Icon: BookOpen, item: "document", read: "Their text" },
  { id: "code", label: "Text and code", Icon: CodeXml, item: "code", read: "Their text" },
];
export const kindOf = (id: SpaceKind) => KINDS.find(k => k.id === id)!;

export type SpaceFile = { id: string; name: string; kind: SpaceKind; by: string; look?: string; chat: string; date: string; text: string; area: AreaId; pages: number };
export const FILES: SpaceFile[] = [
  { id: "w1", name: "Renewal email", kind: "pages", by: "Claude Code", chat: "Renewal emails", date: "Today", area: "playbooks", pages: 1, text: "Your Carbon Pro plan renews in thirty days. Nothing changes." },
  { id: "w2", name: "December newsletter", kind: "documents", by: "Wren", look: "halo-pink", chat: "Newsletter", date: "Today", area: "voice", pages: 3, text: "Three teams told us how they review what their agents write." },
  { id: "w3", name: "Investor update, Q4", kind: "slides", by: "Codex", chat: "Quarterly update", date: "Yesterday", area: "business", pages: 14, text: "Slide 1. What shipped, what we learned and what comes next.\nSlide 4. The redesigned app launched on Product Hunt on 18 December.\nSlide 9. Next: cloud plans, and Windows and Linux out of beta." },
  { id: "w4", name: "How a session runs", kind: "images", by: "Claude Code", chat: "Docs diagrams", date: "18 Dec", area: "playbooks", pages: 1, text: "A diagram in four steps: prompt, worktree, changes, pull request." },
  { id: "w5", name: "Three agents in one minute", kind: "videos", by: "You", chat: "Product tour", date: "17 Dec", area: "business", pages: 2, text: "0:04 You pick a project and write three prompts.\n0:12 Each session gets a worktree of its own.\n0:31 You read what changed and open the pull request." },
  { id: "w6", name: "Launch film, voice-over", kind: "audio", by: "Dana", look: "tripod-teal", chat: "Launch film", date: "16 Dec", area: "voice", pages: 1, text: "Code, design and every agent, in one workspace." },
  { id: "w7", name: "churn-by-week.sql", kind: "code", by: "Codex", chat: "Churn by first week", date: "15 Dec", area: "learnings", pages: 1, text: "select week, count(*) from teams\nwhere cancelled_at is not null\ngroup by week order by week;" },
  { id: "w8", name: "Price test results.csv", kind: "code", by: "Claude Code", chat: "Pricing test", date: "12 Dec", area: "learnings", pages: 1, text: "plan,visits,signups\nplus,1204,88\npro,611,31" },
];

export const SPACES = "s-spaces";
export const itemId = (file: SpaceFile) => `space-${file.id}`;
export const toItem = (file: SpaceFile, visibility: Visibility, over: Partial<Item> = {}): Item => ({
  id: itemId(file), title: file.name, kind: kindOf(file.kind).item, sourceId: SPACES, area: file.area, date: file.date, visibility, by: file.by, passage: file.text, pages: file.pages, ...over,
});
const reads = (source: Source, file: SpaceFile) => !!source.kinds?.includes(file.kind) && !source.except?.includes(file.id);
export const filesIn = (source: Source) => FILES.filter(file => reads(source, file));

/// What the Brain holds from one source. For Spaces that includes files saved by hand.
export function held(items: Item[], source = SPACES) {
  const inside = items.filter(i => i.sourceId === source);
  return { files: inside.length, pages: inside.reduce((sum, i) => sum + (i.pages ?? 1), 0) };
}

/// Items and facts once `next` reads `chosen` and no longer reads `dropped`. An item already here keeps its edits.
export function reread(state: { items: Item[]; facts: Fact[] }, chosen: Item[], dropped: Set<string>, next: Source, before?: Source) {
  const ids = new Set(chosen.map(i => i.id));
  const shared = !!before && before.visibility !== next.visibility;
  const items = state.items.filter(i => !dropped.has(i.id)).map(i => {
    const item = ids.has(i.id) ? { ...i, sourceId: next.id } : i;
    return shared && item.sourceId === next.id ? { ...item, visibility: next.visibility } : item;
  });
  const added = chosen.filter(c => !items.some(i => i.id === c.id));
  return { items: [...added, ...items], facts: state.facts.filter(f => !dropped.has(f.itemId)) };
}

/// A file saved by hand stays until its kind is turned off or it is left out.
export function follow(state: { items: Item[]; facts: Fact[] }, next: Source, before?: Source) {
  const dropped = new Set(FILES.filter(f => !reads(next, f) && (before?.kinds?.includes(f.kind) || next.except?.includes(f.id))).map(itemId));
  return reread(state, filesIn(next).map(f => toItem(f, next.visibility)), dropped, next, before);
}
