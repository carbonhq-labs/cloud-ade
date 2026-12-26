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

/// What each other server still has to hear, kept until it does: a server out of
/// reach when the switch moved is told once it connects. "done" is a server told
/// already, never told again, or this Mac would undo a switch made on another.
type Owed = Record<ServerId, "on" | "off" | "done">;
const OWED = "carbon.boardOwed";
const owed = () => readLocalStorage<Owed>(OWED, {});
const owe = (id: ServerId, what: Owed[string]) => writeLocalStorage(OWED, { ...owed(), [id]: what });

async function tell(id: ServerId, on: boolean) {
  await invoke("board_set_enabled", { on }, id);
  owe(id, "done");
}

type Other = { id: ServerId; connected: boolean };

/// Turns Board on or off here, then on every other server, since each runs a
/// Board of its own. Answers the servers that could not be told yet, or for a
/// server out of reach only when turning off, since it may still be running
/// Board; rejects with nothing changed when this one refuses.
export function setBoardEnabled(on: boolean, others: Other[]): Promise<ServerId[]> {
  const call = queue.then(async () => {
    writes++;
    try {
      await invoke("board_set_enabled", { on }, LOCAL);
      show(on);
    } finally {
      writes++;
    }
    for (const { id } of others) owe(id, on ? "on" : "off");
    const told = await Promise.allSettled(others.map(async ({ id, connected }) => {
      if (connected) await tell(id, on);
      else if (!on) throw new Error("not connected");
    }));
    return others.filter((_, i) => told[i].status === "rejected").map((o) => o.id);
  });
  queue = call.catch(() => {});
  return call;
}

/// Tells each server just connected what it has not heard. One never met is
/// turned on where Board is on here, and left alone where it is off, or a Mac
/// that never touched the switch would stop a Board another one turned on.
export function catchUpServers(ids: ServerId[]): Promise<unknown> {
  queue = queue.then(() => Promise.allSettled(ids.map(async (id) => {
    const due = owed()[id] ?? (current ? "on" : "done");
    if (due !== "done") await tell(id, due === "on");
  })));
  return queue;
}

export const useOtherServers = (): Other[] =>
  useServers().filter((s) => s.id !== LOCAL).map((s) => ({ id: s.id, connected: s.status === "connected" }));

/// Follows this server's switch and passes it on to the others. Mounted once, in `App`.
export function useBoardEnabledSync() {
  useEffect(() => {
    void read();
    const subscriptions = (["live_state", "board_changed"] as const).map((event) =>
      listen(event, ({ server }) => { if (server === LOCAL) void read(); }));
    return () => { for (const s of subscriptions) void s.then((stop) => stop(), () => {}); };
  }, []);
  const on = useBoardEnabled();
  const connected = useOtherServers().filter((s) => s.connected).map((s) => s.id).join("\n");
  useEffect(() => {
    // After this server's own answer: the kept one may be out of date.
    if (connected) void read().then(() => catchUpServers(connected.split("\n")));
  }, [on, connected]);
}
