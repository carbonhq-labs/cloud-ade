import { useSyncExternalStore } from "react";
import { channel } from "@/lib/channel";

/// Which Cloud workspace the local server acts in for one feature. Switches are serialized, so a
/// slow previous login cannot become the last one selected.
export function scopedSession() {
  const changed = channel<void>();
  let current = { scope: "", ready: Promise.resolve() };
  let failed: typeof current | undefined;
  const get = () => current;
  return {
    get,
    use: () => useSyncExternalStore(changed.subscribe, get),
    select(scope: string, connect: () => Promise<void>, force = false) {
      if (!force && current !== failed && scope === current.scope) return;
      const next = { scope, ready: current.ready.catch(() => {}).then(connect) };
      current = next;
      changed.emit();
      void next.ready.catch(() => {
        if (current === next) failed = next;
      });
    },
  };
}
