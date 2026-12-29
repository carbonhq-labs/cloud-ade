import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { SettingsTab } from "@/components/settings/SettingsNavigation";
import type { Project } from "@/types/events";
import type { MachineProject } from "@/lib/projectMachines";
import { writeDraft } from "@/hooks/useDraft";
import { focusComposerEnd, focusComposerOnMount } from "@/lib/composerFocus";
import {
  CONNECTED, FACTS, ITEMS, LOG, ORG_ATOMS, PEOPLE, PLANS, PROJECTS, REVIEWS, SOURCES,
  type AreaId, type Connected, type Fact, type Item, type OrgAtom, type Person, type PlanId, type Review, type Source, type ToolId,
} from "./data";
import * as canvases from "./canvases";
import { filesIn, SPACES, toItem } from "./spaces";

export type Page =
  | { at: "overview" } | { at: "area"; id: AreaId } | { at: "loose" } | { at: "org" }
  | { at: "review" } | { at: "sources" } | { at: "source"; id: string } | { at: "items" }
  | { at: "connect" }
  | { at: "setup" } | { at: "locked" } | { at: "new" } | { at: "thread"; id: string } | { at: "atom"; id: string } | { at: "artifacts" } | { at: "market" };

export type Dialog =
  | { kind: "add"; customers?: boolean } | { kind: "website"; url?: string } | { kind: "knowledge"; tab?: "note" | "document" | "image"; area?: AreaId; section?: string }
  | { kind: "folder" } | { kind: "spaces" } | { kind: "canvases" } | { kind: "import" } | { kind: "app"; service: string; customers?: boolean } | { kind: "scope"; service: string }
  | { kind: "tool"; tool?: ToolId } | { kind: "item"; id: string; quote?: string } | { kind: "writer" } | { kind: "keeper" } | { kind: "search" }
  | { kind: "pages" } | { kind: "person"; id: string };

export type Writer = { agent: "claude_code" | "codex" | null; limit: number; used: number; mac: boolean; busy: boolean };
/// A message sent in a thread or to an Atom, and whether the Brain could be read then.
export type Sent = { id: string; text: string; brain: boolean };
export type ThreadRow = { id: string; title: string; project: string; at: string; archived?: boolean; pinned?: boolean; aside?: boolean; unread?: boolean };

type State = {
  page: Page; /** The Settings page open over it. */ settings: SettingsTab | null; dialog: Dialog | null; owner: boolean;
  sources: Source[]; items: Item[]; facts: Fact[]; reviews: Review[]; people: Person[]; atoms: OrgAtom[];
  connected: Connected[]; log: typeof LOG; plan: PlanId; extra: number; writer: Writer; /** The Atom that looks after the Brain, if any. */ keeper: string | null;
  threads: ThreadRow[]; /** By thread or Atom id. */ sent: Record<string, Sent[]>; toast: { id: number; text: string; undo?: () => void } | null; /** Where a new thread runs. */ project: string; /** Projects whose agents may not read the Brain. */ brainOff: string[]; /** Started in setup, so nothing has read it yet. */ fresh: boolean;
};

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const THREADS: ThreadRow[] = [
  { id: "renewal", title: "Renewal emails", project: PROJECTS[0].path, at: hoursAgo(2) },
  { id: "t-price", title: "Check the Pro price on the site", project: PROJECTS[1].path, at: hoursAgo(5), unread: true },
  { id: "t-deals", title: "Compare us with T3 Code", project: PROJECTS[1].path, at: hoursAgo(27) },
];
const SENT: Record<string, Sent[]> = {
  "t-price": [{ id: "seed-price", text: "What does Pro cost?", brain: true }],
  "t-deals": [{ id: "seed-deals", text: "Who do we compete with?", brain: true }],
};

const initial = (page: Page, settings: SettingsTab | null): State => ({
  page, settings, dialog: null, owner: true, sources: SOURCES, items: [...ITEMS, ...SOURCES.filter(s => s.id === SPACES).flatMap(s => filesIn(s).map(f => toItem(f, s.visibility))), ...SOURCES.filter(s => s.id === canvases.CANVASES).flatMap(s => canvases.boardsIn(s).map(b => canvases.toItem(b, s.visibility)))], facts: FACTS, reviews: REVIEWS, people: PEOPLE, atoms: ORG_ATOMS,
  connected: CONNECTED, log: LOG, plan: "Pro", extra: 0, writer: { agent: "claude_code", limit: 40, used: 14, mac: true, busy: false },
  keeper: "a-sage", threads: THREADS, sent: SENT, toast: null, project: PROJECTS[0].path, brainOff: [], fresh: false,
});

/// What the app does for the Brain when it is shown there: it owns the page, for Back and Forward, and everything outside it.
export type Host = {
  page: Page; go: (page: Page) => void; owner: boolean; projects: MachineProject[]; settings: SettingsTab | null;
  openSettings: (tab?: SettingsTab) => void; compose: (words: string) => void; newAtom: () => void; openSpaces: () => void; join: () => void;
};

type Patch = Partial<State> | ((state: State) => Partial<State>);

