import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { trimWritten } from "./documentMerge.mjs";
import { textOf } from "./itemText.mjs";
import { LiveRoom } from "./liveRoom.mjs";
import { pageVersion, readPage, tooLong, writePage } from "./pageFormat.mjs";
import { requireThat } from "./plans.mjs";
import { titled } from "./spaces.mjs";

const MB = 1024 * 1024;
const limits = { edit: 2 * MB, recent: 4 * MB, written: 2 * MB, document: 16 * MB };

/** A page or a deck, which everyone holds as one Yjs document so that words typed in one place join letter by letter. */
export class PageRoom extends LiveRoom {
  constructor(house, workspace, id, item) {
    super(house, workspace, id);
    this.kind = textOf(item.kind);
    this.written = house.times.get(house.place(workspace, id)) ?? new Map();
    this.recent = new Map();
    this.keep(item);
    this.begin(item.title, item.body);
  }

  /** Starts the shared document over from this text. Whoever is here has to enter again. */
  begin(title, body) {
    this.doc?.destroy();
    this.epoch = randomUUID();
    this.size = 0;
    this.form = this.kind.formOf(body);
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

  content() {
    let title, body;
    try { [title, body] = [this.title(), this.text()]; } catch {
      // Something no editor here can hold. Everyone starts over from what is saved and brings their own words back.
      console.error("A live page couldn’t be read");
      return this.turn(this.known.title, this.known.body, seat => seat.saved);
    }
    if (this.size > limits.document || (this.form === "rich" && tooLong(body))) this.turn(title, body);
    return { title, body };
  }
  unsaved() { return this.title() !== this.known.title || this.text() !== this.known.body; }
  joining({ body }) {
    this.kind.noteWritten(this.written, this.known.body, body, Date.now());
    trimWritten(this.written, limits.written);
    return { join: (known, mine, theirs) => this.join(known, mine, theirs, this.written) };
  }
  /** What was written past the room, by an agent or a restored version, is newer than the text it went over. */
  join(base, mine, theirs, written) {
    return this.kind.mergeLatest(base, mine, theirs, { mine: written, theirs: this.kind.noteWritten(new Map(), base, theirs, Date.now() + 1000) });
  }

  mark() { return new Map([...this.seats.values()].map(seat => [seat, seat.count])); }
  confirm(counts) {
    for (const [seat, count] of counts) {
      seat.saved = count;
      if (this.seats.get(seat.seat) === seat) this.house.send(seat.connection, { t: "saved", to: seat.seat, item: this.id, epoch: this.epoch, count, revision: this.known.revision });
    }
  }

  /** What the service now holds, after it was sent `sent`. More may have been typed on the way. */
  take(sent, item) {
    if (item.body === sent.body && item.title === sent.title) return this.keep(item);
    const title = this.title();
    const body = this.text();
    const next = body === sent.body ? item.body : this.join(sent.body, body, item.body, this.kind.noteWritten(new Map(), sent.body, body, Date.now()));
    this.keep(item);
    if (this.kind.formOf(next) !== this.form) return this.turn(title === sent.title ? item.title : title, next);
    const by = this.agentEdit ?? { seat: undefined };
    writePage(this.doc, this.form, next, by);
    if (title === sent.title && item.title !== title) this.doc.transact(() => this.doc.getMap("meta").set("title", item.title), by);
    this.spelled(next);
  }

  /** Opens the page anew in the form its text needs. Each is told how many of their edits that text has. */
  turn(title, body, held = seat => seat.count, turned) {
    this.begin(title, body);
    for (const seat of this.seats.values()) this.house.send(seat.connection, { t: "reset", to: seat.seat, item: this.id, count: held(seat), ...(seat === turned && { turned: true }) });
    if (body !== this.known.body || title !== this.known.title) this.schedule();
  }

  left(seat) { if (seat.count) this.house.arrived.set(seat.seat, { id: this.id, count: seat.count }); }

  stop() {
    super.stop();
    this.house.times.set(this.house.place(this.workspace, this.id), this.written);
    this.doc.destroy();
  }

  /** What somebody coming in says they have, checked before they do. */
  asked({ epoch, vector }) {
    const since = typeof vector === "string" ? Buffer.from(vector, "base64") : undefined;
    if (since) Y.decodeStateVector(since);
    return { epoch, since };
  }
  /** What they are missing: everything, or what came after they were last here. */
  welcome({ epoch, since }) {
    const same = epoch === this.epoch && since !== undefined;
    return { form: this.form, same, state: Buffer.from(Y.encodeStateAsUpdate(this.doc, same ? since : undefined)).toString("base64"),
      vector: Buffer.from(Y.encodeStateVector(this.doc)).toString("base64") };
  }

  edit(seat, { update, count }) {
    requireThat(typeof update === "string" && update.length <= limits.edit && Number.isSafeInteger(count), "Check the edit.");
    const bytes = Buffer.from(update, "base64");
    this.size += bytes.length;
    Y.applyUpdate(this.doc, bytes, seat);
    const { store } = this.doc;
    if (store.pendingStructs || store.pendingDs) {
      // It builds on an edit that never got here. Confirming it would leave both on that one screen for good.
      store.pendingStructs = store.pendingDs = null;
      return false;
    }
    seat.count = count;
    this.schedule();
    return true;
  }

  /** A page's source rewritten past what its form can hold, or back to what the rich editor can. */
  rewrite(seat, { before, after }) {
    requireThat(this.form !== "deck" && typeof before === "string" && typeof after === "string" && before.length + after.length <= limits.edit, "Check the page.");
    const text = this.text();
    const next = this.kind.mergeLatest(before, after, text, { mine: this.kind.noteWritten(new Map(), before, after, Date.now()), theirs: new Map() });
    if (this.kind.formOf(next) !== this.form) return this.turn(this.title(), next, undefined, seat);
    writePage(this.doc, this.form, next);
    this.house.send(seat.connection, { t: "reset", to: seat.seat, item: this.id, count: seat.count, turned: true });
  }
}
PageRoom.version = pageVersion;
