import { useSyncExternalStore } from "react";
import { channel } from "./channel";
import { reserveCloudThread, startCloudThread, type CloudTerms } from "./cloudThreads";
import { shorten } from "./shorten";
import { invoke, serverOfSession } from "./transport";
import { transferScope, transferThread } from "./workspaceCloud";

/// Where a thread's move to Cloud, or an Atom's to any machine, stands. The chat draws it under a
/// separator, and the machine selector spins while it runs.
export type CloudHandoff =
  /// The machine it goes to, where that is not Cloud.
  & { to?: string; text?: string; heading?: string }
  & ({ stage: "saving" | "starting" } | { stage: "offer" | "failed" | "ready"; act: () => void; action?: string });

const handoffs = new Map<string, CloudHandoff>();
const changed = channel<void>();
let version = 0;

export function setCloudHandoff(thread: string, handoff: CloudHandoff | null) {
  if (handoff) handoffs.set(thread, handoff);
  else if (!handoffs.delete(thread)) return;
  version++;
  changed.emit();
}

const get = (thread: string | undefined) => thread ? handoffs.get(thread) : undefined;
export const cloudHandoff = get;
/// Re-renders on any thread's move, for a caller drawing more than one.
export const useCloudHandoffs = () => useSyncExternalStore(changed.subscribe, () => version);
export const useCloudHandoff = (thread: string | undefined) => useSyncExternalStore(changed.subscribe, () => get(thread));
export const handoffRuns = (handoff: CloudHandoff | undefined) => handoff?.stage === "saving" || handoff?.stage === "starting";
export const handingOff = (thread: string) => handoffRuns(get(thread));

/// Shows the choice without starting a machine, which uses the plan's minutes.
export function offerCloudHandoff(thread: string, act: () => void) {
  if (handoffs.has(thread)) return;
  const offer: CloudHandoff = { stage: "offer", act };
  setCloudHandoff(thread, offer);
  return () => { if (get(thread) === offer) setCloudHandoff(thread, null); };
}

/// Copies the thread and its uncommitted changes to a new Cloud machine and
/// connects to it. The thread is left as it was where it ran.
export async function moveToCloud(thread: string, title: string, session: string, terms: CloudTerms) {
  const { overview, workspace, repo } = terms;
  const checkpoint = await invoke("managed_capture", { sessionId: thread, pushed: true }, serverOfSession(thread));
  const { version } = await transferThread<{ version: string }>(transferScope(overview.user.id, workspace),
    { method: "save", id: thread, repo, checkpoint });
  setCloudHandoff(thread, { stage: "starting" });
  // The prompt only names the machine: a moved thread waits for its owner.
  const start = { terms, prompt: shorten(title.replace(/\s+/g, " ").trim(), 200) || "Moved thread", source: { id: thread, version } };
  await reserveCloudThread(session, start);
  await startCloudThread(session, start);
}
