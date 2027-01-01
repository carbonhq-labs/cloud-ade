import { invoke, LOCAL, type ServerId } from "@/lib/transport";
import type { Opened } from "@/components/canvases/CanvasEditor";
import type { WorkspaceItem } from "@/types/events";

const RETRY_MS = 30_000;

/// One at a time per canvas, so an open board and edits kept from before never send over each other.
const turns = new Map<string, Promise<unknown>>();
function inTurn<T>(id: string, work: () => Promise<T>): Promise<T> {
  const next = (turns.get(id) ?? Promise.resolve()).catch(() => {}).then(work);
  turns.set(id, next);
  const done = () => { if (turns.get(id) === next) turns.delete(id); };
  next.then(done, done);
  return next;
}

/**
 * This computer's copy of a workspace's canvas. Its server joins the copy with what the service
 * holds, so the service only ever takes a finished canvas.
 */
export function sharedCanvas(server: ServerId, id: string) {
  // What the service holds, as last read.
  let held: { body: string; revision: number } | null = null;
  // Edits made while offline are in the copy already, so the first look sends them.
  let edited = true;
  // A whole canvas is sent each time, so one that was refused waits for the next edit or this long.
  let refused: { error: unknown; until: number } | null = null;

  /** Whether the service has moved on since the last read. */
  const read = async () => {
    const { body, revision, trashed } = await invoke<WorkspaceItem>("read_item", { id }, server);
    if (trashed) throw new Error("This canvas is in the trash.");
    if (held?.revision === revision) return false;
    held = { body: body!, revision };
    return true;
  };

  const sync = async () => {
    const mine = edited;
    const moved = await read();
    if (!mine && !moved) return;
    edited = false;
    try {
      const { body, revision } = held!;
      const next = await invoke<string>("shared_canvas_sync", { id, body }, LOCAL);
      if (next === body) return;
      const saved = await invoke<WorkspaceItem>("update_item", { id, revision, body: next }, server);
      held = { body: next, revision: saved.revision };
      await invoke("shared_canvas_agreed", { id, body: next }, LOCAL);
    } catch (error) {
      edited = true;
      throw error;
    }
  };
  const settle = () => sync().catch((error) => (/conflict/i.test(String(error)) ? sync() : Promise.reject(error)));

  return {
    open: () => inTurn(id, async () => {
      await read();
      return invoke<Opened>("shared_canvas_open", { id, body: held!.body }, LOCAL);
    }),
    touch: () => { edited = true; refused = null; },
    send: () => inTurn(id, settle),
    /// Opening reads first, and joins what it reads.
    look: () => inTurn(id, async () => {
      if (!held) return;
      if (refused && Date.now() < refused.until) throw refused.error;
      refused = null;
      await settle().catch((error) => { refused = { error, until: Date.now() + RETRY_MS }; throw error; });
    }),
  };
}

/// Sends the last edits of a canvas that is about to move, or says why it can't.
export async function settleCanvas(server: ServerId, id: string) {
  if ((await invoke<string[]>("shared_canvas_unsent", {}, LOCAL)).includes(id)) await sharedCanvas(server, id).send();
}

/// Sends canvas edits that were still here when their board closed, such as those made offline.
export async function sendKeptCanvases(server: ServerId) {
  const ids = await invoke<string[]>("shared_canvas_unsent", {}, LOCAL).catch(() => []);
  for (const id of ids) await sharedCanvas(server, id).send().catch(() => { /* It stays kept, and the board says why when it is opened. */ });
}
