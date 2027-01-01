import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { colorOf, nameOf, type Line, type Present, type Rec, type Said } from "@/lib/liveSpaces";
import { mergeLatest, mergeTyped, noteWritten, pick, type Written } from "@/lib/mergeDocument";
import { formOf, readPage, writePage, writeText, type PageForm } from "../../../cloud/pageFormat.mjs";

export type PageText = { title: string; markdown: string };
/// A text the service is known to have, and the version it is.
export type PageBase = PageText & { revision: number };
/// What was typed here and not yet confirmed, with when each paragraph was.
export type Unsent = PageText & { base: PageBase; written: [string, number][]; titleAt: number };
export type LiveHost = {
  /// The page as it stands. `unsent` is there while something of it is only here.
  changed(page: PageText, base: PageBase, unsent: Unsent | null): void;
  /// Sends what was typed out of reach, for the service to settle against what others wrote meanwhile.
  catchUp(unsent: Unsent): Promise<PageBase>;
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
/// A break longer than this is settled by paragraph, the latest staying, rather than letter by letter.
const BRIEF = 10_000;

const encode = (bytes: Uint8Array) => { let text = ""; for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(text); };
const decode = (text: string) => Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0));

/// A text as a document of this form spells it.
function respell(markdown: string, form: PageForm) {
  if (form === "source" || formOf(markdown) !== form) return markdown;
  const doc = new Y.Doc();
  writePage(doc, form, markdown);
  const text = readPage(doc, form);
  doc.destroy();
  return text;
}

/// One open page of a workspace: the document everyone shares, and what of it is still only here. Editors
/// bind to `doc`, which is another one after each `generation`.
export class LivePage {
  doc!: Y.Doc;
  form!: PageForm;
  awareness!: Awareness;
  generation = 0;
  /// Rises with anything a view may draw.
  version = 0;
  people: Present[] = [];
  /// This window, once the room has said who it is.
  you: Omit<Present, "state"> | null = null;
  /// The source field's text. Kept as typed, since the rich form would respell it under the caret.
  source = "";
  readonly seat = crypto.randomUUID();
  private epoch: string | null = null;
  private respelled = { text: "", as: "" };
  private base: PageBase;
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
  private shown: Rec = {};
  private told = "";
  private readonly numbers = new Map<string, number>();
  private timers: Partial<Record<"publish" | "source" | "presence" | "offline" | "retry" | "rest", ReturnType<typeof setTimeout>>> = {};
  private readonly listeners = new Set<() => void>();

