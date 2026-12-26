import { useEffect, useSyncExternalStore } from "react";

import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import { channel } from "@/lib/channel";
import { useServers } from "@/lib/servers";
import { invoke, listen, LOCAL, type ServerId } from "@/lib/transport";

/// Settings → Experiments' Board switch (#271). The server holds it, since the
/// server runs Board; this is its last word, kept so a launch draws the right
/// sidebar before the server answers.
const KEY = "carbon.boardEnabled";

let current = readLocalStorage<boolean>(KEY, false) === true;
const changes = channel<void>();
/// Moves with every write, so a read begun before one never lands over it.
let writes = 0;
let queue: Promise<unknown> = Promise.resolve();

function show(on: boolean) {
  if (on === current) return;
  current = on;
  writeLocalStorage(KEY, on);
  changes.emit();
}

export const boardEnabled = () => current;
export const useBoardEnabled = () => useSyncExternalStore(changes.subscribe, boardEnabled);

async function read() {
  const began = writes;
  // A server from before the switch refuses; it restarts onto this build by itself.
  const on = await invoke<boolean>("board_enabled", {}, LOCAL).catch(() => null);
  if (typeof on === "boolean" && began === writes) show(on);
}

const connected = (servers: ReturnType<typeof useServers>): ServerId[] =>
  servers.filter((s) => s.status === "connected" && s.id !== LOCAL).map((s) => s.id);

/// Turns Board on or off here, then on every other server named, since each runs
/// a Board of its own. Answers the servers that could not be told; rejects with
/// nothing changed when this one refuses.
export function setBoardEnabled(on: boolean, others: ServerId[]): Promise<ServerId[]> {
  const call = queue.then(async () => {
    writes++;
    try {
      await invoke("board_set_enabled", { on }, LOCAL);
      show(on);
    } finally {
      writes++;
    }
    const told = await Promise.allSettled(others.map((id) => invoke("board_set_enabled", { on }, id)));
    return others.filter((_, i) => told[i].status === "rejected");
  });
  queue = call.catch(() => {});
  return call;
}

export function useOtherServers(): ServerId[] {
  return connected(useServers());
}

/// Follows the server's switch, and turns Board on at a server that connects
/// while it is on here. Never off: a Mac that never touched the switch would
/// stop the Board another one turned on. Mounted once, in `App`.
export function useBoardEnabledSync() {
  useEffect(() => {
    void read();
    const subscriptions = (["live_state", "board_changed"] as const).map((event) =>
      listen(event, ({ server }) => { if (server === LOCAL) void read(); }));
    return () => { for (const s of subscriptions) void s.then((stop) => stop(), () => {}); };
  }, []);
  const on = useBoardEnabled();
  const others = useOtherServers().join("\n");
  useEffect(() => {
    if (!on || !others) return;
    for (const id of others.split("\n")) void invoke("board_set_enabled", { on: true }, id).catch(() => {});
  }, [on, others]);
}
