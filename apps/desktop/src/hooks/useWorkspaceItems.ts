import { useCallback, useEffect, useRef, useState } from "react";
import { workspaceOf } from "@/lib/spaceSession";
import { invoke, listen, type ServerId } from "@/lib/transport";
import type { WorkspaceItem, WorkspaceListing } from "@/types/events";

/// What a workspace shares, of every kind, kept current while `active`. No workspace reads as empty.
export function useWorkspaceItems(workspace: ServerId | undefined, active: boolean, query = "") {
  const [items, setItems] = useState<WorkspaceItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    if (!workspace) return;
    const seq = ++generation.current;
    try {
      const listing = await invoke<WorkspaceListing>("items", { query }, workspace);
      if (seq !== generation.current) return;
      setItems(listing.items);
      setError(null);
    } catch (reason) {
      if (seq !== generation.current) return;
      setItems([]);
      setError(String(reason));
    }
    setLoading(false);
  }, [workspace, query]);
  useEffect(() => {
    if (!active || !workspace) return;
    let stopped = false;
    const turns = generation;
    const off = listen("pages_changed", ({ server }) => { if (!stopped && server === workspace) void refresh(); });
    void refresh();
    return () => {
      stopped = true;
      turns.current++;
      void off.then((fn) => fn());
    };
  }, [active, workspace, refresh]);
  return { items, error, loading, refresh };
}

export type WorkspaceState = { workspace: string; online: boolean; refused: boolean; error: string | null; used: number | null; limit: number | null };

/// Whether the workspace answers and lets this person in, and how full it is.
export function useWorkspaceState(workspace: ServerId | undefined, active: boolean) {
  const [state, setState] = useState<WorkspaceState | null>(null);
  useEffect(() => {
    setState(null);
    if (!active || !workspace) return;
    let stopped = false;
    const read = () => void invoke<WorkspaceState>("state", {}, workspace).then((next) => { if (!stopped) setState(next); }, () => {});
    const offs = [
      listen<WorkspaceState>("workspace_library", ({ payload }) => { if (payload.workspace === workspaceOf(workspace)) setState(payload); }),
      listen("pages_changed", ({ server }) => { if (server === workspace) read(); }),
    ];
    read();
    return () => { stopped = true; for (const off of offs) void off.then((fn) => fn()); };
  }, [workspace, active]);
  return state;
}
