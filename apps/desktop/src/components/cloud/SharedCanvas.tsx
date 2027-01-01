import { useCallback, useEffect, useRef, useState } from "react";

import { CanvasFrame, type Opened } from "@/components/canvases/CanvasEditor";
import { invoke, LOCAL, type ServerId } from "@/lib/transport";
import type { WorkspaceItem } from "@/types/events";

const POLL_MS = 4000;

/**
 * A workspace's canvas. The editor opens a copy this computer's server keeps, and that server joins
 * the copy with what the service holds, so the service only ever takes a finished canvas.
 */
export function SharedCanvas({ server, id }: { server: ServerId; id: string }) {
  const [error, setError] = useState("");
  // What the service holds, as last read.
  const held = useRef<{ body: string; revision: number } | null>(null);
  // Edits made while offline are in the copy already, so the first look sends them.
  const edited = useRef(true);

  /** Whether the service has moved on since the last read. */
  const read = useCallback(async () => {
    const { body, revision, trashed } = await invoke<WorkspaceItem>("read_item", { id }, server);
    if (trashed) throw new Error("This canvas is in the trash.");
    if (held.current?.revision === revision) return false;
    held.current = { body: body!, revision };
    return true;
  }, [server, id]);

  const open = async () => {
    await read();
    return invoke<Opened>("shared_canvas_open", { id, body: held.current!.body }, LOCAL);
  };

  const sync = useCallback(async () => {
    const mine = edited.current;
    const moved = await read();
    if (!mine && !moved) return;
    edited.current = false;
    try {
      const { body } = held.current!;
      const next = await invoke<string>("shared_canvas_sync", { id, body }, LOCAL);
      if (next === body) return;
      const { revision } = await invoke<WorkspaceItem>("update_item", { id, revision: held.current!.revision, body: next }, server);
      held.current = { body: next, revision };
      await invoke("shared_canvas_agreed", { id, body: next }, LOCAL);
    } catch (error) {
      edited.current = true;
      throw error;
    }
  }, [server, id, read]);

  const turn = useRef(Promise.resolve());
  const look = useCallback(() => {
    turn.current = turn.current.then(async () => {
      // Opening reads first, and joins what it reads.
      if (held.current) await sync().catch((error) => /conflict/i.test(String(error)) ? sync() : Promise.reject(error));
      setError("");
    }).catch((error) => setError(String(error)));
  }, [sync]);
  useEffect(() => {
    const timer = setInterval(look, POLL_MS);
    return () => {
      clearInterval(timer);
      look();
    };
  }, [look]);

  return <CanvasFrame name={`shared:${id}`} server={LOCAL} open={open} notice={error}
    onSaved={() => { edited.current = true; look(); }} />;
}
