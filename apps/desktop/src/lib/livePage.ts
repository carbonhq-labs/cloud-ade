import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { colorOf, nameOf, type Line, type Present, type Rec, type Said } from "@/lib/liveSpaces";
import { pick, type Written } from "@/lib/mergeDocument";
import { readDeck, slideOf, writeDeck } from "../../../cloud/deckForm.mjs";
import { carry, rehouses, type Deck } from "../../../cloud/deckText.mjs";
import { same } from "../../../cloud/jsonPatch.mjs";
import { textOf } from "../../../cloud/itemText.mjs";
import { readPage, writePage, writeText, type ItemForm } from "../../../cloud/pageFormat.mjs";

export type PageText = { title: string; markdown: string };
/// A text the service is known to have, and the version it is.
export type PageBase = PageText & { revision: number };
/// What was typed here and not yet confirmed, with when each paragraph was.
export type Unsent = PageText & { base: PageBase; written: [string, number][]; titleAt: number };
/// How many of one window's edits a draft's base has, and how many the draft has.
export type Edits = { seat: string; held: number; count: number };
export type LiveHost = {
  /// The page as it stands. `unsent` is there while something of it is only here.
  changed(page: PageText, base: PageBase, unsent: Unsent | null): void;
  /// Sends what was typed out of reach, for the service to settle against what others wrote meanwhile. Where
  /// it got more of these edits than the base has, it only says how many.
  catchUp(unsent: Unsent, edits: Edits): Promise<PageBase | { held: number }>;
  failed(message: string | null, status?: number): void;
  /// The item left the workspace, or this person did.
  closed(message: string): void;
};

/// The same words this Mac's server uses, which the page reads as being offline rather than failed.
const OUT_OF_REACH = "Carbon can’t reach the workspace. Check your connection and try again.";
/// Origins of changes that are not typing: from the room, and from a text the service already has.
const ROOM = "room";
const KNOWN = "known";
export const TYPED = "typed";
/// What undo leaves to put right is no step of its own.
const MENDED = "mended";
const MOVED = "moved";
/// A break longer than this is settled by paragraph, the latest staying, rather than letter by letter.
const BRIEF = 10_000;
/// The longest a draft waits to be kept while somebody types without a pause.
const LONGEST = 2000;

const encode = (bytes: Uint8Array) => { let text = ""; for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(text); };
const decode = (text: string) => Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0));

/// A text as a document of this form spells it.
function respell(markdown: string, form: ItemForm) {
  if (form === "source") return markdown;
  const doc = new Y.Doc();
  writePage(doc, form, markdown);
  const text = readPage(doc, form);
  doc.destroy();
  return text;
}

const isId = (id: unknown) => { const at = id as { client?: unknown; clock?: unknown } | null; return !!at && Number.isSafeInteger(at.client) && Number.isSafeInteger(at.clock); };
/// A caret another window sent. One that is no place in a document would stop the editor from drawing at all.
function cursorOf(person: Present) {
  const cursor = person.state?.cursor as { anchor?: unknown; head?: unknown } | null | undefined;
  const place = (at: unknown) => { const { type, tname, item } = (at ?? {}) as Rec; return (type == null || isId(type)) && (item == null || isId(item)) && (type != null || item != null || tname === "page" || tname === "source"); };
  return cursor && place(cursor.anchor) && place(cursor.head) ? cursor : null;
}

