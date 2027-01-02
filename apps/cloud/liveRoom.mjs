import { Refusal } from "./plans.mjs";

/**
 * An item several people have open at once: who is there, and the saving of what they make together. What
 * they edit is the kind's own (`pageRoom.mjs`, `documentRoom.mjs`). `house` is where the room stands:
 * what `liveRooms` shares between its rooms.
 */
export class LiveRoom {
  constructor(house, workspace, id) {
    Object.assign(this, { house, workspace, id, seats: new Map(), agents: new Map(), saving: Promise.resolve() });
  }

  tell(message, except) {
    const text = JSON.stringify(message);
    for (const seat of this.seats.values()) {
      if (seat === except) continue;
      // One text for everyone but for who it is addressed to.
      this.house.deliver(seat.connection.ws, `{"to":${JSON.stringify(seat.seat)},${text.slice(1)}`);
    }
  }

  /** How long an edit rests before it is written, and the longest it waits while more come. */
  pace() { return this.house.wait; }

  schedule() {
    this.since ??= Date.now();
    clearTimeout(this.timer);
    const { pause, longest } = this.pace();
    this.timer = setTimeout(() => void this.save(), Math.max(0, Math.min(pause, this.since + longest - Date.now())));
  }

  /** Writes what changed, one save at a time. Also how somebody else's write of the item gets in here. */
  save(force = false) {
    return this.saving = this.saving.then(async () => {
      if (this.gone) return;
      const { library, wait, headOf } = this.house;
      clearTimeout(this.timer);
      this.since = undefined;
      const now = this.content();
      if (!now) return;
      const mark = this.mark();
      if (now.title !== this.known.title || now.body !== this.known.body || force) {
        const joining = this.joining(now);
        const sitting = this.sitting && Date.now() - this.sitting.since < wait.sitting ? this.sitting : undefined;
        try {
          const { head, wrote, moved, ...item } = await library.settle(this.workspace, this.id,
            { known: this.known, ...now, editor: this.editor, sitting: sitting?.revision, ...joining });
          this.refused = false;
          this.take(now, item);
          if (moved) this.sitting = null;
          if (wrote) {
            const { sitting: last } = this;
            this.sitting = { revision: item.revision, since: !moved && last && Date.now() - last.since < wait.sitting ? last.since : Date.now() };
            headOf(this.workspace, head);
          }
        } catch (error) {
          this.missed?.();
          if (error instanceof Refusal && error.status === 404) return this.close("This item is no longer in the workspace.", 404);
          this.refused = error instanceof Refusal;
          if (this.refused) return this.tell({ t: "unsaved", item: this.id, message: error.message });
          this.tell({ t: "unsaved", item: this.id });
          // The database was away. What is here is tried again until it is back.
          this.timer = setTimeout(() => void this.save(), this.pace().longest);
          return;
        }
      }
      this.confirm(mark);
    }).catch(error => console.error("Couldn’t save a live item", error?.name));
  }

  people() { return [...this.seats.values(), ...this.agents.values()].map(({ person, state }) => ({ ...person, state })); }

  leave(seat) {
    if (this.seats.get(seat.seat) !== seat) return;
    this.seats.delete(seat.seat);
    seat.connection.seats.delete(seat.seat);
    this.left?.(seat);
    this.tell({ t: "gone", item: this.id, seat: seat.seat });
    if (this.seats.size) return;
    this.idle();
    void this.save();
  }

  /** Somebody whose connection dropped for a moment finds the same document. */
  idle() {
    clearTimeout(this.ending);
    if (!this.seats.size && !this.gone) this.ending = setTimeout(() => void this.end(), this.house.wait.linger);
  }

  async end() {
    await this.save();
    if (this.seats.size || this.gone) return;
    // Kept while it holds anything the database has not taken, unless it never will.
    if (!this.refused && this.unsaved()) return this.idle();
    this.stop();
  }

  close(message, status) {
    this.tell({ t: "closed", item: this.id, message, status });
    for (const seat of this.seats.values()) seat.connection.seats.delete(seat.seat);
    this.seats.clear();
    this.stop();
  }

  stop() {
    this.gone = true;
    for (const timer of [this.timer, this.ending, ...[...this.agents.values()].map(a => a.timer)]) clearTimeout(timer);
    this.house.ended(this);
  }

  /** An agent is no connection. It is shown for a while after each of its edits, at what it edited. */
  visit({ user, name, agent }, state = null) {
    const seat = `agent:${user}:${agent}`;
    const known = this.agents.get(seat);
    clearTimeout(known?.timer);
    const entry = known ?? { person: { seat, user, name, agent }, state };
    entry.timer = setTimeout(() => { this.agents.delete(seat); this.tell({ t: "gone", item: this.id, seat }); }, this.house.wait.agent);
    this.agents.set(seat, entry);
    if (!known || state) this.tell({ t: "here", item: this.id, ...entry.person, state: entry.state = state });
    return { seat };
  }
}