  constructor(private readonly id: string, private readonly line: Line, private readonly host: LiveHost, base: PageBase, kept: Unsent | null) {
    this.base = kept?.base ?? base;
    this.last = kept ?? base;
    if (kept) { this.written = new Map(kept.written); this.titleAt = kept.titleAt; this.count = 1; this.downSince = 0; }
    this.begin(formOf(this.last.markdown), this.last);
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

  /// Takes up a new document, made from a text or sent by the room.
  private begin(form: PageForm, page: PageText, doc?: Y.Doc) {
    this.awareness?.destroy();
    this.doc?.destroy();
    this.form = form;
    this.doc = doc ?? new Y.Doc();
    if (!doc) this.fill(page);
    this.respelled = { text: readPage(this.doc, form), as: page.markdown };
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
    if (here) {
      this.count++;
      if (this.state === "in") this.say("edit", { epoch: this.epoch, update: encode(update), count: this.count });
    }
    // The source field has to hold others' words before its next key, or that key would take them out.
    if (!here && this.form === "source" && this.unwritten === null) { this.follow(); this.notify(); }
    // The title is drawn from what this publishes, and a field that lags its own keys loses the caret.
    if (this.title() !== this.last.title) {
      if (here) this.titleAt = Date.now();
      this.last = { ...this.last, title: this.title() };
      this.publish(false);
    }
    this.after("publish", this.last.markdown.length > 20_000 ? 600 : 250, () => this.publish());
  }

  private publish(read = true) {
    if (read) {
      clearTimeout(this.timers.publish);
      this.timers.publish = undefined;
      const markdown = this.unwritten ?? this.text();
      if (this.unsent) noteWritten(this.written, this.last.markdown, markdown, Date.now());
      this.last = { title: this.title(), markdown };
      if (!this.unsent) this.settled();
      if (this.unwritten === null) this.follow();
    }
    this.host.changed(this.last, this.base, this.unsentNow());
    this.notify();
  }
  private settled() {
    this.base = { ...this.last, revision: this.base.revision };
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
    if (this.form === "source" && formOf(text) === "source") {
      this.doc.transact(() => writeText(this.doc.getText("source"), text), TYPED);
      this.seen = text;
      return this.notify();
    }
    this.unwritten = text;
    this.after("source", Math.min(900, 250 + text.length / 100), () => this.writeSource());
    this.notify();
  }
  private writeSource() {
    let text = this.unwritten;
    if (text === null) return;
    clearTimeout(this.timers.source);
    this.unwritten = null;
    const now = this.text();
    if (now !== this.seen) this.source = text = this.around(this.seen, text, now);
    if (formOf(text) === this.form) {
      writePage(this.doc, this.form, text, TYPED);
      this.seen = this.text();
      this.publish();
      return;
    }
    // This text needs a document of the other form, so the room is asked for one once it has the words.
    this.count++;
    const title = this.title();
    noteWritten(this.written, this.last.markdown, text, Date.now());
    this.last = { title, markdown: text };
    this.epoch = null;
    this.state = "away";
    this.begin(formOf(text), this.last);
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
    return mergeTyped(from, mine, theirs) ?? mergeLatest(from, mine, theirs, { mine: noteWritten(new Map(), from, mine, Date.now()), theirs: new Map() });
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
      this.opened = false;
      this.say("leave", {});
      this.line.part(this.seat);
      this.state = "away";
      this.downSince = Date.now();
      clearTimeout(this.timers.offline);
      clearTimeout(this.timers.retry);
      this.you = null;
      this.setPeople([]);
    });
  }

  close() {
    this.writeSource();
    if (this.timers.publish) this.publish();
    if (this.opened) { this.say("leave", {}); this.line.part(this.seat); }
    this.opened = false;
    this.state = "away";
    for (const timer of Object.values(this.timers)) clearTimeout(timer);
    this.timers = {};
    this.awareness.destroy();
    this.doc.destroy();
  }

  /// Hands over every key, and waits a while for the service to confirm them.
  async save(patience = 12_000) {
    this.writeSource();
    if (this.timers.publish) this.publish();
    this.enter();
    const until = Date.now() + patience;
    while (this.unsent && Date.now() < until && this.opened && this.state !== "away") await new Promise((resolve) => setTimeout(resolve, 50));
    if (this.unsent && this.state === "away") await this.catchUp();
    return !this.unsent;
  }

  /// A text read from the service some other way, for while the room can't be reached.
  refreshed(page: PageBase) {
    if (this.state !== "away" || this.unsent || page.revision <= this.base.revision) return;
    this.base = this.last = page;
    this.epoch = null;
    this.begin(formOf(page.markdown), page);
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
    this.state = "away";
    this.downSince ??= Date.now();
    this.you = null;
    this.setPeople([]);
    if (reason) this.host.failed(reason);
    this.noteOffline();
  }
  private noteOffline() {
    this.after("offline", 4000, () => { if (this.state !== "in") this.host.failed(OUT_OF_REACH); });
    this.after("retry", BRIEF + 2000, () => void this.catchUp());
  }

  /// The way round a room that can't be reached: the whole text, joined with the others' by the service.
  private catchUp() { return this.catching ??= this.sendWhole().finally(() => { this.catching = undefined; }); }
  private async sendWhole() {
    this.writeSource();
    const unsent = this.unsentNow();
    if (!unsent || this.state !== "away") return;
    this.retrying = true;
    const count = this.count;
    try {
      const saved = await this.host.catchUp(unsent);
      const title = this.title();
      const markdown = this.text();
      const typed = this.count !== count;
      this.confirmed = count;
      this.base = saved;
      this.epoch = null;
      const next = typed ? this.join(unsent, { title, markdown }, saved) : saved;
      this.written = typed ? noteWritten(new Map(), saved.markdown, next.markdown, Date.now()) : new Map();
      this.last = next;
      this.begin(formOf(next.markdown), next);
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
    if (this.opened && this.state === "away") this.after("retry", 15_000, () => { this.enter(); void this.catchUp(); });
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
        this.base = { ...this.base, revision: message.revision };
        this.host.failed(null);
        // Nothing read since the last key would pass for the saved text.
        if (!this.timers.publish) this.publish();
        return;
      case "unsaved": return this.host.failed(message.message ?? OUT_OF_REACH);
      case "reset":
        this.state = "away";
        this.epoch = null;
        this.downSince = null;
        return this.enter();
      case "closed":
      case "refused": {
        this.state = "away";
        this.setPeople([]);
        if (message.t === "closed" || message.status === 404 || message.status === 409) return this.host.closed(message.message);
        this.host.failed(message.message, message.status);
        this.after("retry", 15_000, () => this.enter());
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
      if (this.unsent) this.sendMissing(decode(room.vector));
    } else {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, state, ROOM);
      const spelled = readPage(doc, room.form);
      const theirs = { title: String(doc.getMap("meta").get("title") ?? ""), markdown: spelled === respell(this.base.markdown, room.form) ? this.base.markdown : spelled };
      const mine = { title: this.title(), markdown: this.text() };
      const next = this.unsent ? this.join(this.base, mine, theirs) : theirs;
      if (this.unsent && formOf(next.markdown) !== room.form) {
        // The room answers with a reset, once its document has the form this text needs.
        doc.destroy();
        return this.say("turn", { epoch: room.epoch, before: spelled, after: next.markdown });
      }
      const unsent = this.unsent;
      this.epoch = room.epoch;
      this.begin(room.form, theirs, doc);
      this.base = { ...theirs, revision: room.revision };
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
  /// Everything the room lacks, which it confirms like any other edit.
  private sendMissing(vector: Uint8Array) {
    this.count++;
    this.say("edit", { epoch: this.epoch, update: encode(Y.encodeStateAsUpdate(this.doc, vector)), count: this.count });
  }

  private apply(update: Uint8Array, by?: string) {
    const agent = by && this.people.find((person) => person.seat === by && person.agent);
    if (agent) {
      // An agent holds no caret, so it is drawn where it last wrote.
      this.doc.once("afterTransaction", (transaction: Y.Transaction) => {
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
      const cursor = person.state?.cursor as { anchor: unknown; head: unknown } | null | undefined;
      if (!cursor) return [];
      try {
        const [anchor, head] = [cursor.anchor, cursor.head].map((at) => Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(at), this.doc));
        if (anchor?.type !== text || head?.type !== text) return [];
        return [{ person, from: Math.min(anchor.index, head.index), to: Math.max(anchor.index, head.index), head: head.index }];
      } catch { return []; }
    });
  }
  private setPeople(people: Present[]) {
    this.people = people;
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
      states.set(number, { user: { name: nameOf(person), color: colorOf(person.user), seat: person.seat }, cursor: person.state?.cursor ?? null });
    }
    for (const number of before) states.delete(number);
    this.awareness.emit("change", [{ added: [], updated: [...states.keys()], removed: [...before] }, ROOM]);
  }
}
