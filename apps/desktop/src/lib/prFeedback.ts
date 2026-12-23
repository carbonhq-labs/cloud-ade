import { useEffect, useMemo, useSyncExternalStore } from "react";

import { effectivePr, orgKey, readAgentPreferences, readOrgDefaults, readPrRows, PR_DEFAULTS, type PrDefaults } from "@/lib/agentPreferences";
import { useServers } from "@/lib/servers";
import { invoke, LOCAL, type ServerId } from "@/lib/transport";
import { accountId, useCloudAccount, type Workspace } from "@/lib/workspaceCloud";
import type { PrFeedback } from "@/types/events";

/// What each server's pull request watches react to (#4). Watches run in the
/// server, a headless one included, so the app writes the reader's choice
/// merged with their workspace's defaults to every server it reaches.

let version = 0;
const listeners = new Set<() => void>();
/// What each server was last sent, so a re-render writes nothing.
const sent = new Map<ServerId, string>();

/// Says the reader's Git settings changed, so every server is written again.
export function prFeedbackChanged() {
  version++;
  for (const listener of listeners) listener();
}

function useVersion() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version,
  );
}

/// A workspace's pull request defaults, or `null` until an admin has saved some.
export function orgDefaults(w?: Workspace | null): PrDefaults | null {
  return w?.git?.saved === true ? { ...PR_DEFAULTS, ...readPrRows(w.git) } : null;
}

export function feedbackOf(pr: PrDefaults): PrFeedback {
  return {
    human: pr.human, ci: pr.ci, conflict: pr.conflict, conflictMaxDays: pr.conflictMaxDays,
    bots: pr.bots, botList: pr.botList,
  };
}

/// When each bot was last seen on a pull request this server watched.
export function botsSeen(server: ServerId = LOCAL): Promise<Record<string, string>> {
  return invoke<Record<string, string>>("pr_bots_seen", {}, server);
}

/// Keeps the selected workspace's defaults cached for prompts, and every
/// connected server's watch policy current. Mounted once, in `App`.
export function usePrFeedbackSync() {
  const { w, overview, hasSession } = useCloudAccount(true);
  const user = accountId({ overview, hasSession });
  const servers = useServers();
  const changes = useVersion();
  const ids = useMemo<ServerId[]>(
    () => [LOCAL, ...servers.filter((s) => s.status === "connected").map((s) => s.id)],
    [servers],
  );
  const org = JSON.stringify(orgDefaults(w));

  useEffect(() => {
    // Signed in but not yet read: the signed-out preferences would overwrite the reader's own on every server.
    if (hasSession && !user) return;
    // Offline, the workspace's defaults stay as last read.
    if (overview) try {
      if (org === "null") localStorage.removeItem(orgKey(user));
      else localStorage.setItem(orgKey(user), org);
    } catch { /* A prompt then follows the built-in defaults. */ }
    const feedback = feedbackOf(effectivePr(readAgentPreferences(user), readOrgDefaults(user)));
    const body = JSON.stringify(feedback);
    for (const id of ids) {
      if (sent.get(id) === body) continue;
      sent.set(id, body);
      // A server too old to know the command keeps reacting to everything, as it did.
      invoke("set_pr_feedback", { feedback }, id).catch((error) => {
        sent.delete(id);
        // A local server restarting comes back on its own address, so nothing else would write it again.
        if (!String(error).includes("unknown command")) setTimeout(prFeedbackChanged, 30_000);
      });
    }
  }, [org, user, ids, changes, hasSession, overview]);
}
