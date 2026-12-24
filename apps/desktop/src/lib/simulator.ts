import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import { channel } from "@/lib/channel";
import { IS_MAC } from "@/lib/platform";
import { remoteServers, useServer } from "@/lib/servers";
import { invoke, isWebClient, listen, LOCAL, serverOfSession, type ServerId } from "@/lib/transport";
import type { SimulatorApp, SimulatorBase, SimulatorState, SimulatorStill } from "@/types/simulator";

/// Each session's simulator as its server last described it.
const states = new Map<string, SimulatorState>();
const { emit, subscribe } = channel<void>();
const watched = new Map<string, number>();
/// How many times each server has connected.
const connects = new Map<ServerId, number>();
let listening = false;

function keep(sessionId: string, state: SimulatorState) {
  states.set(sessionId, state);
  emit();
}

const read = (sessionId: string) =>
  invoke<SimulatorState>("simulator_state", { sessionId }).then((state) => keep(sessionId, state));

function start() {
  if (listening) return;
  listening = true;
  // An owner rather than a session: an Atom keeps its simulator through a
  // reset, which gives its chat a new id.
  void listen<SimulatorState>("simulator_changed", ({ payload, server }) => {
    for (const sessionId of watched.keys()) {
      if (states.get(sessionId)?.owner === payload.owner && serverOfSession(sessionId) === server) {
        keep(sessionId, payload);
      }
    }
  });
  void listen("live_state", ({ server }) => {
    connects.set(server, (connects.get(server) ?? 0) + 1);
    emit();
    for (const sessionId of watched.keys()) {
      if (serverOfSession(sessionId) === server) void read(sessionId).catch(() => {});
    }
  });
}

/// A session's simulator, kept current while anything reads it. `error` is why
/// it could not be asked about at all, and `connection` changes each time its
/// server comes back, when a video from before is dead whether it says so or not.
export function useSimulator(sessionId: string): {
  state: SimulatorState | null; error: string | null; connection: number; retry: () => void;
} {
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    start();
    watched.set(sessionId, (watched.get(sessionId) ?? 0) + 1);
    let live = true;
    setError(null);
    read(sessionId).catch((why) => { if (live) setError(String(why)); });
    return () => {
      live = false;
      const left = (watched.get(sessionId) ?? 1) - 1;
      if (left) watched.set(sessionId, left);
      else watched.delete(sessionId);
    };
  }, [sessionId, tries]);
  const state = useSyncExternalStore(subscribe, () => states.get(sessionId) ?? null);
  const connection = useSyncExternalStore(subscribe, () => connects.get(serverOfSession(sessionId)) ?? 0);
  return { state, error, connection, retry: useCallback(() => setTries((n) => n + 1), []) };
}

/// Whether a server can have simulators, which takes a Mac. A server that has
/// not said what it is has not connected yet, or is too old to have them.
export const canSimulate = (server: ServerId): boolean =>
  server === LOCAL ? IS_MAC || isWebClient() : remoteServers().find((row) => row.id === server)?.os === "macos";

/// The same, kept current as servers connect.
export function useHasSimulator(server: ServerId): boolean {
  useServer(server);
  return canSimulate(server);
}

const act = (cmd: string) => async (sessionId: string, args: Record<string, unknown> = {}) =>
  keep(sessionId, await invoke<SimulatorState>(cmd, { sessionId, ...args }));

/// Starts the simulator, making one the first time.
export const openSimulator = act("simulator_open");
/// Builds and opens an app. Answers at once; how it goes arrives as events.
export const runApp = (sessionId: string, app: string | null) => act("simulator_run")(sessionId, { app });
/// Replaces the simulator with a copy of another, for this whole project.
export const pickBase = (sessionId: string, base: string) => act("simulator_pick_base")(sessionId, { base });
export const closeSimulator = (sessionId: string) => invoke<void>("simulator_close", { sessionId });
export const stopRun = (sessionId: string) => invoke<void>("simulator_stop_run", { sessionId });
export const simulatorApps = (sessionId: string) => invoke<SimulatorApp[]>("simulator_apps", { sessionId });
export const simulatorBases = (sessionId: string) => invoke<SimulatorBase[]>("simulator_bases", { sessionId });
export const simulatorLog = (sessionId: string, build: boolean) => invoke<string>("simulator_log", { sessionId, build });
export const simulatorStill = (sessionId: string) => invoke<SimulatorStill>("simulator_still", { sessionId });

/// "0:42", since `started`.
export function elapsed(started: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - started) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
