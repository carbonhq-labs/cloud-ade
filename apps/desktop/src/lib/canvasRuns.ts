import { useCallback, useSyncExternalStore } from "react";

/**
 * React components run on the page's own thread, so one that never returns freezes all of Carbon,
 * with nothing left able to stop it. A mark kept on this machine while a canvas runs any survives
 * only that: finding it on the next open, the canvas shows names until the reader presses Run.
 */
const prefix = "canvas-components-running:";
type Run = { id: string; starting: boolean };
const running = new Map<string, Set<Run>>();
// Read once per canvas and page load: a mark written since then is this page's own.
const paused = new Map<string, string[] | null>();
const listeners = new Set<() => void>();
let leaving = false;

function write(key: string) {
  const runs = running.get(key);
  try {
    if (runs?.size && !leaving) localStorage.setItem(prefix + key, JSON.stringify([...runs].filter((r) => r.starting).map((r) => r.id)));
    else localStorage.removeItem(prefix + key);
  } catch {
    /* a full store only loses the guard */
  }
}

/** Marks one component as running, and as `starting` until told otherwise: those are who a freeze is blamed on. */
export function startRun(key: string, id: string) {
  const run: Run = { id, starting: true };
  const runs = running.get(key) ?? new Set();
  running.set(key, runs.add(run));
  write(key);
  return {
    starting(starting: boolean) {
      if (run.starting === starting) return;
      run.starting = starting;
      write(key);
    },
    release() {
      runs.delete(run);
      if (runs.size) return write(key);
      if (running.get(key) === runs) running.delete(key);
      write(key);
    },
  };
}

/** The layers that were starting when this canvas last froze Carbon, or null where it did not. */
export function pausedRun(key: string) {
  let found = paused.get(key);
  if (found === undefined) {
    found = null;
    try {
      const mark = localStorage.getItem(prefix + key);
      const ids: unknown = mark === null ? null : JSON.parse(mark);
      if (mark !== null) found = Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [];
    } catch {
      /* unreadable: run, as with no mark */
    }
    paused.set(key, found);
  }
  return found;
}

export function resumeRuns(key: string) {
  paused.set(key, null);
  write(key);
  for (const listener of listeners) listener();
}

/** Lifts the marks while Carbon is on its way out, which is no freeze, and puts them back if it stays. */
export function setLeaving(on: boolean) {
  if (leaving === on) return;
  leaving = on;
  for (const key of running.keys()) write(key);
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => setLeaving(true));
  window.addEventListener("pageshow", () => setLeaving(false));
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function usePausedRun(key: string) {
  return useSyncExternalStore(subscribe, useCallback(() => pausedRun(key), [key]));
}
