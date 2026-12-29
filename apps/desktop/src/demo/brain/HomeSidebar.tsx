import { useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import Sidebar from "@/components/Sidebar";
import { WorkspacePreview } from "@/components/WorkspacePreview";
import { useDesktopWorkspace, WorkspaceData } from "@/components/workspace/DesktopWorkspace";
import { useHotkey } from "@/hooks/useHotkey";
import { matchesThread, useThreadView } from "@/hooks/useThreadView";
import { filterSessions } from "@/lib/sessionGroups";
import { RENAMED } from "./bridge";
import { PROJECTS } from "./data";
import { asAtom, asSession } from "./sessions";
import { useBrain, type ThreadRow } from "./store";

const NONE = new Set<string>();

function useHome() {
  const { page, threads, atoms } = useBrain();
  return {
    items: useMemo(() => threads.map(asSession), [threads]), roster: useMemo(() => atoms.map(asAtom), [atoms]),
    selected: page.at === "thread" || page.at === "atom" ? page.id : null,
  };
}

/// Gives the app's own rail, sidebar and composer the workspace they read from.
export function HomeWorkspace({ children }: { children: ReactNode }) {
  const { project, say } = useBrain();
  const { items, roster, selected } = useHome();
  const all = useMemo(() => [...items, ...roster.map(a => asSession({ id: a.sessionId, title: a.name, project: a.folder, at: a.created }))], [items, roster]);
  return <WorkspacePreview.Provider value={useDesktopWorkspace(roster, all)}>
    <WorkspaceData.Provider value={{ items: all, atoms: roster, projects: PROJECTS, machineProjects: PROJECTS, projectPath: project, selected, drafts: [], status: {}, pulls: [], pullOwner: null, files: [],
      modelLabel: () => "Opus 5.5", prefetch: () => {}, prFor: () => undefined, error: say }}>{children}</WorkspaceData.Provider>
  </WorkspacePreview.Provider>;
}

/// Home's sidebar as the app draws it: Atoms, then threads. The marketplace is where New Atom leads.
export default function HomeSidebar() {
  const { page, set, go, openSettings, compose, say } = useBrain();
  const { items, roster, selected } = useHome();
  const ui = useContext(WorkspacePreview)!;
  const threads = useThreadView("None", "demo.brain");
  const [menu, setMenu] = useState<"All" | "Threads" | null>(null);
  const [settled, setSettled] = useState(false);
  const [drafts, setDrafts] = useState(false);
  const [search, setSearch] = useState("");
  const elsewhere = (what: string) => () => say(`${what} isn’t part of this demo.`);
  const change = (id: string, next: Partial<ThreadRow>) => set(s => ({ threads: s.threads.map(t => t.id === id ? { ...t, ...next } : t) }));
  const pick = (id: string) => {
    if (roster.some(a => a.id === id)) return go({ at: "atom", id });
    change(id, { unread: false });
    go({ at: "thread", id });
  };
  const newIn = (path: string) => { set({ project: path }); compose(); };
  const settle = async (id: string, flags: Partial<ThreadRow>) => change(id, flags);
  useHotkey("search", () => setMenu("All"), { page: true });
  useEffect(() => {
    const renamed = (event: Event) => {
      const { sessionId, title } = (event as CustomEvent<{ sessionId: string; title: string }>).detail;
      set(s => ({ threads: s.threads.map(t => t.id === sessionId ? { ...t, title } : t) }));
    };
    window.addEventListener(RENAMED, renamed);
    return () => window.removeEventListener(RENAMED, renamed);
  }, [set]);
  const unread = items.filter(i => i.status === "completed");
  const shown = filterSessions(items.filter(i => i.archived === settled && (settled || matchesThread(threads.filter, i, i.status, false))), search);
  return <>
    <Sidebar threads={threads} items={shown} projects={PROJECTS} groups={[]} statusBySession={{}} askingSessions={NONE} prFor={() => undefined} selectedSessionId={page.at === "thread" ? page.id : null} collapsed={false}
      hero={<ui.Hero atoms={roster} selected={selected} onSelect={pick} onManage={() => go({ at: "org" })} onCreate={() => go({ at: "market" })} onSettings={() => openSettings("general")} onSearch={() => setMenu("All")} onNew={() => compose()} />}
      search={search} onSearchChange={setSearch} searchOpen={false} onSearchOpenChange={open => setMenu(open ? "Threads" : null)}
      onSelect={pick} onNewSession={() => compose()} onNewSessionInProject={newIn} onDropSession={() => {}} onError={say}
      onMarkAllRead={unread.length ? () => unread.forEach(i => change(i.sessionId, { unread: false })) : undefined} onMarkUnread={id => change(id, { unread: true })}
      onSetFlags={settle} onArchiveChats={ids => ids.forEach(id => change(id, { archived: true }))} onFork={async () => say("Forking isn’t part of this demo.")} onDetach={async () => {}}
      onDelete={async id => { set(s => ({ threads: s.threads.filter(t => t.id !== id) })); if (selected === id) go({ at: "new" }); }}
      archivedShown={settled} archivedRequested={settled} onToggleArchived={() => { setDrafts(false); setSettled(drafts || !settled); }}
      drafts={[]} draftsShown={drafts} onToggleDrafts={() => { setSettled(false); setDrafts(!drafts); }} openDraftId={null} onOpenDraft={() => {}} onDeleteDraft={() => {}}
      onUpdateProject={async () => say("Editing a project isn’t part of this demo.")} onMoveProject={() => {}} onSetProjectPinned={elsewhere("Pinning a project")} onRemoveProject={elsewhere("Removing a project")}
      updateStatus={null} updateManual="idle" />
    {menu && <ui.Search initial={menu} atoms={roster} threads={items} selected={selected} onClose={() => setMenu(null)} onNew={compose} onOpen={pick} onFlags={(id, flags) => change(id, flags)} onUnread={id => change(id, { unread: true })}
      onAtom={elsewhere("Turning a thread into an Atom")} onAutomations={elsewhere("Automations")} onSettings={tab => { setMenu(null); openSettings(tab); }} onError={say} />}
  </>;
}