/// One open page or deck of a workspace: the document everyone shares, and what of it is still only here. Editors
/// bind to `doc`, which is another one after each `generation`.
export class LivePage {
  doc!: Y.Doc;
  form!: ItemForm;
  awareness!: Awareness;
  generation = 0;
  /// Rises with anything a view may draw.
  version = 0;
  people: Present[] = [];
  /// This window, once the room has said who it is.
  you: Omit<Present, "state"> | null = null;
  /// The source field's text. Kept as typed, since the rich form would respell it under the caret.
  source = "";
  /// Takes back what was done here in a deck, and nobody else's. A page's editor has its own.
  history: Y.UndoManager | null = null;
  readonly seat = crypto.randomUUID();
  private epoch: string | null = null;
  private respelled = { text: "", as: "" };
  private saved: PageBase;
  /// The room's document without what of ours it has not confirmed, which waits in `sent`.
  private known: Y.Doc | null = null;
  private sent: { count: number; update: Uint8Array }[] = [];
  private moved = false;
  /// What both this window and the room hold, for joining another document of it. Null where that is not sure.
  private common: PageText | null;
  private asked: PageText | null = null;
  /// Texts sent round the room, one of which may have arrived with its answer lost.
  private offers: { count: number; text: PageText }[] = [];
  private last: PageText;
  private written: Written = new Map();
  private titleAt = 0;
  private count = 0;
  private confirmed = 0;
  private state: "away" | "entering" | "in" = "away";
  private opened = false;
  private downSince: number | null = null;
  private retrying = false;
  private catching?: Promise<void>;
  private seen = "";
  private unwritten: string | null = null;
  private composing = false;
  private unpublished: number | null = null;
  private shown: Rec = {};
  private told = "";
  private readonly numbers = new Map<string, number>();
  private timers: Partial<Record<"publish" | "source" | "presence" | "offline" | "retry" | "rest", ReturnType<typeof setTimeout>>> = {};
  private readonly listeners = new Set<() => void>();
  private slides: Deck | null = null;

  constructor(private readonly id: string, private readonly line: Line, private readonly host: LiveHost, base: PageBase, kept: Unsent | null, private readonly joins = textOf("page")) {
    this.saved = this.common = kept?.base ?? base;
    this.last = kept ?? base;
    if (kept) { this.written = new Map(kept.written); this.titleAt = kept.titleAt; this.count = 1; this.downSince = 0; }
    this.begin(this.joins.formOf(this.last.markdown), this.last);
  }

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private notify() { this.version++; for (const listener of this.listeners) listener(); }
  private after(name: keyof LivePage["timers"], wait: number, run: () => void) {
    clearTimeout(this.timers[name]);
    this.timers[name] = setTimeout(run, wait);
  }

  get unsent() { return this.count > this.confirmed || this.unwritten !== null; }
  get online() { return this.state === "in"; }
  title() { return String(this.doc.getMap("meta").get("title") ?? ""); }
  /// The page as Markdown. Where nobody touched it, in the spelling it was saved in.
  text() {
    const text = readPage(this.doc, this.form);
    return text === this.respelled.text ? this.respelled.as : text;
  }

