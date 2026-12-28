import { useCallback, useEffect, useRef, useState } from "react";

import { CanvasFrame, type Opened } from "@/components/canvases/CanvasEditor";
import { invoke, LOCAL } from "@/lib/transport";
import { request, requireCanvasAccess } from "@/lib/workspaceCloud";

const POLL_MS = 4000;

/**
 * A workspace's canvas. The editor opens a copy this computer's server keeps, and that server joins
 * the copy with what the service holds, so the service only ever takes a finished canvas.
 */
export function SharedCanvas({ user, workspace, id }: { user: string; workspace: string; id: string }) {
  const [error, setError] = useState("");
  // What the service holds, as last read.
  const held = useRef<{ body: string; revision: number } | null>(null);
  // Edits made while offline are in the copy already, so the first look sends them.
  const edited = useRef(true);

  const ask = useCallback(<T,>(action: string, data: object) => {
    requireCanvasAccess(user, workspace);
    return request<T>(action, { workspace, id, ...data });
  }, [user, workspace, id]);

  /** Whether the service has moved on since the last read. */
  const read = useCallback(async () => {
    const reply = await ask<{ body: string; revision: number; unchanged?: boolean }>("sharedRead", { known: held.current?.revision });
    if (!reply.unchanged) held.current = reply;
    return !reply.unchanged;
  }, [ask]);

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
      const { revision } = await ask<{ revision: number }>("canvasSave", { previous: body, content: next });
      held.current = { body: next, revision };
      await invoke("shared_canvas_agreed", { id, body: next }, LOCAL);
    } catch (error) {
      edited.current = true;
      throw error;
    }
  }, [ask, id, read]);

  const turn = useRef(Promise.resolve());
  const look = useCallback(() => {
    turn.current = turn.current.then(async () => {
      // Opening reads first, and joins what it reads.
      if (held.current) await sync().catch((error) => error.status === 409 ? sync() : Promise.reject(error));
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
