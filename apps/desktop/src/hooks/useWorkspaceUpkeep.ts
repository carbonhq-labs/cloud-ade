import { useEffect, useRef } from "react";
import { closeWorkspaceDocuments, sendKeptDrafts } from "@/hooks/usePageDocument";
import { useWorkspaceState } from "@/hooks/useWorkspaceItems";
import { sendKeptCanvases } from "@/lib/sharedCanvas";
import { closeServerTabs, editSpaceTabs } from "@/lib/spaceTabs";
import type { ServerId } from "@/lib/transport";
import { useSpacesWorkspace } from "@/lib/workspaceCloud";

/// Sends what was written while the workspace was out of reach, and takes its documents off screen
/// once this person is signed out, in another workspace, or no longer let in.
export function useWorkspaceUpkeep() {
  const server = useSpacesWorkspace()?.server;
  const state = useWorkspaceState(server, true);
  const reachable = state?.online && !state.error ? server : undefined;
  useEffect(() => {
    if (!reachable) return;
    void sendKeptDrafts(reachable);
    void sendKeptCanvases(reachable);
  }, [reachable]);
  const open = state?.refused ? undefined : server;
  const before = useRef<ServerId | undefined>(undefined);
  useEffect(() => {
    const left = before.current;
    before.current = open;
    if (!left || left === open) return;
    editSpaceTabs((tabs) => closeServerTabs(tabs, left));
    // Editors hand over their last words as they close, which has to find the document still here.
    setTimeout(() => { if (before.current !== left) closeWorkspaceDocuments(left); }, 500);
  }, [open]);
}
