import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { CornerDownLeft } from "lucide-react";
import { Bot, Gear, Inbox, MessageSquare, Network, Plug, Plus, UserRound } from "./icons";

import AtomAvatar from "@/components/atoms/AtomAvatar";
import { DialogContent, DialogTitle } from "@/components/ui/dialog";
import { filterCommands } from "@/components/workspace/threadCommands";
import { WorkspaceLogo } from "@/components/workspace/ThreadHero";
import "@/components/workspace/thread-search.css";
import { AREAS } from "./data";
import { AREA_ICONS, ItemIcon, PrivateMark, SourceIcon } from "./parts";
import { asAtom } from "./sessions";
import { BRAIN } from "./settingsTab";
import { useBrain } from "./store";

const TABS = ["All", "Facts", "Documents", "People", "Sources", "Atoms", "Threads", "Actions"] as const;
type Tab = typeof TABS[number];
type Row = { group: Exclude<Tab, "All">; label: string; icon: ReactNode; run: () => void; detail?: string; keywords?: string; mine?: boolean };
/// Rows a group shows under All before anything is typed, so every group is in reach.
const GLANCE = 4;

// The app types its matching to its own groups. It reads any group's name the same way.
const matching = filterCommands as unknown as (rows: Row[], tab: Tab, query: string) => Row[];

/// The app's main search over what the Brain holds: its look, tabs, matching and keys, with groups it doesn't have.
export default function SearchPalette() {
  const { items, facts, people, sources, atoms, threads, open, openSettings, go, compose, ask } = useBrain();
  const [tab, setTab] = useState<Tab>("All");
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const words = query.trim();
  const rows: Row[] = [
    ...facts.map((f): Row => { const Icon = AREA_ICONS[f.area]; const area = AREAS.find(a => a.id === f.area)!.label; return { group: "Facts", label: f.text, detail: area, keywords: `${area} ${f.section}`, icon: <Icon />, run: () => go({ at: "area", id: f.area }) }; }),
    ...items.map((i): Row => ({ group: "Documents", label: i.title, detail: i.by, keywords: `${i.passage} ${i.by}`, mine: i.visibility === "me", icon: <ItemIcon kind={i.kind} />, run: () => open({ kind: "item", id: i.id }) })),
    ...people.map((p): Row => ({ group: "People", label: p.name, detail: p.company, keywords: `${p.role} ${p.company}`, icon: <UserRound />, run: () => open({ kind: "person", id: p.id }) })),
    ...sources.map((s): Row => ({ group: "Sources", label: s.name, detail: s.updated, keywords: s.detail, icon: <SourceIcon source={s} />, run: () => go({ at: "source", id: s.id }) })),
    ...atoms.map((a): Row => ({ group: "Atoms", label: a.name, detail: a.role, keywords: a.role, icon: <AtomAvatar look={asAtom(a).look} presence="idle" size={16} />, run: () => go({ at: "atom", id: a.id }) })),
    ...threads.map((t): Row => ({ group: "Threads", label: t.title, icon: <MessageSquare />, run: () => go({ at: "thread", id: t.id }) })),
    ...words ? [{ group: "Actions", label: `Ask “${words}” in a new thread`, icon: <MessageSquare />, run: () => ask(words) } satisfies Row] : [],
    { group: "Actions", label: "New Thread", icon: <MessageSquare />, run: () => compose() },
    { group: "Actions", label: "New Atom", icon: <Bot />, keywords: "marketplace", run: () => go({ at: "market" }) },
    { group: "Actions", label: "Add a source", icon: <Plus />, keywords: "connect integrations upload", run: () => open({ kind: "add" }) },
    { group: "Actions", label: "Open To review", icon: <Inbox />, run: () => go({ at: "review" }) },
    { group: "Actions", label: "Open Org chart", icon: <Network />, run: () => go({ at: "org" }) },
    { group: "Actions", label: "Open Other AIs", icon: <Plug />, keywords: "chatgpt claude cursor", run: () => go({ at: "connect" }) },
    { group: "Actions", label: "Open Brain settings", icon: <Gear />, keywords: "plan access projects", run: () => openSettings(BRAIN) },
  ];
  const found = matching(rows, tab, query);
  const results = tab === "All" && !words ? found.filter((row, i) => row.group === "Actions" || found[i - GLANCE]?.group !== row.group) : found;
  const index = Math.min(active, results.length - 1);
  useLayoutEffect(() => { if (list.current) list.current.scrollTop = 0; }, [tab, query]);
  useLayoutEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }, [index]);
  const pick = (next: Tab) => { setTab(next); setActive(0); input.current?.focus(); };
  const keyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    const { selectionStart, selectionEnd } = e.currentTarget;
    const plain = !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;
    const atEdge = selectionStart === selectionEnd && selectionStart === (e.key === "ArrowLeft" ? 0 : query.length);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { if (results.length) setActive((index + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length); }
    else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && atEdge && plain) pick(TABS[(TABS.indexOf(tab) + (e.key === "ArrowLeft" ? -1 : 1) + TABS.length) % TABS.length]);
    else if (e.key === "Enter") results[index]?.run();
    else if (e.key === "Tab" && plain) compose(words);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return <DialogContent showClose={false} className="thread-search" aria-describedby={undefined} onOpenAutoFocus={e => { e.preventDefault(); input.current?.focus(); }}>
    <DialogTitle className="sr-only">Search the Brain</DialogTitle>
    <div className="search-field">
      <input ref={input} placeholder="Search facts, documents, people..." aria-label="Search the Brain" role="combobox" aria-controls="brain-results" aria-expanded="true" aria-autocomplete="list" aria-activedescendant={results.length ? `brain-result-${index}` : undefined}
        value={query} onChange={e => { setQuery(e.target.value); setActive(0); }} onKeyDown={keyDown} />
      <button type="button" onClick={() => compose(words)}>New Thread <kbd>⇥</kbd></button>
    </div>
    <div className="search-tabs" role="group" aria-label="Search categories">{TABS.map(t => <button key={t} type="button" aria-pressed={t === tab} onClick={() => pick(t)}>{t}</button>)}</div>
    <div id="brain-results" ref={list} className="search-results scrollbar-overlay" role="listbox" aria-label="Results">
      {results.map((row, i) => <div key={row.group + i} role="presentation">
        {row.group !== results[i - 1]?.group && <div className="search-heading">{row.group}</div>}
        <div role="option" id={`brain-result-${i}`} aria-selected={i === index} onPointerMove={e => { if (e.pointerType === "mouse" && (e.movementX || e.movementY)) setActive(i); }} onMouseDown={e => e.preventDefault()} onClick={row.run}>
          {row.icon}<span>{row.label}</span>{row.mine && <PrivateMark />}{row.detail && <small>{row.detail}</small>}</div>
      </div>)}
      {!results.length && <p role="status">No results found</p>}
    </div>
    <footer><WorkspaceLogo size={16} /><span><kbd><CornerDownLeft size={12} /></kbd> Open</span><span><kbd>←</kbd><kbd>→</kbd> Category</span><span><kbd>Esc</kbd> Close</span></footer>
  </DialogContent>;
}
