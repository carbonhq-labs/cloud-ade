import { useSyncExternalStore } from "react";
import { invoke } from "@/lib/transport";

import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import { channel } from "@/lib/channel";
import { HARNESS_ORDER } from "@/lib/model";
import type { AgentCheck, AgentUpdate, Harness } from "@/types/events";

const FIRST_CHECK_MS = 30 * 1000;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const DONE_MS = 4000;
const CLOSED_KEY = "ade.closedAgentUpdates";

/// Agents whose update overwrites files a live child reads, so it waits for a
/// running thread. The others install beside the running binary.
const WAITS: ReadonlySet<Harness> = new Set<Harness>(["pi", "fx"]);

type ByHarness = Partial<Record<Harness, string>>;

type State = {
  updates: AgentUpdate[];
  /// Asked for and not started: one install runs at a time, since two package
  /// managers writing the same global folder can break each other.
  queued: Harness[];
  running: Harness | null;
  /// Just landed, kept for the moment their row says so.
  done: AgentUpdate[];
  /// How many updates landed since launch.
  landed: number;
  failed: ByHarness;
  /// The version each agent was at when the reader closed the card on it.
  closed: ByHarness;
  /// Agents with a thread running on this computer.
  busy: Harness[];
};

/// A module store, `useAgentAvailability`'s reason: the check runs from launch
/// whatever is mounted, and a run outlives the card that started it.
let state: State = {
  updates: [],
  queued: [],
  running: null,
  done: [],
  landed: 0,
  failed: {},
  closed: readLocalStorage<ByHarness>(CLOSED_KEY, {}),
  busy: [],
};
const changed = channel<void>();

function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  changed.emit();
}

function without<T>(map: Partial<Record<Harness, T>>, harness: Harness) {
  const { [harness]: _, ...rest } = map;
  return rest as Partial<Record<Harness, T>>;
}

function setClosed(closed: ByHarness) {
  writeLocalStorage(CLOSED_KEY, closed);
  set({ closed });
}

/// Bumped as an update starts and as it ends. A check spanning either read a
/// binary the update was replacing, and landing after it would bring back the
/// update the reader just installed.
let generation = 0;

/// Agents handed to Terminal, whose end nothing here sees.
const inTerminal = new Set<Harness>();

async function check() {
  const asked = generation;
  try {
    const checks = await invoke<AgentCheck[]>("check_agent_updates");
    // Also dropped while an update runs: the binary is mid-replacement, so
    // any answer about it is about to be wrong.
    if (asked !== generation || state.running) return;
    // An agent missing from the answer could not be asked, so its last known
    // state stands rather than reading as current.
    const answered = new Set(checks.map((c) => c.harness));
    const updates = state.updates
      .filter((u) => !answered.has(u.harness))
      .concat(checks.flatMap((c) => (c.update ? [c.update] : [])));
    const behind = new Set(updates.map((u) => u.harness));
    let failed = state.failed;
    for (const harness of answered) {
      if (behind.has(harness)) continue;
      failed = without(failed, harness);
      inTerminal.delete(harness);
    }
    set({ updates, failed, queued: state.queued.filter((h) => behind.has(h)) });
  } catch {
    // Silent: a failed check keeps the last answer rather than drawing one.
  }
}

let started = false;

/// Checks shortly after launch and every six hours after, for the life of the
/// process. Not at launch itself: every agent's `--version` and a registry
/// fetch each would compete with the reads the first screen is waiting on.
export function startAgentUpdateChecks() {
  if (started) return;
  started = true;
  setTimeout(() => void check(), FIRST_CHECK_MS);
  setInterval(() => void check(), CHECK_EVERY_MS);
  // Coming back from Terminal is the only sign its update may have ended.
  window.addEventListener("focus", () => {
    if (inTerminal.size) void check();
  });
}

/// Whether an update to `harness` has to wait for its running thread.
export const mustWait = (harness: Harness, busy: Harness[]) =>
  WAITS.has(harness) && busy.includes(harness);

