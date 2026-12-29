import { Suspense, useLayoutEffect, useMemo, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";

import { useSidebarResize } from "@/components/ResizeHandle";
import { useHotkey } from "@/hooks/useHotkey";
import { useCloudAccount } from "@/lib/workspaceCloud";
import Access from "./Access";
import Dialogs from "./Dialogs";
import { BrainBody, BrainNav, Toast } from "./Pages";
import { BRAIN } from "./settingsTab";
import { HostedBrain, useBrain, type Host, type Page } from "./store";
import { BrainTabs } from "./Titlebar";

type Props = Omit<Host, "owner" | "join"> & {
  /// The Brain is the page on screen, and Settings is not over it.
  active: boolean;
  collapsed: boolean;
  /// The app's top row, where the tabs go, and where they start in it.
  tabsHost: HTMLElement | null;
  tabsStart: number;
  onWidth: (width: number) => void;
  onNeedsYou: (needs: boolean) => void;
};

/// Settings loads by itself, so its empty panel may arrive after this asks for it.
function useSettingsPanel(open: boolean) {
  const [slot] = useState(() => Object.assign(document.createElement("div"), { className: "contents" }));
  useLayoutEffect(() => {
    if (!open) return;
    const fill = () => {
      const panel = document.querySelector(`.settings-page[data-page="${BRAIN}"] [role=tabpanel]`);
      panel?.append(slot);
      return !!panel;
    };
    const arrival = new MutationObserver(() => { if (fill()) arrival.disconnect(); });
    if (!fill()) arrival.observe(document.body, { subtree: true, childList: true });
    return () => { arrival.disconnect(); slot.remove(); };
  }, [open, slot]);
  return slot;
}

function Frame({ active, collapsed, tabsHost, tabsStart, onWidth, onNeedsYou }: Props) {
  const { page, settings, owner, reviews, open } = useBrain();
  const { style, handle } = useSidebarResize();
  const width = Number(style.width);
  const locked = page.at === "locked";
  const needs = owner && !locked && reviews.length > 0;
  useLayoutEffect(() => onWidth(locked ? 0 : width), [locked, width, onWidth]);
  useLayoutEffect(() => onNeedsYou(needs), [needs, onNeedsYou]);
  useHotkey("search", () => open({ kind: "search" }), { enabled: active && !locked, page: true });
  const panel = useSettingsPanel(settings === BRAIN);
  return <>
    <div className="spaces-workspace" hidden={!active} style={{ "--spaces-sidebar-w": `${width}px`, display: active ? undefined : "none" } as CSSProperties}>
      <div className="spaces-body">
        {!locked && <div className="spaces-sidebar-frame" data-open={!collapsed} inert={collapsed || undefined}>
          <aside aria-label="Brain" className="spaces-sidebar"><BrainNav /></aside>{!collapsed && handle}
        </div>}
        <main className="content-backdrop spaces-main library-pane"><Suspense fallback={null}><BrainBody /></Suspense></main>
      </div>
    </div>
    {active && tabsHost && createPortal(<BrainTabs alignX={tabsStart} enabled />, tabsHost)}
    {settings === BRAIN && createPortal(<Access />, panel)}
    <Suspense fallback={null}><Dialogs /></Suspense>
    {createPortal(<Toast />, document.body)}
  </>;
}

const LOCKED: Page = { at: "locked" };

/// The Brain inside the real app, on sample data (#350). Dev builds alone load it.
export default function AppBrain(props: Props) {
  const { overview, w } = useCloudAccount(true);
  const { openSettings } = props;
  const host = useMemo<Host>(() => ({
    ...props, page: w?.plan ? props.page : LOCKED, owner: !!w?.owner,
    join: () => openSettings(overview ? "workspaceBilling" : "personalProfile"),
  }), [props, w, overview, openSettings]);
  return <HostedBrain host={host}><Frame {...props} /></HostedBrain>;
}
