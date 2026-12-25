import { createContext, useContext, useSyncExternalStore } from "react";

/** What a mounted React layer's frame last reported. The board writes it; the inspector reads it. */
export type FrameStatus =
  | { state: "loading"; error?: string }
  | { state: "running"; error?: string }
  | { state: "failed"; error: string };

export function createFrameStatuses() {
  const statuses = new Map<string, FrameStatus>();
  const listeners = new Set<() => void>();
  return {
    /** The last size each hugging component asked for, kept once its frame is gone. */
    sizes: new Map<string, { width: number; height: number }>(),
    /** The layers whose component is up or on its way, so not one that failed. */
    alive: () => [...statuses].flatMap(([id, { state }]) => (state === "failed" ? [] : [id])),
    get: (id: string) => statuses.get(id),
    set(id: string, status: FrameStatus | null) {
      if (status) statuses.set(id, status);
      else statuses.delete(id);
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export const FrameStatuses = createContext<ReturnType<typeof createFrameStatuses> | null>(null);

const emptySubscribe = () => () => {};

export function useFrameStatus(id: string) {
  const store = useContext(FrameStatuses);
  return useSyncExternalStore(store?.subscribe ?? emptySubscribe, () => store?.get(id));
}