/// Starts the next update that can run. One held by a running thread is
/// stepped over, so it never keeps the others waiting.
function pump() {
  if (state.running) return;
  const next = state.queued.find((h) => !mustWait(h, state.busy));
  if (next) void run(next);
}

/// Updates these agents, one after another. pi and fx wait for their own
/// running thread and then start by themselves.
export function updateAgents(harnesses: Harness[]) {
  const asked = harnesses.filter(
    (h) =>
      state.running !== h &&
      !state.queued.includes(h) &&
      state.updates.some((u) => u.harness === h),
  );
  if (!asked.length) return;
  let { failed, closed } = state;
  for (const harness of asked) {
    failed = without(failed, harness);
    closed = without(closed, harness);
    inTerminal.delete(harness);
  }
  setClosed(closed);
  set({ queued: [...state.queued, ...asked], failed });
  pump();
}

async function run(harness: Harness) {
  generation++;
  set({ running: harness, queued: state.queued.filter((h) => h !== harness) });
  const update = state.updates.find((u) => u.harness === harness);
  try {
    const still = await invoke<AgentUpdate | null>("update_agent", { harness }).finally(
      () => generation++,
    );
    const updates = state.updates.filter((u) => u.harness !== harness);
    if (still) {
      // The updater exited cleanly and the version did not move. Drawn as a
      // failure, since Terminal is where the reader can see why.
      set({ updates: [...updates, still], running: null });
      fail(harness, "the version did not change");
    } else {
      set({
        updates,
        running: null,
        done: update ? [...state.done, update] : state.done,
        landed: state.landed + 1,
      });
      setTimeout(() => set({ done: state.done.filter((u) => u !== update) }), DONE_MS);
    }
  } catch (err) {
    set({ running: null });
    fail(harness, String(err));
  }
  pump();
  // A scheduled check landing mid-update was dropped whole, so every other
  // agent's answer is owed one now.
  if (!state.running) void check();
}

/// Reopens a card closed mid-update, since nothing else would say it failed.
function fail(harness: Harness, message: string) {
  setClosed(without(state.closed, harness));
  set({ failed: { ...state.failed, [harness]: message } });
}

export function updateAgentInTerminal(harness: Harness) {
  inTerminal.add(harness);
  invoke("update_agent_in_terminal", { harness }).catch((err) => fail(harness, String(err)));
}

/// Tells the queue which agents have a thread running on this computer.
export function setBusyAgents(busy: Harness[]) {
  set({ busy });
  pump();
}

export type AgentRow = {
  update: AgentUpdate;
  status: "behind" | "queued" | "waiting" | "running" | "done" | "failed";
};

/// The card's rows, in the picker's order, leaving out agents turned off.
export function agentRows(s: State, enabled: Harness[]): AgentRow[] {
  const status = (h: Harness): AgentRow["status"] => {
    if (s.running === h) return "running";
    if (s.queued.includes(h)) return mustWait(h, s.busy) ? "waiting" : "queued";
    return s.failed[h] ? "failed" : "behind";
  };
  return HARNESS_ORDER.filter((h) => enabled.includes(h)).flatMap((h): AgentRow[] => {
    const behind = s.updates.find((u) => u.harness === h);
    if (behind) return [{ update: behind, status: status(h) }];
    const done = s.done.find((u) => u.harness === h);
    return done ? [{ update: done, status: "done" }] : [];
  });
}

/// Whether any row is at a version the reader has not closed the card on.
export const cardShown = (rows: AgentRow[], closed: ByHarness) =>
  rows.some((r) => closed[r.update.harness] !== r.update.latest);

/// Puts the card away until one of these agents has a newer version still.
export function closeAgentUpdates(rows: AgentRow[]) {
  const closed = { ...state.closed };
  for (const { update } of rows) closed[update.harness] = update.latest;
  setClosed(closed);
}

export const agentUpdates = () => state;

export function useAgentUpdates(): State {
  return useSyncExternalStore(changed.subscribe, agentUpdates);
}
