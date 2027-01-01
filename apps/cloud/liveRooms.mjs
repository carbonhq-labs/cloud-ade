import { randomUUID } from "node:crypto";
import { WebSocketServer } from "ws";
import * as Y from "yjs";
import { mergeLatest, noteWritten, trimWritten } from "./documentMerge.mjs";
import { formOf, pageVersion, readPage, tooLong, writePage } from "./pageFormat.mjs";
import { Refusal, requireThat } from "./plans.mjs";
import { titled } from "./spaces.mjs";

export const livePath = "/spaces/live";
const second = 1000;
const defaults = {
  pause: 1.5 * second, longest: 8 * second, sitting: 5 * 60 * second, linger: 60 * second,
  busyCheck: 20 * second, idleCheck: 15 * 60 * second, seat: 60 * second, ping: 30 * second, agent: 60 * second,
};
const MB = 1024 * 1024;
const limits = { message: 2 * MB, here: 4096, connections: 500, perPerson: 12, seats: 40, room: 100,
  recent: 4 * MB, written: 2 * MB, waiting: 16 * MB, unread: 32 * MB, document: 16 * MB, kept: 2000 };
const day = 24 * 60 * 60 * second;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const merge = (base, mine, theirs, written) => mergeLatest(base, mine, theirs, {
  mine: written, theirs: noteWritten(new Map(), base, theirs, Date.now() + second) });

/**
 * The rooms of workspace items people have open. `library` is what `spaces` answers, and `identify(headers)`
 * names who a connection belongs to, or throws.
 */
