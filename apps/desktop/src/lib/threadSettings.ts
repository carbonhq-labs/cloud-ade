import { useEffect, useMemo, useSyncExternalStore } from "react";

import { useServers } from "@/lib/servers";
import { invoke, LOCAL, type ServerId } from "@/lib/transport";
import type { ThreadSettings } from "@/types/events";

/// Settings → Threads' server half: titles, archiving and crew limits. The local
/// server holds the reader's choice, and the app copies it to every other server
/// it reaches, since each one titles, archives and starts crew on its own. A
/// server keeps the newest pick of each field, so two Macs sharing one never
/// erase each other's.

export const THREAD_DEFAULTS: ThreadSettings = {
  titleInstructions: "", retitle: "never", archiveDays: 0, crewLimit: 0, crewDepth: 2, chosen: {},
};
/// The fields a reader sets; `chosen` holds when each was.
type Picks = Partial<Omit<ThreadSettings, "chosen">>;
export const TITLE_INSTRUCTIONS_LIMIT = 1000;

export type ThreadSettingsState = {
  /// `null` until the local server has answered.
  settings: ThreadSettings | null;
  error: string | null;
  /// The setting whose save was refused, or `null` where the read was.
  failed: keyof ThreadSettings | null;
};

let state: ThreadSettingsState = { settings: null, error: null, failed: null };
/// What the local server last said it holds, which a refused save goes back to.
let confirmed: ThreadSettings | null = null;
const listeners = new Set<() => void>();
/// What each server was last sent, so a re-render writes nothing.
const sent = new Map<ServerId, string>();

function set(next: Partial<ThreadSettingsState>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

const reason = (error: unknown) =>
  String(error).includes("unknown command")
    ? "Carbon’s server needs a restart to use these. It restarts once no agent is running."
    : `Something went wrong on Carbon’s server: ${error instanceof Error ? error.message : String(error)}`;

export function useThreadSettings(): ThreadSettingsState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
  );
}

/// Reads what the local server holds. A save made meanwhile is newer and stands.
export async function loadThreadSettings(): Promise<void> {
  const before = saves;
  try {
    const held = await invoke<ThreadSettings>("thread_settings", {}, LOCAL);
    if (before !== saves) return;
    confirmed = { ...THREAD_DEFAULTS, ...held };
    set({ settings: confirmed, error: null, failed: null });
  } catch (error) {
    if (before === saves) set({ error: reason(error), failed: null });
  }
}

let saves = 0;
let queue: Promise<void> = Promise.resolve();

/// Changes some of the settings. Writes go out one at a time, each whole, so two
/// quick changes cannot land in the wrong order. A refused one is taken back.
export function saveThreadSettings(patch: Picks): Promise<void> {
  const now = state.settings ?? THREAD_DEFAULTS;
  const chosen = { ...now.chosen };
  for (const field of Object.keys(patch)) {
    // Past the last pick even on a clock set back, or the server would keep that one.
    chosen[field] = new Date(Math.max(Date.now(), Date.parse(chosen[field] ?? "") + 1 || 0)).toISOString();
  }
  const settings = { ...now, ...patch, chosen };
  const mine = ++saves;
  set({ settings, error: null, failed: null });
  queue = queue.then(async () => {
    try {
      const written = await invoke<ThreadSettings>("set_thread_settings", { settings }, LOCAL);
      confirmed = written;
      if (mine === saves) set({ settings: written });
    } catch (error) {
      const failed = Object.keys(patch)[0] as keyof ThreadSettings;
      if (mine === saves) set({ settings: confirmed, error: reason(error), failed });
      throw error;
    }
  });
  const result = queue;
  queue = queue.catch(() => {});
  return result;
}

/// Copies the reader's settings to one server, unless it already has them.
function copyTo(id: ServerId, settings: ThreadSettings) {
  const body = JSON.stringify(settings);
  if (sent.get(id) === body) return;
  sent.set(id, body);
  invoke("set_thread_settings", { settings }, id).catch((error) => {
    if (sent.get(id) === body) sent.delete(id);
    // A server too old for this keeps its old behaviour until it updates.
    if (!String(error).includes("unknown command")) setTimeout(() => set({}), 30_000);
  });
}

/// Keeps every connected server on the reader's settings. Mounted once, in `App`.
export function useThreadSettingsSync() {
  const current = useThreadSettings();
  const servers = useServers();
  const ids = useMemo(() => servers.filter((s) => s.status === "connected").map((s) => s.id), [servers]);

  useEffect(() => void loadThreadSettings(), []);
  useEffect(() => {
    // One that dropped may have been updated or reset since, so it is written again.
    for (const id of sent.keys()) if (!ids.includes(id)) sent.delete(id);
    // Defaults nobody chose have nothing to say to another server.
    if (!current.settings || !Object.keys(current.settings.chosen).length) return;
    for (const id of ids) copyTo(id, current.settings);
  }, [ids, current]);
}