  /// The text the service is known to have, and the version it is.
  private get base(): PageBase {
    if (this.moved && this.known) { this.saved = { ...this.read(this.known), revision: this.saved.revision }; this.moved = false; }
    return this.saved;
  }
  private read(doc: Y.Doc): PageText {
    const text = readPage(doc, this.form);
    return { title: String(doc.getMap("meta").get("title") ?? ""), markdown: text === this.respelled.text ? this.respelled.as : text };
  }
  /// What the room held once it had this many of our edits.
  private heldAt(count: number): PageText | null {
    const offer = this.offers.find((one) => one.count === count);
    if (offer) return offer.text;
    if (!this.known) return this.common;
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(this.known));
    for (const edit of this.sent) if (edit.count <= count) Y.applyUpdate(doc, edit.update);
    const text = this.read(doc);
    doc.destroy();
    return text;
  }

  /// Takes up a new document, made from a text or sent by the room.
  private begin(form: ItemForm, page: PageText, doc?: Y.Doc) {
    // Read before the document it comes from goes.
    void this.base;
    this.awareness?.destroy();
    this.doc?.destroy();
    this.known?.destroy();
    this.known = null;
    this.sent = [];
    this.moved = false;
    this.form = form;
    this.slides = null;
    this.history?.destroy();
    this.doc = doc ?? new Y.Doc();
    if (doc) { this.known = new Y.Doc(); Y.applyUpdate(this.known, Y.encodeStateAsUpdate(doc)); }
    if (!doc) this.fill(page);
    this.respelled = { text: readPage(this.doc, form), as: page.markdown };
    // One step per edit of the slide editor, which says where each ends.
    this.history = form === "deck" ? new Y.UndoManager([this.doc.getMap("deck"), this.doc.getMap("meta")], { trackedOrigins: new Set([TYPED]), captureTimeout: 1e9 }) : null;
    this.awareness = new Awareness(this.doc);
    this.awareness.setLocalState({});
    this.awareness.on("update", (_: unknown, origin: unknown) => { if (origin === "local") this.show({ cursor: this.awareness.getLocalState()?.cursor ?? null }); });
    this.doc.on("update", (update: Uint8Array, origin: unknown) => this.updated(update, origin));
    this.generation++;
    this.seen = this.text();
    if (this.unwritten === null) this.source = this.seen;
    this.drawPeople();
    this.notify();
  }
  private fill(page: PageText, origin: string = KNOWN) {
    this.doc.transact(() => {
      writePage(this.doc, this.form, page.markdown);
      if (this.title() !== page.title) this.doc.getMap("meta").set("title", page.title);
    }, origin);
  }

  private updated(update: Uint8Array, origin: unknown) {
    const here = origin !== ROOM && origin !== KNOWN;
    this.slides = null;
    if (here) {
      this.count++;
      if (this.known) this.sent.push({ count: this.count, update });
      if (this.state === "in") this.say("edit", { epoch: this.epoch, update: encode(update), count: this.count });
    } else if (origin === ROOM && this.known) {
      Y.applyUpdate(this.known, update);
      this.moved = true;
    }
    // The source field has to hold others' words before its next key, or that key would take them out.
    if (!here && this.form === "source" && this.unwritten === null) { this.follow(); this.notify(); }
    if (!here && this.form === "deck") this.notify();
    // The title is drawn from what this publishes, and a field that lags its own keys loses the caret.
    if (this.title() !== this.last.title) {
      if (here) this.titleAt = Date.now();
      this.last = { ...this.last, title: this.title() };
      this.publish(false);
    }
    this.unpublished ??= Date.now();
    const wait = Math.min(this.last.markdown.length > 20_000 ? 600 : 250, this.unpublished + LONGEST - Date.now());
    this.after("publish", Math.max(0, wait), () => this.publish());
  }

  private publish(read = true) {
    if (read) {
      clearTimeout(this.timers.publish);
      this.timers.publish = undefined;
      this.unpublished = null;
      const markdown = this.unwritten ?? this.text();
      if (this.unsent) this.joins.keepWritten(this.joins.noteWritten(this.written, this.last.markdown, markdown, Date.now()), this.base.markdown, markdown);
      this.last = { title: this.title(), markdown };
      if (!this.unsent) this.settled();
      if (this.unwritten === null) this.follow();
    }
    this.host.changed(this.last, this.base, this.unsentNow());
    this.notify();
  }
  private settled() {
    this.saved = { ...this.last, revision: this.saved.revision };
    this.moved = false;
    this.written.clear();
  }
  private unsentNow(): Unsent | null {
    return this.unsent ? { ...this.last, base: this.base, written: [...this.written], titleAt: this.titleAt } : null;
  }

  // ── typing in the title and in the source ──

  setTitle(title: string) { if (title !== this.title()) this.doc.transact(() => this.doc.getMap("meta").set("title", title), TYPED); }

  /// Puts the source field's text in the document: at once where that is the document, and once typing
  /// pauses where it has to be read as Markdown first.
  setSource(text: string) {
    this.source = text;
    // Others' words stay out of a field whose input method is still choosing a letter.
    if (this.composing) { this.unwritten = text; return this.notify(); }
    const direct = this.form === "source" && this.joins.formOf(text) === "source";
    if (direct && this.unwritten === null && this.text() === this.seen) {
      this.doc.transact(() => writeText(this.doc.getText("source"), text), TYPED);
      this.seen = text;
      return this.notify();
    }
    this.unwritten = text;
    if (direct) return this.writeSource();
    this.after("source", Math.min(900, 250 + text.length / 100), () => { if (!this.composing) this.writeSource(); });
    this.notify();
  }
  /// Whether the source field's input method is between letters.
  compose(on: boolean) {
    this.composing = on;
    if (on) this.unwritten ??= this.source;
    else this.writeSource();
  }
  /// Hands over every key, for a draft that has to be kept at once.
  flush() {
    this.writeSource();
    if (this.timers.publish) this.publish();
  }
  private writeSource() {
    let text = this.unwritten;
    if (text === null) return;
    clearTimeout(this.timers.source);
    this.unwritten = null;
    const now = this.text();
    if (now !== this.seen) this.source = text = this.around(this.seen, text, now);
    if (this.joins.formOf(text) === this.form) {
      writePage(this.doc, this.form, text, TYPED);
      this.seen = this.text();
      this.publish();
      return;
    }
    // This text needs a document of the other form, so the room is asked for one once it has the words.
    this.count++;
    const title = this.title();
    if (this.state === "in") this.common = { title, markdown: now };
    this.joins.noteWritten(this.written, this.last.markdown, text, Date.now());
    this.last = { title, markdown: text };
    this.epoch = null;
    this.state = "away";
    this.begin(this.joins.formOf(text), this.last);
    this.publish();
    this.enter();
  }
  /// Brings what others wrote into the source field, around what was just typed there.
  private follow() {
    const now = this.text();
    if (now === this.seen) return;
    this.source = this.source === this.seen ? now : this.around(this.seen, this.source, now);
    this.seen = now;
  }
  /// What was typed here since `from`, put into another text. What was typed stays.
  private around(from: string, mine: string, theirs: string) {
    return this.joins.mergeTyped(from, mine, theirs) ?? this.joins.mergeLatest(from, mine, theirs, { mine: this.joins.noteWritten(new Map(), from, mine, Date.now()), theirs: new Map() });
  }

  // ── the slides ──

  deck(): Deck { return (this.slides ??= readDeck(this.doc)); }
  /// Puts a change made in the slide editor into the deck. `from` is what that editor held before it.
  /// Answers what it added by the ids that has now, and what that editor holds with them.
  changeDeck(from: Deck, to: Deck) {
    const before = this.deck();
    const { deck: next, ...told } = carry(from, to, before);
    const moved = !!this.history && rehouses(before, next);
    if (moved) this.history!.stopCapturing();
    this.doc.transact(() => {
      writeDeck(this.doc, next);
      const name = typeof next.name === "string" ? next.name.trim() : "";
      if (from.name !== to.name && name && name !== this.title()) this.doc.getMap("meta").set("title", name);
    }, TYPED);
    if (moved) { this.history!.undoStack.at(-1)?.meta.set(MOVED, [before, this.deck()]); this.history!.stopCapturing(); }
    return told;
  }
  /// Takes back what was done here last, or does it again. In the document something moved is another copy of it, and
  /// with that copy would go what others wrote in it since.
  step(way: "undo" | "redo"): boolean {
    const { history } = this;
    const now = this.deck();
    const done = history?.[way]();
    if (!history || !done) return false;
    const moved = done.meta.get(MOVED) as [Deck, Deck] | undefined;
    if (!moved) return true;
    (way === "undo" ? history.redoStack : history.undoStack).at(-1)?.meta.set(MOVED, moved);
    const [from, to] = way === "undo" ? [moved[1], moved[0]] : moved;
    const { deck } = carry(from, to, now, true);
    if (!same(deck, this.deck())) this.doc.transact(() => writeDeck(this.doc, deck), MENDED);
    return true;
  }

  // ── the room ──

  /// Goes into the room, and back into it after a break.
  open() {
    clearTimeout(this.timers.rest);
    if (this.opened) return;
    this.opened = true;
    this.downSince ??= Date.now();
    this.line.join(this.seat, { heard: (message) => this.heard(message), up: () => this.enter(), down: (reason) => this.down(reason) });
    if (this.line.up()) this.enter();
    else this.noteOffline();
  }

  /// Leaves the room a while after nobody looks, once the service has every word.
  rest(wait = 10_000) {
    this.after("rest", wait, () => {
      if (!this.opened) return;
      if (this.unsent && this.state === "in") return this.rest(1000);
      this.writeSource();
      this.say("leave", {});
      this.part();
    });
  }
  private part() {
    this.opened = false;
    this.line.part(this.seat);
    this.away();
    this.downSince = Date.now();
    clearTimeout(this.timers.offline);
    clearTimeout(this.timers.retry);
  }
  private away() {
    this.state = "away";
    this.common = this.unsent ? null : this.base;
    this.asked = null;
    this.you = null;
    this.setPeople([]);
  }

  close() {
    this.flush();
    if (this.opened) { this.say("leave", {}); this.line.part(this.seat); }
    this.opened = false;
    this.state = "away";
    for (const timer of Object.values(this.timers)) clearTimeout(timer);
    this.timers = {};
    this.awareness.destroy();
    this.doc.destroy();
    this.known?.destroy();
    this.known = null;
    this.history?.destroy();
  }

  /// Hands over every key, and waits a while for the service to confirm them.
  async save(patience = 12_000) {
    this.flush();
    this.enter();
    const until = Date.now() + patience;
    while (this.unsent && Date.now() < until && this.opened && this.state !== "away") await new Promise((resolve) => setTimeout(resolve, 50));
    if (this.unsent && this.state === "away") await this.catchUp();
    return !this.unsent;
  }

  /// A text read from the service some other way, for while the room can't be reached.
  refreshed(page: PageBase) {
    if (this.state !== "away" || this.unsent || page.revision <= this.saved.revision) return;
    this.epoch = null;
    this.begin(this.joins.formOf(page.markdown), page);
    this.saved = this.common = page;
    this.last = { title: page.title, markdown: page.markdown };
    this.publish();
  }

  private say(t: string, data: Rec) { this.line.say({ t, seat: this.seat, ...data }); }

  private enter() {
    if (!this.opened || !this.line.up() || this.state !== "away" || this.retrying) return;
    const away = this.downSince === null ? 0 : Date.now() - this.downSince;
    if (this.unsent && away > BRIEF) return void this.catchUp();
    this.state = "entering";
    this.say("enter", { item: this.id, ...(this.epoch && { epoch: this.epoch, vector: encode(Y.encodeStateVector(this.doc)) }) });
  }

  private down(reason?: string) {
    this.away();
    this.downSince ??= Date.now();
    if (reason) this.host.failed(reason);
    this.noteOffline();
  }
  private noteOffline() {
    this.after("offline", 4000, () => { if (this.state !== "in") this.host.failed(OUT_OF_REACH); });
    this.tryAgain(BRIEF + 2000);
  }
  /// Until the room is back, words typed at any time still go round it.
  private tryAgain(wait = 15_000) {
    this.after("retry", wait, () => {
      if (!this.opened || this.state === "in") return;
      this.enter();
      void this.catchUp();
      this.tryAgain();
    });
  }

  /// The way round a room that can't be reached: the whole text, joined with the others' by the service.
  private catchUp() { return this.catching ??= this.sendWhole().finally(() => { this.catching = undefined; }); }
  private async sendWhole() {
    // Every key counted below has to be in the text that is sent.
    this.flush();
    const unsent = this.unsentNow();
    if (!unsent || this.state !== "away") return;
    this.retrying = true;
    const count = this.count;
    try {
      this.offers.push({ count, text: { title: unsent.title, markdown: unsent.markdown } });
      let saved = await this.host.catchUp(unsent, { seat: this.seat, held: this.confirmed, count });
      if ("held" in saved) {
        const held = this.heldAt(saved.held);
        if (held) unsent.base = { ...unsent.base, ...held };
        saved = await this.host.catchUp(unsent, { seat: this.seat, held: saved.held, count });
        if ("held" in saved) throw OUT_OF_REACH;
      }
      this.offers = [];
      // Keys still on their way from the source field were typed over what was sent, not over the answer.
      this.writeSource();
      const title = this.title();
      const markdown = this.text();
      const typed = this.count !== count;
      this.confirmed = count;
      this.epoch = null;
      const next = typed ? this.join(unsent, { title, markdown }, saved) : { title: saved.title, markdown: saved.markdown };
      this.written = typed ? this.joins.noteWritten(new Map(), saved.markdown, next.markdown, Date.now()) : new Map();
      this.last = next;
      this.begin(this.joins.formOf(next.markdown), next);
      this.saved = this.common = saved;
      // No break any more: what was typed during the call goes the short way.
      this.downSince = Date.now();
      this.retrying = false;
      this.publish();
      this.host.failed(null);
      this.enter();
    } catch (error) {
      this.retrying = false;
      this.host.failed(String(error));
    }
    if (this.opened && this.state === "away") this.tryAgain();
  }

  private join(from: PageText, mine: PageText, theirs: PageText): PageText {
    return { title: pick(from.title, mine.title, theirs.title)?.value ?? mine.title, markdown: this.around(from.markdown, mine.markdown, theirs.markdown) };
  }

  private heard(message: Said) {
    switch (message.t) {
      case "room": return this.entered(message);
      case "edit":
        if (message.epoch !== this.epoch || this.state !== "in") return;
        this.apply(decode(message.update), message.by);
        return;
      case "here": return this.setPeople([...this.people.filter(({ seat }) => seat !== message.seat), { seat: message.seat, user: message.user, name: message.name, agent: message.agent, state: message.state }]);
      case "gone": return this.setPeople(this.people.filter(({ seat }) => seat !== message.seat));
      case "saved":
        if (message.epoch !== this.epoch) return;
        this.confirmed = Math.max(this.confirmed, message.count);
        if (this.known) for (const edit of this.sent) if (edit.count <= message.count) Y.applyUpdate(this.known, edit.update);
        this.sent = this.sent.filter(({ count }) => count > message.count);
        this.saved = { ...this.saved, revision: message.revision };
        this.moved = this.known !== null;
        this.host.failed(null);
        // Nothing read since the last key would pass for the saved text.
        if (!this.timers.publish) this.publish();
        return;
      case "unsaved": return this.host.failed(message.message ?? OUT_OF_REACH);
      case "reset":
        this.common = message.turned ? this.asked : this.heldAt(message.count);
        this.asked = null;
        this.state = "away";
        this.epoch = null;
        this.downSince = null;
        return this.enter();
      // The service let go of this seat while nothing was heard from it.
      case "left":
        if (this.state !== "in") return;
        this.away();
        return this.enter();
      case "closed":
      case "refused": {
        this.away();
        this.downSince ??= Date.now();
        // Left for good, so that opening a page that was restored goes in again.
        if (message.t === "closed" || message.status === 404 || message.status === 409) { this.part(); return this.host.closed(message.message); }
        this.host.failed(message.message, message.status);
        this.tryAgain();
      }
    }
  }

  private entered(room: Extract<Said, { t: "room" }>) {
    if (this.state !== "entering") return;
    this.writeSource();
    if (this.state !== "entering") return;
    const state = decode(room.state);
    if (room.same && room.epoch === this.epoch) {
      this.in(room);
      this.apply(state);
      if (this.unsent || this.ahead(decode(room.vector))) this.sendMissing(decode(room.vector));
    } else {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, state, ROOM);
      const spelled = readPage(doc, room.form);
      const theirs = { title: String(doc.getMap("meta").get("title") ?? ""), markdown: spelled === (this.joins.formOf(this.base.markdown) === room.form ? respell(this.base.markdown, room.form) : this.base.markdown) ? this.base.markdown : spelled };
      const mine = { title: this.title(), markdown: this.text() };
      if (this.unsent && !this.common) {
        // The room may have some of these words already, which only the service can tell apart.
        doc.destroy();
        this.state = "away";
        return void this.catchUp();
      }
      const next = this.unsent ? this.join(this.common!, mine, theirs) : theirs;
      if (this.unsent && this.joins.formOf(next.markdown) !== room.form) {
        // The room answers with a reset, once its document has the form this text needs.
        doc.destroy();
        this.asked = next;
        return this.say("turn", { epoch: room.epoch, before: spelled, after: next.markdown });
      }
      const unsent = this.unsent;
      this.epoch = room.epoch;
      this.begin(room.form, theirs, doc);
      this.saved = { ...theirs, revision: room.revision };
      this.in(room);
      if (unsent) {
        this.fill(next, KNOWN);
        this.sendMissing(decode(room.vector));
      }
    }
    this.publish();
  }
  private in(room: Extract<Said, { t: "room" }>) {
    this.state = "in";
    this.downSince = null;
    clearTimeout(this.timers.offline);
    clearTimeout(this.timers.retry);
    this.host.failed(null);
    this.you = room.you;
    this.setPeople(room.people.filter(({ seat }) => seat !== this.seat));
    this.told = "";
    this.show({});
  }
  private ahead(vector: Uint8Array) {
    const theirs = Y.decodeStateVector(vector);
    return [...Y.decodeStateVector(Y.encodeStateVector(this.doc))].some(([client, clock]) => clock > (theirs.get(client) ?? 0));
  }
  /// Everything the room lacks, which it confirms like any other edit.
  private sendMissing(vector: Uint8Array) {
    this.count++;
    const update = Y.encodeStateAsUpdate(this.doc, vector);
    this.sent.push({ count: this.count, update });
    this.say("edit", { epoch: this.epoch, update: encode(update), count: this.count });
  }

  private apply(update: Uint8Array, by?: string) {
    const agent = by && this.people.find((person) => person.seat === by && person.agent);
    if (agent) {
      // An agent holds no caret, so it is drawn where it last wrote.
      this.doc.once("afterTransaction", (transaction: Y.Transaction) => {
        if (this.form === "deck") {
          const slide = slideOf(this.doc, transaction.changed);
          if (slide) agent.state = { slide };
          return;
        }
        const text = [...transaction.changed.keys()].reverse().find((type) => type instanceof Y.Text && type._length > 0);
        if (!text) return;
        const at = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, text._length));
        agent.state = { cursor: { anchor: at, head: at } };
        this.drawPeople();
      });
    }
    Y.applyUpdate(this.doc, update, ROOM);
  }

  // ── who is here ──

  /// Shows the others something of this person: where the caret is, or what they are looking at.
  show(state: Rec) {
    this.shown = { ...this.shown, ...state };
    if (this.timers.presence) return;
    this.timers.presence = setTimeout(() => {
      this.timers.presence = undefined;
      const text = JSON.stringify(this.shown);
      if (this.state !== "in" || text === this.told) return;
      this.told = text;
      this.say("here", { state: this.shown });
    }, 60);
  }
  /// The same for the source field, whose caret is a place in its text. Null when it loses focus.
  showCaret(at: [number, number] | null) {
    if (this.form !== "source") return;
    const place = (index: number) => Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(this.doc.getText("source"), index));
    this.show({ cursor: at && { anchor: place(at[0]), head: place(at[1]) } });
  }
  /// Where the others are in the source field's text.
  carets(): { person: Present; from: number; to: number; head: number }[] {
    if (this.form !== "source") return [];
    const text = this.doc.getText("source");
    return this.people.flatMap((person) => {
      const cursor = cursorOf(person);
      if (!cursor) return [];
      try {
        const [anchor, head] = [cursor.anchor, cursor.head].map((at) => Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(at), this.doc));
        if (anchor?.type !== text || head?.type !== text) return [];
        return [{ person, from: Math.min(anchor.index, head.index), to: Math.max(anchor.index, head.index), head: head.index }];
      } catch { return []; }
    });
  }
  private setPeople(people: Present[]) {
    this.people = people.map((person) => (person.state?.cursor && !cursorOf(person) ? { ...person, state: { ...person.state, cursor: null } } : person));
    this.drawPeople();
    this.notify();
  }
  private drawPeople() {
    const states = this.awareness.states as Map<number, Rec>;
    const before = new Set([...this.numbers.values()]);
    for (const person of this.people) {
      const number = this.numbers.get(person.seat) ?? this.numbers.size + 1;
      this.numbers.set(person.seat, number);
      before.delete(number);
      states.set(number, { user: { name: nameOf(person), color: colorOf(person.user), seat: person.seat }, cursor: cursorOf(person) });
    }
    for (const number of before) states.delete(number);
    this.awareness.emit("change", [{ added: [], updated: [...states.keys()], removed: [...before] }, ROOM]);
  }
}
