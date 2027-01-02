import { invoke, LOCAL, listen, type ServerId } from "@/lib/transport";
import { workspaceOf } from "@/lib/spaceSession";
import { pageVersion, type ItemForm } from "../../../cloud/pageForm.mjs";

/// Somebody with the item open. The service fills in who they are; `state` is what they show of themselves.
export type Present = { seat: string; user: string; name: string; agent?: string; state: Rec | null };
export type Rec = Record<string, unknown>;
const COLORS = ["#c2410c", "#0369a1", "#7e22ce", "#15803d", "#be123c", "#0f766e", "#4338ca", "#a16207", "#a21caf", "#475569"];
export const colorOf = (user: string) => COLORS[[...user].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) >>> 0, 7) % COLORS.length];
export const nameOf = (person: Present) => (person.agent ? `${person.agent} (${person.name})` : person.name);
/// What the service says to one open editor.
export type Said =
  | { t: "room"; epoch: string; form: ItemForm; same: boolean; state: string; vector: string; revision: number; you: Omit<Present, "state">; people: Present[] }
  | { t: "edit"; epoch: string; update: string; by?: string }
  | ({ t: "here" } & Present)
  | { t: "gone"; seat: string }
  | { t: "saved"; epoch: string; count: number; revision: number }
  | { t: "unsaved"; message?: string }
  | { t: "reset"; count: number; turned?: boolean }
  | { t: "left" }
  | { t: "closed"; message: string; status: number }
  | { t: "refused"; message: string; status: number };
export type Seat = { heard(message: Said): void; up(): void; down(reason?: string): void };
/// How open editors reach a workspace's rooms.
export type Line = { up(): boolean; join(id: string, seat: Seat): void; part(id: string): void; say(message: Rec): void };

const ALIVE = 20_000;

/// The one way from this window to a workspace's rooms, through this Mac's server. Messages go one call
/// at a time, since two calls at once could arrive in either order.
class ServerLine implements Line {
  private readonly seats = new Map<string, Seat>();
  private connection: number | null = null;
  private waiting: Rec[] = [];
  private sending = false;
  private beat?: ReturnType<typeof setInterval>;
  constructor(private readonly server: ServerId) {
    void listen<{ workspace: string; connection?: number; up?: boolean; error?: string; message?: Said & { to?: string } }>("space_live", ({ payload, server: from }) => {
      if (from !== LOCAL || payload.workspace !== workspaceOf(server)) return;
      if (payload.error) return this.each((seat) => seat.down(payload.error));
      if (payload.message) {
        if (payload.connection === this.connection && payload.message.to) this.seats.get(payload.message.to)?.heard(payload.message);
        return;
      }
      if (payload.up) this.opened(payload.connection!);
      else if (payload.connection === this.connection) this.lost();
    });
    // This Mac's server started over, or this window lost it, so its word on the connection is gone.
    void listen("live_state", ({ server: from }) => { if (from === LOCAL && this.seats.size) { this.lost(); this.send(); } });
  }
  up() { return this.connection !== null; }
  join(id: string, seat: Seat) {
    this.seats.set(id, seat);
    this.beat ??= setInterval(() => this.say({ t: "alive", seats: [...this.seats.keys()] }), ALIVE);
    if (!this.up()) this.send();
  }
  part(id: string) {
    this.seats.delete(id);
    if (this.seats.size) return;
    clearInterval(this.beat);
    this.beat = undefined;
  }
  say(message: Rec) {
    // With no connection nothing is kept: an editor enters again and brings what it holds.
    if (this.up()) this.waiting.push(message);
    this.send();
  }
  private each(what: (seat: Seat) => void) { for (const seat of [...this.seats.values()]) what(seat); }
  private opened(connection: number) {
    if (connection === this.connection) return;
    this.connection = connection;
    this.waiting = [];
    this.each((seat) => seat.up());
  }
  private lost() {
    if (this.connection === null) return;
    this.connection = null;
    this.waiting = [];
    this.each((seat) => seat.down());
  }
  private send() {
    if (this.sending) return;
    this.sending = true;
    void (async () => {
      do {
        const messages = this.waiting;
        const before = this.connection;
        this.waiting = [];
        const answer = await invoke<{ connection: number | null }>("live", { version: pageVersion, messages }, this.server).catch(() => ({ connection: null }));
        // The words of a connection that changed meanwhile went nowhere, and its editors have entered anew.
        if (this.connection !== before) continue;
        if (answer.connection === null) this.lost();
        else this.opened(answer.connection);
      } while (this.waiting.length);
      this.sending = false;
    })();
  }
}

const lines = new Map<ServerId, Line>();
export function lineTo(server: ServerId): Line {
  let line = lines.get(server);
  if (!line) lines.set(server, line = new ServerLine(server));
  return line;
}
