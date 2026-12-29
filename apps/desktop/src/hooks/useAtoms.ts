import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { atomActivity, RESTING, type AtomActivity } from "@/components/atoms/activity";
import { applyMove, type AtomMove } from "@/components/atoms/atomOrder";
import { atomServer, fromServer, mergeInventories, serverMove, type Inventories } from "@/components/atoms/atomServers";
import type { AtomInventory } from "@/components/atoms/types";
import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import { cloudAnswers, isCloudAtom, useCloudAtoms, wakeCloudThread } from "@/lib/cloudThreads";
import { deleteCloudAtom } from "@/lib/atomMoves";
import { serverConnected, useServers } from "@/lib/servers";
import { invoke, listen, LOCAL, noteSession, serverOfSession, type ServerId } from "@/lib/transport";
import type { AgentEvent, SessionIndexItem } from "@/types/events";

const timezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/// Other machines' Atoms as last read, so one that is asleep or offline keeps its place.
const SEEN = "carbon.atoms.seen";
const ORDER = "carbon.atoms.order";
export type ActOnAtom = <T>(command: string, args: Record<string, unknown>, server?: ServerId) => Promise<T>;

/// Atoms live on every connected machine and on Cloud. Read once at start, so
/// the sidebar can leave their chats out, then polled while the page is open.
///
/// `listed` says the sidebar already holds the active list. When it shows the
/// settled one, the Atoms' chats and tasks are in neither, so the active list
/// is read here on the same clock and returned as `active`, null until this
/// stint's first read lands.
export function useAtoms(open: boolean, listed: boolean) {
  const servers = useServers();
  const cloud = useCloudAtoms();
  // A Cloud thread's machine holds no Atoms and is never asked.
  const known = servers.filter(s => !s.id.startsWith("cloud-") || cloud.some(a => a.server === s.id));
  const knownKey = known.map(s => s.id).join("\n");
  const connectedKey = [LOCAL, ...known.filter(s => s.status === "connected").map(s => s.id)].join("\n");
  const [seen, setSeen] = useState<Inventories>(() => readLocalStorage<Inventories>(SEEN, {}));
  const [order, setOrder] = useState(() => readLocalStorage<string[]>(ORDER, []));
  const inventory = useMemo(() => {
    // Until This Mac answers there is no list, only a memory of the others'.
    if (!seen[LOCAL]) return null;
    const ids = new Set([LOCAL, ...knownKey.split("\n").filter(Boolean)]);
    const held = Object.fromEntries(Object.entries(seen).filter(([id]) => ids.has(id) || cloud.some(a => a.server === id)));
    for (const { server, placeholder } of cloud) if (placeholder && !held[server]?.atoms.length) held[server] = { root: "", atoms: [placeholder] };
    return mergeInventories(held, order);
  }, [seen, order, knownKey, cloud]);
  const atomsRef = useRef(inventory?.atoms ?? []);
  atomsRef.current = inventory?.atoms ?? [];
  for (const atom of atomsRef.current) noteSession(atom.sessionId, atomServer(atom));
  // A new object each time the sidebar changes side, so a read made while it
  // last showed settled sessions can't stand in for this stint's.
  const stint = useMemo(() => ({ listed }), [listed]);
  const [read, setRead] = useState<ActiveRead | null>(null);
  const [error, setError] = useState("");
  const generation = useRef(0);
  // Moves sent and not yet answered. A read landing meanwhile may predate one
  // and would draw the Atom back where it was, so it is not applied.
  const moving = useRef(0);
  const [activity, setActivity] = useState<ReadonlyMap<string, AtomActivity>>(new Map());
  const sessionKey = inventory?.atoms.map(atom => atom.sessionId).join("\n") ?? "";
  useEffect(() => {
    const ids = new Set(sessionKey.split("\n").filter(Boolean));
    setActivity(prev => [...prev.keys()].some(id => !ids.has(id))
      ? new Map([...prev].filter(([id]) => ids.has(id))) : prev);
    if (!ids.size) return;
    // Tool completions can be missed while disconnected. A new connection starts with live_state.
    const reconnect = listen("live_state", ({ server }) => {
      setActivity(prev => [...prev.keys()].some(id => serverOfSession(id) === server)
        ? new Map([...prev].filter(([id]) => serverOfSession(id) !== server)) : prev);
    });
    const events = listen<AgentEvent>("agent_event", ({ payload: event }) => {
      if (!ids.has(event.sessionId) || event.subagent) return;
      if (event.payload.type === "delta" && event.payload.delta !== "block_start") return;
      setActivity(prev => {
        const current = prev.get(event.sessionId) ?? RESTING;
        const next = atomActivity(current, event.payload);
        return next === current ? prev : new Map(prev).set(event.sessionId, next);
      });
    });
    return () => {
      void reconnect.then(remove => remove());
      void events.then(remove => remove());
    };
  }, [sessionKey]);
  const refresh = useCallback(async () => {
    const read = ++generation.current;
    const connected = connectedKey.split("\n");
    // Another machine that does not answer keeps what it last said; This Mac's failure is the page's.
    const answers = connected.map(async server => {
      const list = invoke<AtomInventory>("atom_list", { harness: null, timezone: timezone() }, server)
        .then(answer => fromServer(answer, server));
      const next = server === LOCAL ? await list : await list.catch(() => null);
      const items = listed || (server !== LOCAL && !next?.atoms.length)
        ? null
        : await invoke<SessionIndexItem[]>("list_session_index_items", { archived: false }, server).catch(() => null);
      return { server, next, items };
    });
    // Each lands as it answers, so a slow machine never holds up This Mac's.
    for (const answer of answers) void answer.then(({ server, next }) => {
      if (generation.current !== read || moving.current || !next) return;
      // Kept when unchanged: each new object re-renders all of App, every 3s.
      setSeen(prev => JSON.stringify(prev[server]) === JSON.stringify(next) ? prev : { ...prev, [server]: next });
      if (server === LOCAL) setError("");
    }, e => { if (generation.current === read) setError(String(e)); });
    const all = await Promise.allSettled(answers);
    if (generation.current !== read || moving.current || listed) return;
    const own = all[0].status === "fulfilled" ? all[0].value.items : null;
    if (!own) return;
    const items = [...own, ...all.slice(1).flatMap(a => a.status === "fulfilled" ? a.value.items ?? [] : [])];
    setRead((prev) => (prev?.stint === stint && JSON.stringify(prev.items) === JSON.stringify(items) ? prev : { stint, items }));
  }, [listed, stint, connectedKey]);
  useEffect(() => {
    const { [LOCAL]: _, ...others } = seen;
    writeLocalStorage(SEEN, others);
  }, [seen]);
  useEffect(() => {
    let live = true;
    let timer: number;
    const poll = async () => {
      await refresh();
      if (live) timer = window.setTimeout(poll, open ? 3000 : 60_000);
    };
    void poll();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [open, refresh]);

  // Another client's move or edit, so this one redraws now rather than at its
  // next poll, up to a minute away while the page is closed.
  useEffect(() => {
    const changed = listen("atoms_changed", () => void refresh());
    return () => void changed.then((remove) => remove());
  }, [refresh]);

  /// Draws the move at once, then sends it. A refusal rejects, and the read
  /// after it puts the server's order back.
  const move = useCallback(async (next: AtomMove) => {
    moving.current++;
    generation.current++;
    const atoms = atomsRef.current;
    const atom = atoms.find(a => a.id === next.id);
    const server = atom ? atomServer(atom) : LOCAL;
    const sent = serverMove(atoms, next);
    const arranged = applyMove(atoms, next).map(a => a.id);
    setOrder(arranged);
    setSeen(prev => prev[server] ? { ...prev, [server]: { ...prev[server], atoms: [...applyMove(prev[server].atoms, sent)] } } : prev);
    try {
      await invoke("atom_move", sent, server);
      writeLocalStorage(ORDER, arranged);
    } finally {
      moving.current--;
      void refresh();
    }
  }, [refresh]);

  /// Sent to the machine holding the Atom it names, or to `server`.
  const act = useCallback<ActOnAtom>(async (command, args, server) => {
    const id = args.atom ?? args.id;
    const atom = atomsRef.current.find(a => a.id === id);
    const at = server ?? (atom ? atomServer(atom) : LOCAL);
    if (isCloudAtom(at)) {
      // Its machine holds nothing else, so the two go together.
      if (command === "atom_delete") return await deleteCloudAtom(at) as never;
      if (!serverConnected(at) || !await cloudAnswers(at)) await wakeCloudThread(at);
    }
    const out = await invoke<never>(command, args, at);
    await refresh();
    return out;
  }, [refresh]);

  const latest = useRef(refresh);
  latest.current = refresh;
  const landed = useCallback(async (id: string, server: ServerId) => {
    for (let i = 0; i < 20; i++) {
      await latest.current();
      // The list is read on the render that follows.
      await new Promise(resolve => setTimeout(resolve, 100 + i * 50));
      if (atomsRef.current.some(a => a.id === id && atomServer(a) === server)) return;
    }
  }, []);

  return { inventory, active: currentRead(read, stint), activity, error, refresh, act, move, landed };
}

type ActiveRead = { stint: object; items: SessionIndexItem[] };

/// The active list as last read, if that read belongs to the current stint.
/// An older one is missing every session started since, and the Atoms strip
/// would close those sessions' tabs as settled (#295).
export function currentRead(read: ActiveRead | null, stint: object): SessionIndexItem[] | null {
  return read && read.stint === stint ? read.items : null;
}