function useStore(start: Page, settings: SettingsTab | null) {
  const [state, setState] = useState(() => initial(start, settings));
  const set = useCallback((patch: Patch) => setState(prev => ({ ...prev, ...(typeof patch === "function" ? patch(prev) : patch) })), []);
  const serial = useRef(0);
  const say = useCallback((text: string, undo?: () => void) => set({ toast: { id: ++serial.current, text, undo } }), [set]);
  const go = useCallback((page: Page) => set({ page, settings: null, dialog: null }), [set]);
  /// Opens Settings over the page, where it was left unless a page is named.
  const lastSettings = useRef<SettingsTab>("general");
  if (state.settings) lastSettings.current = state.settings;
  const openSettings = useCallback((tab?: SettingsTab) => set({ settings: tab ?? lastSettings.current, dialog: null }), [set]);
  const open = useCallback((dialog: Dialog | null) => set({ dialog }), [set]);
  const record = useCallback((what: string) => set(s => ({ log: [{ who: "You", what, when: "Just now" }, ...s.log] })), [set]);
  const tell = useCallback((id: string, text: string, brain: boolean) => set(s => ({ sent: { ...s.sent, [id]: [...s.sent[id] ?? [], { id: crypto.randomUUID(), text, brain }] } })), [set]);
  /// Opens a new thread, with words ready to send.
  const compose = useCallback((words = "") => {
    if (words) writeDraft(null, words);
    set({ page: { at: "new" }, settings: null, dialog: null });
    focusComposerOnMount();
    if (words) focusComposerEnd();
  }, [set]);
  /// Starts a thread on its first message.
  const ask = useCallback((text: string) => {
    const id = crypto.randomUUID();
    set(s => ({ threads: [{ id, title: text, project: s.project, at: new Date().toISOString() }, ...s.threads], sent: { ...s.sent, [id]: [{ id: crypto.randomUUID(), text, brain: !s.brainOff.includes(s.project) }] }, page: { at: "thread", id }, settings: null, dialog: null }));
  }, [set]);
  const reset = useCallback((page: Page, settings: SettingsTab | null = null) => { writeDraft(null, ""); setState(initial(page, settings)); }, []);

  const total = PLANS[state.plan].pages + state.extra;
  const used = state.sources.reduce((sum, source) => sum + source.pages, 0);
  const left = Math.max(0, total - used);

  // An import moves a little on every tick, stops where the plan does and goes on once there is room.
  const moving = state.sources.some(s => s.status === "syncing" || (s.status === "waiting" && left > 0));
  useEffect(() => {
    if (!moving) return;
    const timer = window.setInterval(() => setState(prev => {
      let room = PLANS[prev.plan].pages + prev.extra - prev.sources.reduce((sum, s) => sum + s.pages, 0);
      return { ...prev, sources: prev.sources.map(s => {
        if (!s.target || (s.status !== "syncing" && s.status !== "waiting")) return s;
        const step = Math.min(Math.max(1, Math.ceil(s.target / 90)), s.target - s.pages, room);
        if (step <= 0) return room <= 0 ? { ...s, status: "waiting" as const } : s;
        room -= step;
        const pages = s.pages + step;
        return pages >= s.target ? { ...s, pages, target: undefined, status: "current" as const, updated: "Just now" }
          : { ...s, pages, status: "syncing" as const, updated: "Now" };
      }) };
    }), 700);
    return () => window.clearInterval(timer);
  }, [moving]);

  return useMemo(() => ({ ...state, projects: PROJECTS as Project[], set, say, go, openSettings, open, record, tell, compose, ask, reset, total, used, left, full: left === 0 }),
    [state, set, say, go, openSettings, open, record, tell, compose, ask, reset, total, used, left]);
}

const UNREAD = "Agents can’t read this sample Brain yet.";
/// The same store with the app around it. Threads, Atoms and Settings are the app's, never the sample's.
function hosted(store: ReturnType<typeof useStore>, host: Host): ReturnType<typeof useStore> {
  const { open, say } = store;
  const compose = (words = "") => { open(null); host.compose(words); if (words) say(UNREAD); };
  return {
    ...store, ...host, threads: [], compose, ask: compose, openSettings: tab => { open(null); host.openSettings(tab); },
    go: page => {
      open(null);
      if (page.at === "new" || page.at === "thread") return host.compose("");
      if (page.at === "atom") return say("This Atom is part of the sample, so it has no chat.");
      if (page.at === "market") return host.newAtom();
      if (page.at === "artifacts") return host.openSpaces();
      if (page.at === "setup") return host.join();
      host.go(page);
    },
  };
}

const Context = createContext<ReturnType<typeof useStore> | null>(null);

export function BrainProvider({ start, settings = null, children }: { start: Page; settings?: SettingsTab | null; children: ReactNode }) {
  return <Context.Provider value={useStore(start, settings)}>{children}</Context.Provider>;
}

export function useBrain() {
  const value = useContext(Context);
  if (!value) throw new Error("useBrain outside BrainProvider");
  return value;
}

export function HostedBrain({ host, children }: { host: Host; children: ReactNode }) {
  const store = useStore(host.page, null);
  return <Context.Provider value={hosted(store, host)}>{children}</Context.Provider>;
}

/// Runs once after a pause, and never on something already closed.
export function useLater() {
  const timers = useRef(new Set<number>());
  useEffect(() => {
    const live = timers.current;
    return () => live.forEach(window.clearTimeout);
  }, []);
  return useCallback((run: () => void, ms: number) => { timers.current.add(window.setTimeout(run, ms)); }, []);
}
