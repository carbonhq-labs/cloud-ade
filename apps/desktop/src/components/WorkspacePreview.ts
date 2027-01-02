import type { ComposerAnswer } from "@/hooks/useQuestionComposer";
import { createContext, useContext, useSyncExternalStore, type ComponentProps, type ComponentType, type ReactNode } from "react";
import type { MarkState } from "./Orb";
import type { Atom, AtomPresence } from "./atoms/types";
import type { SubagentRun, Turn, WorkItem } from "@/lib/transcript";
import type { SettingsTab } from "./settings/SettingsNavigation";
import type { SessionIndexItem, ToolResult } from "@/types/events";
import type { BranchMark } from "@/lib/pr";
import type AutomationsPage from "./automations/AutomationsPage";
import type { Notice } from "@/hooks/useNotices";

export type PreviewNotice = {
  notice: Notice;
  done: boolean;
  isNext: boolean;
  onAction: () => void;
  onDismiss: () => void;
};

export type PreviewTurnProps = {
  turn: Turn;
  prompt: ReactNode;
  renderItem: (item: WorkItem) => ReactNode;
  results: Map<string, ToolResult>;
};

export type PreviewThreadActionsProps = {
  turnKey?: string;
  sessionId: string;
  busy: boolean;
  agents: Map<string, SubagentRun>;
  onAgent: (id: string) => void;
  onLatest?: () => void;
};

export type PreviewHeroProps = {
  summary?: (atom: Atom) => { presence: AtomPresence; badge?: ReactNode; detail: string } | undefined;
  atoms: Atom[];
  selected: string | null;
  onSelect: (sessionId: string) => void;
  onManage?: () => void;
  onCreate: () => void;
  onSettings: () => void;
  onSearch: () => void;
  onNew: () => void;
};

export type PreviewSearchProps = {
  initial: "All" | "Threads";
  atoms: Atom[];
  threads: SessionIndexItem[];
  cloud?: {
    threads: { id: string; kind: "task" | "atom"; name: string; projectName: string; keywords: string }[];
    open: (id: string) => void;
  };
  status?: SessionIndexItem["status"];
  selected: string | null;
  onClose: () => void;
  onNew: (prompt: string) => void;
  onOpen: (id: string, target?: "pr" | "tab" | "threads" | "changes" | { file: string } | { pull: number }) => void;
  onFlags: (id: string, flags: { pinned?: boolean; aside?: boolean; archived?: boolean }) => void;
  onUnread: (id: string) => void;
  onAtom: (item: SessionIndexItem | null) => void;
  pages?: { home: () => void; design: () => void; issues: () => void; spaces?: () => void; brain?: () => void };
  /// Absent while Board is off.
  onBoard?: () => void;
  onAutomations: (id?: string) => void;
  onSettings: (tab: SettingsTab) => void;
  onError: (error: string) => void;
};

export type PreviewHomeRowProps = {
  kind: "thread" | "pr";
  session: SessionIndexItem;
  pr?: BranchMark;
  status?: SessionIndexItem["status"];
  asking?: boolean;
  onClick: () => void;
};

export const PreviewNavigation = createContext<PreviewSearchProps["onOpen"]>(() => {});

export type PreviewAutomationsProps = ComponentProps<typeof AutomationsPage>;

export const WorkspacePreview = createContext<{
  demo: boolean;
  CloudRepositories?: ComponentType<{ server: string; branch: string }>;
  Automations?: ComponentType<PreviewAutomationsProps>;
  startOnAutomations?: boolean;
  HomeRow: ComponentType<PreviewHomeRowProps>;
  SessionPreview: ComponentType<{ sessionId: string; jumpSlot?: number }>;
  PullPanel?: ComponentType<{ sessionId: string }>;
  pullTab: (sessionId: string) => { label: string; icon: ReactNode } | undefined;
  ThreadPanel: ComponentType<{
    sessionId: string;
    transcript: (id: string) => ReactNode;
    status?: (item: SessionIndexItem) => ReactNode;
    grouping?: import("./workspace/ThreadList").ThreadGrouping;
    composer: (item: SessionIndexItem, busy: boolean, focus: (element: HTMLElement | null) => void, toolbar?: ReactNode) => ReactNode;
    onStart: () => void;
    onStop: (id: string) => void;
    onDetach: (id: string) => Promise<void>;
    onArchive: (id: string) => Promise<void>;
    onOpen: (id: string) => void;
  }>;
  isAtom: (id: string) => boolean;
  threadDock: {
    subscribe: (fn: () => void) => () => void;
    version: () => unknown;
    list: (id: string) => void;
    inspect: (id: string) => string | undefined;
    active: (id: string) => string | undefined;
    tabs: (id: string) => {
      key: string; icon: ReactNode; label: string; active: boolean; pick: () => void; close: () => void;
    }[];
  };
  ComposerUsage?: ComponentType<{ sessionId: string }>;
  Machine: ComponentType<{ sessionId: string; display?: "icon" | "summary" }>;
  Badge: ComponentType<{ sessionId: string; size?: number }>;
  isManaged: (thread: SessionIndexItem) => boolean;
  Notices: ComponentType<{ cards: PreviewNotice[] }>;
  Hero: ComponentType<PreviewHeroProps>;
  Search: ComponentType<PreviewSearchProps>;
  Turn?: ComponentType<PreviewTurnProps>;
  ThreadActions?: ComponentType<PreviewThreadActionsProps>;
  question?: {
    subscribe: (notify: () => void) => () => void;
    answerFor: (sessionId: string) => ComposerAnswer | ((text: string) => boolean | Promise<boolean>) | undefined;
  };
  AtomMessage?: ComponentType<{ messageId: string; children: ReactNode }>;
  onAssign?: (item: SessionIndexItem) => (() => void) | undefined;
  openSurface?: (target: import("@/lib/surfaceOpen").SurfaceTarget) => boolean;
  AtomStatus?: ComponentType<{ sessionId: string }>;
  Settings: ComponentType;
  Activity: ComponentType<{
    sessionId?: string; state?: MarkState; label?: string; size?: number; speed?: number; paused?: boolean;
  }>;
  atomSession: (id: string) => string | undefined;
} | null>(null);

export const useWorkspacePreview = () => useContext(WorkspacePreview);

const noChanges = () => () => {};
export function usePreviewAnswer(sessionId: string | null | undefined) {
  const question = useWorkspacePreview()?.question;
  return useSyncExternalStore(question?.subscribe ?? noChanges, () => sessionId ? question?.answerFor(sessionId) : undefined);
}

export function useInspectedThread(owner: string | null) {
  const dock = useWorkspacePreview()?.threadDock;
  return useSyncExternalStore(dock?.subscribe ?? noChanges, () => owner ? dock?.active(owner) : undefined);
}
