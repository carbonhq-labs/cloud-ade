import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import NavButtons from "@/components/layout/NavButtons";
import SettingsPage from "@/components/SettingsPage";
import { SidebarToggle } from "@/components/Sidebar";
import { useHotkey } from "@/hooks/useHotkey";
import { useIntegrations } from "@/hooks/useIntegrations";
import type { PanelSide } from "@/components/RightPanel";
import type { UserProfile } from "@/lib/userProfile";
import Access from "./Access";
import BrainRail from "./BrainRail";
import { FOUNDER, PROJECTS } from "./data";
import { BRAIN } from "./settingsTab";
import { useBrain } from "./store";
import { WindowButtons } from "./Titlebar";

/// The app's own Settings. It has no page for the Brain yet, so that one is put into its empty panel.
export default function Settings({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const { settings, set, say } = useBrain();
  const integrations = useIntegrations(true);
  const [profile, setProfile] = useState<UserProfile>({ name: FOUNDER, avatar: null });
  const [autoHide, setAutoHide] = useState(false);
  const [side, setSide] = useState<PanelSide>("right");
  const host = useRef<HTMLDivElement>(null);
  const [slot] = useState(() => Object.assign(document.createElement("div"), { className: "contents" }));
  const mine = settings === BRAIN;
  useLayoutEffect(() => {
    if (mine) host.current!.querySelector("[role=tabpanel]")!.append(slot);
    return () => slot.remove();
  }, [mine, slot]);
  const close = () => set({ settings: null });
  useHotkey("nav.back", close, { page: true });
  const updates = () => say("Updates aren’t part of this demo.");
  return <div ref={host} className="contents">
    <SettingsPage open onClose={close} tab={settings!} onTabChange={tab => set({ settings: tab })} collapsed={collapsed} fullscreen={false} rail={<BrainRail />}
      navigation={<><WindowButtons /><NavButtons canBack canForward={false} onBack={close} onForward={() => {}} /><SidebarToggle onToggle={onToggle} expanded={!collapsed} /></>}
      ownerProfile={profile} saveOwnerProfile={async next => setProfile(next)} projects={PROJECTS} autoHidePanel={autoHide} onAutoHidePanelChange={setAutoHide} panelSide={side} onPanelSideChange={setSide} integrations={integrations}
      updateStatus={null} updateManual="idle" updateBlocked={false} onCheckUpdates={updates} onInstallUpdate={updates} updateChannel="stable" onBetaUpdatesChange={updates} cwd="" />
    {mine && createPortal(<Access />, slot)}
  </div>;
}
