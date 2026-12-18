import { useSyncExternalStore } from "react";
import { channel } from "@/lib/channel";

const changed = channel<void>();
let current = { scope: "", ready: Promise.resolve() };

let failed: typeof current | undefined;

export const boardSession = () => current;
export const useBoardSession = () => useSyncExternalStore(changed.subscribe, boardSession);

/// Serialize switches so a slow previous login cannot become the last Board selected.
export function selectBoard(scope: string, connect: () => Promise<void>, force = false) {
  if (!force && current !== failed && scope === current.scope) return;
  const next = { scope, ready: current.ready.catch(() => {}).then(connect) };
  current = next;
  changed.emit();
  void next.ready.catch(() => {
    if (current === next) failed = next;
  });
}