export function liveRooms(library, identify, timing = {}) {
  const wait = { ...defaults, ...timing };
  const rooms = new Map();
  const connections = new Set();
  const sockets = new WebSocketServer({ noServer: true, maxPayload: limits.message });
  const place = (workspace, id) => `${workspace}/${id}`;
  let closing = false;
  const deliver = (ws, text) => {
    if (ws.readyState !== ws.OPEN) return;
    // Somebody who stopped listening. They come back to what they missed.
    if (ws.bufferedAmount > limits.unread) return ws.terminate();
    ws.send(text);
  };
  const send = (connection, message) => deliver(connection.ws, JSON.stringify(message));
  /** What outlives a room and a seat for a while: when its paragraphs were written, and how many edits arrived. */
  const remembered = () => {
    const kept = new Map();
    return {
      get(key) { const found = kept.get(key); return found && Date.now() - found.at < day ? found.value : undefined; },
      set(key, value) {
        kept.delete(key);
        kept.set(key, { value, at: Date.now() });
        if (kept.size > limits.kept) kept.delete(kept.keys().next().value);
      },
    };
  };
  const [times, arrived] = [remembered(), remembered()];
  const inside = workspace => [...connections].filter(c => c.workspace === workspace);

  class Room {
    constructor(workspace, id, item) {
      Object.assign(this, { workspace, id, seats: new Map(), agents: new Map(), written: times.get(place(workspace, id)) ?? new Map(), recent: new Map(), saving: Promise.resolve() });
      this.keep(item);
      this.begin(item.title, item.body);
    }

    /** Starts the shared document over from this text. Whoever is here has to enter again. */
    begin(title, body) {
      this.doc?.destroy();
      this.epoch = randomUUID();
      this.size = 0;
      this.form = formOf(body);
      this.doc = new Y.Doc();
      writePage(this.doc, this.form, body);
      this.doc.getMap("meta").set("title", title);
      // The rich editor respells Markdown, which is no edit, so the saved text is compared in its spelling.
      this.spelled(body);
      this.doc.on("update", (update, origin) => {
        const message = { t: "edit", item: this.id, epoch: this.epoch, update: Buffer.from(update).toString("base64"), by: origin?.seat };
        this.tell(message, origin);
        this.schedule();
      });
    }

    /** Notes that the document as it stands is this text, in whatever spelling the editor gives it. */
    spelled(as) { this.respelled = { text: readPage(this.doc, this.form), as }; }

    keep({ revision, title, body }) {
      this.known = { revision, title, body };
      this.recent.set(revision, { title, body });
      let size = 0;
      for (const past of this.recent.values()) size += past.body.length;
      for (const [old, past] of this.recent) {
        if (size <= limits.recent || old === revision) break;
        size -= past.body.length;
        this.recent.delete(old);
      }
    }

    title() { return titled(this.doc.getMap("meta").get("title")); }
    /** The text as it stands. What nobody touched is answered in the spelling it was saved in. */
    text() {
      const text = readPage(this.doc, this.form);
      // No document may hold this letter, and one person's must not keep everybody's from being saved.
      return text === this.respelled.text ? this.respelled.as : text.replaceAll("\0", "");
    }

    tell(message, except) {
      const text = JSON.stringify(message);
      for (const seat of this.seats.values()) {
        if (seat === except) continue;
        // One text for everyone but for who it is addressed to.
        deliver(seat.connection.ws, `{"to":${JSON.stringify(seat.seat)},${text.slice(1)}`);
      }
    }

    schedule() {
      this.since ??= Date.now();
      clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.save(), Math.max(0, Math.min(wait.pause, this.since + wait.longest - Date.now())));
    }

    /** Writes what changed, one save at a time. Also how somebody else's write of the item gets in here. */
    save(force = false) {
      return this.saving = this.saving.then(async () => {
        if (this.gone) return;
        clearTimeout(this.timer);
        this.since = undefined;
        let title, body;
        try { [title, body] = [this.title(), this.text()]; } catch {
          // Something no editor here can hold. Everyone starts over from what is saved and brings their own words back.
          console.error("A live page couldn’t be read");
          return this.turn(this.known.title, this.known.body, seat => seat.saved);
        }
        if (this.size > limits.document || (this.form === "rich" && tooLong(body))) this.turn(title, body);
        const acks = new Map([...this.seats.values()].map(seat => [seat, seat.count]));
        if (title !== this.known.title || body !== this.known.body || force) {
          noteWritten(this.written, this.known.body, body, Date.now());
          trimWritten(this.written, limits.written);
          try {
            const { head, wrote, moved, ...item } = await library.settle(this.workspace, this.id, {
              known: this.known, title, body, editor: this.editor, written: this.written,
              sitting: this.sitting && Date.now() - this.sitting.since < wait.sitting ? this.sitting.revision : undefined });
            this.refused = false;
            this.take({ title, body }, item);
            if (moved) this.sitting = null;
            if (wrote) {
              this.sitting = { revision: item.revision, since: !moved && this.sitting && Date.now() - this.sitting.since < wait.sitting ? this.sitting.since : Date.now() };
              headOf(this.workspace, head);
            }
          } catch (error) {
            if (error instanceof Refusal && error.status === 404) return this.close("This item is no longer in the workspace.", 404);
            this.refused = error instanceof Refusal;
            if (this.refused) return this.tell({ t: "unsaved", item: this.id, message: error.message });
            this.tell({ t: "unsaved", item: this.id });
            // The database was away. What is here is tried again until it is back.
            this.timer = setTimeout(() => void this.save(), wait.longest);
            return;
          }
        }
        for (const [seat, count] of acks) {
          seat.saved = count;
          if (this.seats.get(seat.seat) === seat) send(seat.connection, { t: "saved", to: seat.seat, item: this.id, epoch: this.epoch, count, revision: this.known.revision });
        }
      }).catch(() => console.error("Couldn’t save a live page"));
    }

    /** What the service now holds, after it was sent `sent`. More may have been typed on the way. */
    take(sent, item) {
      if (item.body === sent.body && item.title === sent.title) return this.keep(item);
      const title = this.title();
      const body = this.text();
      const next = body === sent.body ? item.body : merge(sent.body, body, item.body, noteWritten(new Map(), sent.body, body, Date.now()));
      this.keep(item);
      if (formOf(next) !== this.form) return this.turn(title === sent.title ? item.title : title, next);
      const by = this.agentEdit ?? { seat: undefined };
      writePage(this.doc, this.form, next, by);
      if (title === sent.title && item.title !== title) this.doc.transact(() => this.doc.getMap("meta").set("title", item.title), by);
      this.spelled(next);
    }

    /** Opens the page anew in the form its text needs. Each is told how many of their edits that text has. */
    turn(title, body, held = seat => seat.count, turned) {
      this.begin(title, body);
      for (const seat of this.seats.values()) send(seat.connection, { t: "reset", to: seat.seat, item: this.id, count: held(seat), ...(seat === turned && { turned: true }) });
      if (body !== this.known.body || title !== this.known.title) this.schedule();
    }

    people() { return [...this.seats.values(), ...this.agents.values()].map(({ person, state }) => ({ ...person, state })); }

    leave(seat) {
      if (this.seats.get(seat.seat) !== seat) return;
      this.seats.delete(seat.seat);
      seat.connection.seats.delete(seat.seat);
      if (seat.count) arrived.set(seat.seat, { id: this.id, count: seat.count });
      this.tell({ t: "gone", item: this.id, seat: seat.seat });
      if (this.seats.size) return;
      this.idle();
      void this.save();
    }

    /** Somebody whose connection dropped for a moment finds the same document. */
    idle() {
      clearTimeout(this.ending);
      if (!this.seats.size && !this.gone) this.ending = setTimeout(() => void this.end(), wait.linger);
    }

    async end() {
      await this.save();
      if (this.seats.size || this.gone) return;
      // Kept while it holds anything the database has not taken, unless it never will.
      if (!this.refused && (this.title() !== this.known.title || this.text() !== this.known.body)) return this.idle();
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
      times.set(place(this.workspace, this.id), this.written);
      for (const timer of [this.timer, this.ending, ...[...this.agents.values()].map(a => a.timer)]) clearTimeout(timer);
      if (rooms.get(place(this.workspace, this.id)) === this) rooms.delete(place(this.workspace, this.id));
      this.doc.destroy();
    }

    /** An agent is no connection. It is shown for a while after each of its edits. */
    visit({ user, name, agent }) {
      const seat = `agent:${user}:${agent}`;
      const known = this.agents.get(seat);
      clearTimeout(known?.timer);
      const entry = known ?? { person: { seat, user, name, agent }, state: null };
      entry.timer = setTimeout(() => { this.agents.delete(seat); this.tell({ t: "gone", item: this.id, seat }); }, wait.agent);
      this.agents.set(seat, entry);
      if (!known) this.tell({ t: "here", item: this.id, ...entry.person, state: null });
      return { seat };
    }
  }

  const headOf = (workspace, revision) => { for (const connection of inside(workspace)) send(connection, { t: "head", revision }); };
  /** Items being read for a new room, and whether each was written meanwhile. */
  const reading = new Map();
  /** One room per item, however many people open it at once. */
  async function roomOf(workspace, user, id) {
    const key = place(workspace, id);
    const read = { stale: false };
    reading.set(key, (reading.get(key) ?? new Set()).add(read));
    try {
      // Asked each time: having a room is not being let into it.
      const item = await library.open(workspace, user, id);
      if (!rooms.has(key)) {
        const room = new Room(workspace, id, item);
        rooms.set(key, room);
        if (read.stale) void room.save(true);
      }
      return rooms.get(key);
    } finally {
      reading.get(key).delete(read);
      if (!reading.get(key).size) reading.delete(key);
    }
  }

  /** Whether this person may still be here. Asked of the database no more than `age` ago. */
  async function check(connection, age) {
    if (Date.now() - connection.checked < age) return;
    try {
      const { user } = await identify(connection.headers);
      requireThat(user.id === connection.user.id, "Account changed.", 403);
      await library.admit(connection.workspace, user);
      connection.checked = Date.now();
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      send(connection, { t: "refused", message: error.message, status: error.status });
      connection.ws.close(4403);
      drop(connection);
      throw error;
    }
  }

  const handlers = {
    async hello(connection, { workspace, member, version }) {
      requireThat(!connection.workspace && typeof workspace === "string" && uuid.test(workspace), "Check workspace.");
      requireThat(member === connection.user.id, "Account changed.", 403);
      requireThat(version === pageVersion, "Update Carbon to edit this workspace live.", 426);
      const asked = Date.now();
      await library.admit(workspace, connection.user);
      // Removed from the workspace while that was being asked, perhaps.
      Object.assign(connection, { workspace, checked: connection.doubted >= asked ? 0 : asked });
      await check(connection, wait.idleCheck);
      send(connection, { t: "hello", now: Date.now() });
    },
    async enter(connection, { item, seat: name, epoch, vector }) {
      requireThat(typeof item === "string" && uuid.test(item) && typeof name === "string" && uuid.test(name), "Check item.");
      requireThat(connection.seats.size < limits.seats || connection.seats.has(name), "Too much is open at once.", 429);
      const room = await roomOf(connection.workspace, connection.user, item);
      // Whatever comes of this, a room nobody is in ends.
      room.idle();
      if (connection.gone) return;
      const since = typeof vector === "string" ? Buffer.from(vector, "base64") : undefined;
      if (since) Y.decodeStateVector(since);
      for (const before of [connection.seats.get(name), room.seats.get(name)]) {
        if (!before) continue;
        // Back before the service noticed that the old connection died.
        requireThat(before.person.user === connection.user.id, "Check item.");
        before.room.leave(before);
      }
      requireThat(room.seats.size < limits.room, "Too many people are editing this.", 429);
      const seat = { seat: name, connection, room, count: 0, saved: 0, heard: Date.now(), state: null,
        person: { seat: name, user: connection.user.id, name: connection.user.name } };
      clearTimeout(room.ending);
      room.tell({ t: "here", item, ...seat.person, state: null });
      const same = epoch === room.epoch && since !== undefined;
      const state = Y.encodeStateAsUpdate(room.doc, same ? since : undefined);
      send(connection, { t: "room", to: name, item, epoch: room.epoch, form: room.form, same, state: Buffer.from(state).toString("base64"),
        vector: Buffer.from(Y.encodeStateVector(room.doc)).toString("base64"), revision: room.known.revision, you: seat.person, people: room.people() });
      room.seats.set(name, seat);
      connection.seats.set(name, seat);
    },
    leave(connection, { seat }) {
      const held = connection.seats.get(seat);
      held?.room.leave(held);
    },
    async edit(connection, { seat: name, epoch, update, count }) {
      const seat = seated(connection, name);
      if (!seat) return send(connection, { t: "left", to: name });
      await check(connection, wait.busyCheck);
      // Its document is another one by now, and it has been told to enter again.
      if (seat.room.gone || epoch !== seat.room.epoch) return;
      requireThat(typeof update === "string" && Number.isSafeInteger(count), "Check the edit.");
      const { room } = seat;
      const bytes = Buffer.from(update, "base64");
      room.editor = connection.user.id;
      room.size += bytes.length;
      Y.applyUpdate(room.doc, bytes, seat);
      const { store } = room.doc;
      if (store.pendingStructs || store.pendingDs) {
        // It builds on an edit that never got here. Confirming it would leave both on that one screen for good.
        store.pendingStructs = store.pendingDs = null;
        room.leave(seat);
        return send(connection, { t: "left", to: name });
      }
      seat.count = count;
      room.schedule();
    },
    here(connection, { seat: name, state }) {
      const seat = seated(connection, name);
      if (!seat) return;
      requireThat(state === null || (typeof state === "object" && JSON.stringify(state).length <= limits.here), "Check the selection.");
      seat.state = state;
      seat.room.tell({ t: "here", item: seat.room.id, ...seat.person, state }, seat);
    },
    alive(connection, { seats }) {
      if (Array.isArray(seats)) for (const name of seats.slice(0, limits.seats)) if (typeof name === "string" && !seated(connection, name)) send(connection, { t: "left", to: name });
    },
    /** A page's source rewritten past what its form can hold, or back to what the rich editor can. */
    async turn(connection, { seat: name, epoch, before, after }) {
      const seat = seated(connection, name);
      if (!seat) return send(connection, { t: "left", to: name });
      await check(connection, wait.busyCheck);
      if (seat.room.gone || epoch !== seat.room.epoch) return;
      requireThat(typeof before === "string" && typeof after === "string", "Check the page.");
      const { room } = seat;
      const text = room.text();
      const next = mergeLatest(before, after, text, { mine: noteWritten(new Map(), before, after, Date.now()), theirs: new Map() });
      room.editor = connection.user.id;
      if (formOf(next) !== room.form) return room.turn(room.title(), next, undefined, seat);
      writePage(room.doc, room.form, next);
      send(connection, { t: "reset", to: name, item: room.id, count: seat.count, turned: true });
    },
  };
  const seated = (connection, name) => {
    const seat = connection.seats.get(name);
    if (seat) seat.heard = Date.now();
    return seat;
  };

  function drop(connection) {
    connection.gone = true;
    connections.delete(connection);
    clearTimeout(connection.greeting);
    for (const seat of [...connection.seats.values()]) seat.room.leave(seat);
  }

  function join(ws, headers, user) {
    const connection = { ws, headers, user, seats: new Map(), checked: 0, alive: true, turn: Promise.resolve(), waiting: 0, bytes: 0 };
    connections.add(connection);
    connection.greeting = setTimeout(() => { if (!connection.workspace) ws.close(4408); }, 10 * second);
    ws.on("pong", () => { connection.alive = true; });
    ws.on("error", () => ws.terminate());
    ws.on("close", () => drop(connection));
    ws.on("message", (bytes, binary) => {
      connection.alive = true;
      connection.bytes += bytes.length;
      if (binary || ++connection.waiting > 2000 || connection.bytes > limits.waiting) { ws.close(4400); return drop(connection); }
      // In the order they came: an edit must not pass the entry before it.
      connection.turn = connection.turn.then(async () => {
        connection.waiting--;
        connection.bytes -= bytes.length;
        if (connection.gone) return;
        let message;
        try {
          message = JSON.parse(bytes.toString("utf8"));
          const { t } = message;
          requireThat(typeof t === "string" && Object.hasOwn(handlers, t) && (connection.workspace || t === "hello"), "Unknown message.");
          await handlers[t](connection, message);
        } catch (error) {
          if (connection.gone) return;
          // The edits after one that was lost build on it, so none is taken until this seat enters again.
          const seat = ["edit", "turn"].includes(message?.t) && connection.seats.get(message.seat);
          if (seat) seat.room.leave(seat);
          const refused = error instanceof Refusal;
          if (!refused) console.error("A live message failed", error.name);
          send(connection, { t: "refused", to: message?.seat, item: message?.item, message: refused ? error.message : "Cloud couldn’t complete the request. Try again.", status: refused ? error.status : 503 });
          if (message?.t === "hello") ws.close(4403);
        }
      });
    });
  }

  async function upgrade(req, socket, head) {
    socket.on("error", () => socket.destroy());
    const refuse = status => socket.end(`HTTP/1.1 ${status} Refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    if (req.url !== livePath || req.method !== "GET") return refuse(404);
    // Only the app's own server connects, and it sends no origin. A web page always does.
    if (req.headers.origin !== undefined) return refuse(403);
    if (closing) return refuse(503);
    const headers = { authorization: req.headers.authorization ?? "" };
    try {
      const { user } = await identify(headers);
      if (closing) return refuse(503);
      if (connections.size >= limits.connections || [...connections].filter(c => c.user.id === user.id).length >= limits.perPerson) return refuse(429);
      sockets.handleUpgrade(req, socket, head, ws => join(ws, headers, { id: user.id, name: user.name }));
    } catch (error) { refuse(error instanceof Refusal ? error.status : 503); }
  }

  const beat = setInterval(() => {
    for (const connection of connections) {
      if (!connection.alive) { connection.ws.terminate(); continue; }
      connection.alive = false;
      connection.ws.ping();
      for (const seat of [...connection.seats.values()]) if (Date.now() - seat.heard > wait.seat) seat.room.leave(seat);
      const busy = [...connection.seats.values()].some(({ room }) => room.since !== undefined || Date.now() - (room.sitting?.since ?? 0) < wait.idleCheck);
      if (connection.workspace) check(connection, busy ? wait.busyCheck : wait.idleCheck).catch(() => {});
    }
  }, wait.ping);
  beat.unref();

  return {
    attach(server) { server.on("upgrade", (req, socket, head) => void upgrade(req, socket, head)); },
    /** Saves what is typed this moment, before somebody reads or writes the item elsewhere. */
    async flush(workspace, id) { await rooms.get(place(workspace, id))?.save(); },
    past: (workspace, id, revision) => rooms.get(place(workspace, id))?.recent.get(revision) ?? null,
    written: (workspace, id) => rooms.get(place(workspace, id))?.written ?? times.get(place(workspace, id)) ?? null,
    /** How many of an editor's edits got here, whether or not it was ever told. */
    reached(workspace, id, seat) {
      const kept = arrived.get(seat);
      return Math.max(rooms.get(place(workspace, id))?.seats.get(seat)?.count ?? 0, kept?.id === id ? kept.count : 0);
    },
    reach(workspace, id, seat, count) { arrived.set(seat, { id, count }); },
    /** Something in the workspace was written outside a room. */
    changed(workspace, revision, id, by) {
      headOf(workspace, revision);
      for (const read of reading.get(place(workspace, id)) ?? []) read.stale = true;
      const room = rooms.get(place(workspace, id));
      if (!room) return;
      const edit = by?.agent ? room.visit(by) : null;
      room.saving = room.saving.then(() => { room.agentEdit = edit; });
      void room.save(true);
      room.saving = room.saving.then(() => { room.agentEdit = null; });
    },
    /** Asks again at once whether everyone in the workspace, or everywhere, may still be there. */
    async recheck(workspace) {
      for (const connection of connections) if (!connection.workspace) connection.doubted = Date.now();
      await Promise.allSettled([...connections].filter(c => c.workspace && (!workspace || c.workspace === workspace)).map(c => check(c, 0)));
    },
    async close() {
      closing = true;
      clearInterval(beat);
      await Promise.all([...rooms.values()].map(room => room.save()));
      for (const connection of [...connections]) { connection.ws.close(1012); drop(connection); }
      await Promise.all([...rooms.values()].map(room => room.saving));
      for (const room of [...rooms.values()]) room.stop();
      for (const ws of sockets.clients) ws.terminate();
    },
  };
}
