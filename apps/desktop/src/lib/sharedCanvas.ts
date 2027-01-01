import { workspaceOf } from "@/lib/spaceSession";
import type { Present, Rec } from "@/lib/liveSpaces";
import { invoke, listen, LOCAL, type ServerId } from "@/lib/transport";
import type { Opened } from "@/components/canvases/CanvasEditor";

/// How a shared canvas stands, and who has it open.
export type Room = { online: boolean; error: string | null; you: Omit<Present, "state"> | null; people: Present[] };
export const away: Room = { online: false, error: null, you: null, people: [] };

/// This Mac's server gives a canvas up a minute after a window last spoke of it.
const ALIVE_MS = 20_000;

/**
 * One board's side of a canvas others have open too. This Mac's server holds the copy, sends what is drawn
 * and takes what others draw; a window only shows who is there and says where its own reader is.
 */
export function sharedCanvas(server: ServerId, id: string, changed: (room: Room) => void) {
  let state: Rec | null = null;
  let waiting = false;
  let sending = false;
  let over = false;
  // A computer where only an agent works on it has nobody looking.
  const heard = listen<Room & { workspace: string; id: string }>("canvas_live", ({ payload, server: from }) => {
    if (from === LOCAL && payload.workspace === workspaceOf(server) && payload.id === id) changed({ ...payload, people: payload.people.filter(({ agent, state }) => agent || state) });
  });
  const take = () => invoke<Opened>("open_canvas", { id }, server);
  // One call at a time, and the newest word wins: two at once could arrive in either order.
  const say = async () => {
    waiting = true;
    if (sending) return;
    sending = true;
    while (waiting) {
      waiting = false;
      const kept = await invoke<boolean>("show_canvas", { id, state }, server).catch(() => true);
      if (kept || over) continue;
      // The server started over, or gave it up while this Mac slept.
      waiting = await take().then(() => true, () => false);
    }
    sending = false;
  };
  const beat = setInterval(() => void say(), ALIVE_MS);
  return {
    /// Listening comes first, or the room's first word is missed.
    open: () => heard.then(take),
    show(next: Rec | null) { state = next; void say(); },
    close() {
      over = true;
      clearInterval(beat);
      if (state) this.show(null);
      void heard.then((off) => off());
    },
  };
}
