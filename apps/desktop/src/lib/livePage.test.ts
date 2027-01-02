import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
// @ts-expect-error It ships no types.
import Socket from "ws";

vi.mock("@/lib/transport", () => ({ listen: vi.fn(async () => () => {}), invoke: vi.fn(), LOCAL: "local", qualify: (path: string) => path }));
import { LivePage, type LiveHost, type PageBase, type Unsent } from "./livePage";
import type { Line, Rec, Said, Seat } from "./liveSpaces";
import { pageVersion } from "../../../cloud/pageForm.mjs";
import { textOf } from "../../../cloud/itemText.mjs";
import { writePage } from "../../../cloud/pageFormat.mjs";
import { SharedDeck } from "./liveDeck";
// @ts-expect-error The service's own fixture, which has no types.
import { setup } from "../../../cloud/spacesFixture.mjs";

const quick = { pause: 30, longest: 120, linger: 150, agent: 200 };
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = (what: string, holds: () => unknown) => vi.waitFor(() => { if (!holds()) throw new Error(`Never happened: ${what}`); }, { timeout: 6000, interval: 10 });

/// A window's line to the real service, which can be cut and mended.
class Wire implements Line {
  private readonly seats = new Map<string, Seat>();
  private ws: InstanceType<typeof Socket> | null = null;
  private ready = false;
  /// How long a message takes to leave, as on a slow connection.
  delay = 0;
  constructor(private readonly url: string, private readonly person: { id: string; headers: Record<string, string> }, private readonly workspace: string) {}
  async connect() {
    const ws = new Socket(this.url, { headers: this.person.headers });
    this.ws = ws;
    await new Promise((resolve) => { ws.once("open", resolve); ws.on("error", resolve); });
    if (this.ws !== ws) return;
    ws.on("message", (bytes: unknown) => { const said = JSON.parse(String(bytes)) as Said & { to?: string }; if (this.ws === ws && said.to) this.seats.get(said.to)?.heard(said); });
    ws.send(JSON.stringify({ t: "hello", workspace: this.workspace, member: this.person.id, version: pageVersion }));
    this.ready = true;
    for (const seat of [...this.seats.values()]) seat.up();
  }
  cut() {
    this.ws?.close();
    this.ws = null;
    this.ready = false;
    for (const seat of [...this.seats.values()]) seat.down();
  }
  /// The network goes without the service hearing of it. Answers what ends the old connection.
  vanish() {
    const old = this.ws!;
    this.ws = null;
    this.cut();
    return () => old.terminate();
  }
  up() { return this.ready; }
  join(id: string, seat: Seat) { this.seats.set(id, seat); }
  part(id: string) { this.seats.delete(id); }
  say(message: Rec) {
    if (!this.ready) return;
    const ws = this.ws!;
    const text = JSON.stringify(message);
    if (this.delay) setTimeout(() => { if (ws.readyState === 1) ws.send(text); }, this.delay);
    else ws.send(text);
  }
}

async function room(body: string, timing: Record<string, number> = {}, kind = "page") {
  const f = await setup({ after: onTestFinished }, undefined, { ...quick, ...timing });
  const mia = await f.join("Mia");
  const { item } = await f.owner.ask("create", { kind, title: "Plan", body });
  const open = async (person: { id: string; ask(command: string, data: Rec): Promise<Rec> } & Rec, kept: Unsent | null = null, connected = true) => {
    const wire = new Wire(f.base.replace("http", "ws") + "/spaces/live", person as never, f.workspace);
    const seen = { title: "", markdown: "", unsent: null as Unsent | null, error: null as string | null, closed: "" };
    const now = (await f.owner.ask("read", { id: item.id })).item;
    const base: PageBase = kept ? { title: item.title, markdown: item.body, revision: item.revision } : { title: now.title, markdown: now.body, revision: now.revision };
    const page = new LivePage(item.id, wire, {
      changed(text, _base, unsent) { Object.assign(seen, text, { unsent }); },
      async catchUp(unsent, edits) {
        const { base: from, title, markdown, written, titleAt } = unsent;
        const answer = await person.ask("catchUp", { id: item.id, revision: from.revision, base: { title: from.title, body: from.markdown }, title, body: markdown, written, titleAt, now: Date.now(), ...edits }) as { item: { title: string; body: string; revision: number }; held?: number };
        if (answer.held !== undefined) return { held: answer.held };
        const saved = answer.item;
        return { title: saved.title, markdown: saved.body, revision: saved.revision };
      },
      failed(error) { seen.error = error; },
      closed(message) { seen.closed = message; },
    }, base, kept, textOf(kind));
    onTestFinished(() => page.close());
    if (connected) await wire.connect();
    page.open();
    if (connected) await until("in the room", () => page.online);
    return { page, wire, seen };
  };
  const saved = async () => (await f.owner.ask("read", { id: item.id })).item as { title: string; body: string; revision: number };
  return { f, mia, id: item.id as string, open, saved };
}
const settled = (...pages: LivePage[]) => until("everyone agrees", () => pages.every((page) => page.online && !page.unsent && page.text() === pages[0].text() && page.title() === pages[0].title()));
/// As though this window had been out of reach for a minute.
const longAway = (page: LivePage) => { (page as unknown as { downSince: number }).downSince = Date.now() - 60_000; };

afterEach(() => vi.restoreAllMocks());

describe("a page open in two windows", () => {
  it("carries typing, the title and a saved text both ways", async () => {
    const { f, mia, open, saved } = await room("One\n\nTwo\n\nThree");
    const [a, b] = [await open(f.owner), await open(mia)];
    a.page.setSource("One more\n\nTwo\n\nThree");
    b.page.setTitle("Roadmap");
    b.page.setSource("One\n\nTwo\n\nThree by Mia");
    expect(a.page.source).toBe("One more\n\nTwo\n\nThree");
    await until("both edits", () => a.page.text() === "One more\n\nTwo\n\nThree by Mia");
    await settled(a.page, b.page);
    await until("both told", () => a.seen.markdown === b.seen.markdown && a.seen.title === "Roadmap" && !a.seen.unsent);
    expect(await saved()).toMatchObject({ title: "Roadmap", body: "One more\n\nTwo\n\nThree by Mia" });
    expect(a.page.source).toBe("One more\n\nTwo\n\nThree by Mia");
  });

  it("keeps what is being typed in the source while others' words arrive", async () => {
    const { f, mia, open } = await room("One\n\nTwo");
    const [a, b] = [await open(f.owner), await open(mia)];
    b.page.setSource("One\n\nTwo by Mia");
    await until("sent", () => a.page.text() === "One\n\nTwo by Mia");
    a.page.setSource(a.page.source.replace("One", "One, and  "));
    expect(a.page.source).toContain("One, and  ");
    await settled(a.page, b.page);
    expect(b.page.text()).toContain("Two by Mia");
    expect(b.page.text()).toContain("One, and");
  });

  it("shows who is here, as whom, and where", async () => {
    const { f, mia, open, id } = await room("<b>Source</b> only");
    const [a, b] = [await open(f.owner), await open(mia)];
    expect(a.page.form).toBe("source");
    await until("Mia", () => a.page.people.length === 1);
    expect([a.page.you?.name, b.page.you?.name]).toEqual(["Olive", "Mia"]);
    b.page.showCaret([3, 9]);
    await until("her caret", () => a.page.carets().length === 1);
    expect(a.page.carets()[0]).toMatchObject({ from: 3, to: 9, head: 9, person: { name: "Mia" } });
    a.page.setSource(`>> ${a.page.source}`);
    expect(a.page.carets()[0]).toMatchObject({ from: 6, to: 12 });
    const { item } = await mia.ask("read", { id });
    await mia.ask("update", { id, revision: item.revision, body: `${item.body}\n\nFrom the agent`, agent: "Claude" });
    await until("the agent", () => a.page.people.some((person) => person.agent === "Claude"));
    await until("its words", () => a.page.text().includes("From the agent"));
    b.page.close();
    await until("gone", () => !a.page.people.some((person) => !person.agent));
  });

  it("goes on by letter after a short break", async () => {
    const { f, mia, open } = await room("A sentence here");
    const [a, b] = [await open(f.owner), await open(mia)];
    a.wire.cut();
    a.page.setSource("A long sentence here");
    b.page.setSource("A sentence here and there");
    a.page.setTitle("Mine");
    await a.wire.connect();
    await settled(a.page, b.page);
    expect(b.page.text()).toBe("A long sentence here and there");
    expect(b.page.title()).toBe("Mine");
  });

  it("keeps the latest of one paragraph after a long break, and both of two", async () => {
    const { f, mia, open } = await room("One\n\nTwo\n\nThree");
    const [a, b] = [await open(f.owner), await open(mia)];
    a.wire.cut();
    a.page.setSource("One offline\n\nTwo offline\n\nThree");
    await until("noted", () => a.seen.unsent?.markdown.includes("offline"));
    await pause(30);
    b.page.setSource("One\n\nTwo later\n\nThree later");
    await settled(b.page);
    longAway(a.page);
    await a.wire.connect();
    await settled(a.page, b.page);
    expect(a.page.text()).toBe("One offline\n\nTwo later\n\nThree later");
    expect(a.seen.unsent).toBeNull();
  });

  it("brings a draft kept from an earlier run of the app", async () => {
    const { f, mia, open } = await room("One\n\nTwo");
    const a = await open(f.owner);
    a.page.setSource("One\n\nTwo changed");
    await settled(a.page);
    const kept: Unsent = { title: "Plan", markdown: "One kept\n\nTwo", base: { title: "Plan", markdown: "One\n\nTwo", revision: 1 }, written: [["One kept", Date.now() - 5000]], titleAt: 0 };
    const b = await open(mia, kept);
    await settled(a.page, b.page);
    expect(a.page.text()).toBe("One kept\n\nTwo changed");
  });

  it("moves everyone to the source when someone writes what only it can hold, and back", async () => {
    const { f, mia, open, saved } = await room("One\n\nTwo");
    const [a, b] = [await open(f.owner), await open(mia)];
    a.page.setSource("One\n\n<b>Two</b>");
    await until("both in source", () => a.page.form === "source" && b.page.form === "source" && a.page.online && b.page.online);
    await settled(a.page, b.page);
    expect(b.page.text()).toBe("One\n\n<b>Two</b>");
    b.page.setSource("One\n\nTwo again");
    await until("both rich", () => a.page.form === "rich" && b.page.form === "rich");
    await settled(a.page, b.page);
    expect((await saved()).body).toBe("One\n\nTwo again");
  });

  it("sends its words another way when the room can't be reached", async () => {
    const { f, open, saved } = await room("One");
    const a = await open(f.owner, null, false);
    a.page.setSource("One offline");
    expect(await a.page.save()).toBe(true);
    expect((await saved()).body).toBe("One offline");
    expect(a.seen.unsent).toBeNull();
  });

  it("says when the page went to the trash, and keeps the words", async () => {
    const { f, mia, open, id } = await room("One");
    const a = await open(mia);
    const { item } = await f.owner.ask("read", { id });
    await f.owner.ask("trash", { id, revision: item.revision, trashed: true });
    await until("closed", () => a.seen.closed);
    a.page.setSource("One, unsent");
    await until("kept", () => a.seen.unsent?.markdown === "One, unsent");
  });

  it("loses nothing through cuts at any moment", async () => {
    const { f, mia, open, saved } = await room(Array.from({ length: 6 }, (_, i) => `Paragraph ${i}`).join("\n\n"));
    const sides = [await open(f.owner), await open(mia)];
    let seed = 7;
    const random = (below: number) => { seed = (seed * 16807) % 2147483647; return seed % below; };
    const words: string[] = [];
    for (let step = 0; step < 60; step++) {
      const side = sides[random(2)];
      const word = `w${step}x`;
      words.push(word);
      const lines = side.page.source.split("\n\n");
      const at = random(lines.length);
      lines[at] += ` ${word}`;
      side.page.setSource(lines.join("\n\n"));
      if (random(6) === 0) { side.wire.cut(); void side.wire.connect(); }
      await pause(random(40));
    }
    await settled(sides[0].page, sides[1].page);
    const text = sides[0].page.text();
    expect(words.filter((word) => !text.includes(word))).toEqual([]);
    expect(words.filter((word) => text.split(word).length > 2)).toEqual([]);
    expect((await saved()).body).toBe(text);
  });

  it("keeps the end of a sentence typed out of reach when someone else changes another paragraph", async () => {
    const { f, mia, open } = await room("One\n\nTwo");
    const a = await open(f.owner);
    const text = (length: number, end = "") => `One ${"x".repeat(length)}${end}\n\nTwo`;
    for (let i = 1; i <= 30; i++) { writePage(a.page.doc, "rich", text(i), "typed"); await pause(10); }
    a.wire.cut();
    writePage(a.page.doc, "rich", text(30, " END"), "typed");
    const b = await open(mia);
    await until("her copy has the start", () => b.page.text().includes("xx"));
    writePage(b.page.doc, "rich", b.page.text().replace("Two", "Two by Mia"), "typed");
    await settled(b.page);
    longAway(a.page);
    await a.wire.connect();
    await settled(a.page, b.page);
    expect(a.page.text()).toBe(`${text(30, " END")} by Mia`);
  });

  it("leaves out a paragraph someone else added and took back while this window was away", async () => {
    const { f, mia, open } = await room("One\n\nTwo");
    const [a, b] = [await open(f.owner), await open(mia)];
    writePage(b.page.doc, "rich", "One\n\nTwo\n\nAdded by Mia", "typed");
    await until("there", () => a.page.text().includes("Added by Mia"));
    writePage(a.page.doc, "rich", "One typed\n\nTwo\n\nAdded by Mia", "typed");
    a.wire.cut();
    writePage(a.page.doc, "rich", "One typed away\n\nTwo\n\nAdded by Mia", "typed");
    await pause(100);
    writePage(b.page.doc, "rich", b.page.text().replace("\n\nAdded by Mia", ""), "typed");
    await settled(b.page);
    longAway(a.page);
    await a.wire.connect();
    await settled(a.page, b.page);
    expect(a.page.text()).toBe("One typed away\n\nTwo");
  });

  it("counts a correction once when the page turns to its source meanwhile", async () => {
    const { f, mia, open } = await room("One", { pause: 1500, longest: 8000 });
    const [a, b] = [await open(f.owner), await open(mia)];
    a.wire.delay = 80;
    writePage(a.page.doc, "rich", "One teh quick", "typed");
    await until("there", () => b.page.text() === "One teh quick");
    b.page.setSource("One teh quick\n\n<b>html</b>");
    b.page.flush();
    writePage(a.page.doc, "rich", "One the quick brown", "typed");
    await until("both in source", () => [a.page, b.page].every((page) => page.form === "source" && page.online));
    await settled(a.page, b.page);
    expect(a.page.text()).toBe("One the quick brown\n\n<b>html</b>");
  });

  it("goes back in when the service let go of it, or has not noticed its old connection die", async () => {
    const silent = await room("One", { seat: 100, ping: 50 });
    const a = await silent.open(silent.f.owner);
    await pause(400);
    a.page.setSource("One typed after");
    await until("saved", () => a.page.online && !a.page.unsent);
    expect((await silent.saved()).body).toBe("One typed after");

    const half = await room("One", { ping: 3000, seat: 60_000 });
    const b = await half.open(half.f.owner);
    const end = b.wire.vanish();
    onTestFinished(end);
    await b.wire.connect();
    await until("back", () => b.page.online);
    expect(b.seen.error).toBeNull();
  });

  it("sends a page with a title longer than one may be", async () => {
    const { f, open, saved } = await room("One");
    const a = await open(f.owner);
    a.wire.cut();
    a.page.setTitle("t".repeat(300));
    a.page.setSource("One offline");
    longAway(a.page);
    await a.wire.connect();
    await settled(a.page);
    expect(await saved()).toMatchObject({ title: "t".repeat(240), body: "One offline" });
  });

  it("takes another window's caret only where it is a place", async () => {
    const { f, mia, open } = await room("One");
    const [a, b] = [await open(f.owner), await open(mia)];
    b.page.show({ cursor: {}, page: "here" });
    await until("her state", () => a.page.people[0]?.state?.page);
    expect(a.page.people[0].state!.cursor).toBeNull();
  });

  it("says a word once when the room had it and its answer was lost", async () => {
    const { f, open, saved } = await room("One\n\nTwo", { pause: 600, longest: 2000 });
    const a = await open(f.owner);
    writePage(a.page.doc, "rich", "One\n\nTwo\n\nHello wor", "typed");
    const b = await open(f.owner);
    await until("there", () => b.page.text().includes("Hello wor"));
    a.wire.cut();
    writePage(a.page.doc, "rich", "One\n\nTwo\n\nHello world", "typed");
    longAway(a.page);
    await a.wire.connect();
    await settled(a.page, b.page);
    expect((await saved()).body).toBe("One\n\nTwo\n\nHello world");
  });
});

describe("a page out of its room", () => {
  const dead: Line = { up: () => false, join() {}, part() {}, say() {} };
  const base = (markdown: string, revision = 1): PageBase => ({ title: "Plan", markdown, revision });
  const make = (from: PageBase, host: Partial<LiveHost> = {}, line = dead) => {
    const page = new LivePage("page", line, { changed() {}, catchUp: async () => { throw new Error("Out of reach"); }, failed() {}, closed() {}, ...host }, from, null);
    onTestFinished(() => { vi.useRealTimers(); page.close(); });
    return page;
  };

  it("keeps others' words around what is typed in the source during a call", async () => {
    let answer: ((page: PageBase) => void) | undefined;
    const page = make(base("One\n\nTwo"), { catchUp: () => new Promise((resolve) => { answer = resolve; }) });
    page.setSource("One mine\n\nTwo");
    void page.save();
    await until("sent", () => answer);
    page.setSource("One mine more\n\nTwo");
    answer!(base("One mine\n\nTwo by Mia", 3));
    await until("joined", () => page.text() === "One mine more\n\nTwo by Mia");
  });

  it("keeps every key when a tag is broken and made whole", async () => {
    const page = make(base("Intro <br> end"));
    page.setSource("Intro <br end");
    await pause(60);
    page.setSource("Intro <br> end");
    page.setSource("Intro <br> end, and more");
    page.flush();
    expect(page.source).toBe("Intro <br> end, and more");
    expect(page.text()).toBe(page.source);
  });

  it("holds others' words back while an input method is between letters", () => {
    const page = make(base("<b>One</b>\n\nTwo"));
    page.compose(true);
    page.setSource("<b>One</b> k\n\nTwo");
    page.doc.transact(() => page.doc.getText("source").insert(page.doc.getText("source").length, " by Mia"), "room");
    expect(page.source).toBe("<b>One</b> k\n\nTwo");
    page.setSource("<b>One</b> か\n\nTwo");
    page.compose(false);
    expect(page.source).toBe("<b>One</b> か\n\nTwo by Mia");
    expect(page.text()).toBe(page.source);
  });

  it("sends words another way however late they are typed", async () => {
    vi.useFakeTimers();
    const catchUp = vi.fn(async (unsent: Unsent) => base(unsent.markdown, 2));
    const page = make(base("One"), { catchUp });
    page.open();
    await vi.advanceTimersByTimeAsync(20_000);
    page.setSource("One, typed while reading");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(catchUp).toHaveBeenCalledOnce();
  });

  it("goes in again once a page in the trash is restored", async () => {
    vi.useFakeTimers();
    const said: Rec[] = [];
    let seat: Seat | undefined;
    const page = make(base("One"), {}, { up: () => true, join(_, joined) { seat = joined; }, part() {}, say: (message) => { said.push(message); } });
    const entries = () => said.filter(({ t }) => t === "enter").length;
    page.open();
    seat!.heard({ t: "closed", message: "In the trash", status: 404 } as Said);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(entries()).toBe(1);
    page.open();
    expect(entries()).toBe(2);
  });

  it("is published while someone types without a pause", async () => {
    vi.useFakeTimers();
    const changed = vi.fn();
    const page = make(base("One"), { changed });
    for (let i = 1; i <= 50; i++) { writePage(page.doc, "rich", `One ${"x".repeat(i)}`, "room"); await vi.advanceTimersByTimeAsync(200); }
    expect(changed.mock.calls.length).toBeGreaterThanOrEqual(4);
  });
});

describe("slides open in two windows", () => {
  const start = { name: "Pilot", slides: [{ id: "one", title: "Opening" }, { id: "two", title: "Results", items: ["First", "Second"] }] };
  type Text = { title: string; id: string; items?: string[]; subtitle?: string };
  const textOn = (page: LivePage) => JSON.parse(page.text()) as { name: string; slides: Text[] };
  /// What the canvas does: holds one field open, says each frame what it would make of the deck, and then saves it.
  const desk = (page: LivePage) => {
    let taken = 0;
    const shared = new SharedDeck(page, () => { taken++; });
    let selected: string | null = null;
    const canvas = { editingPath: null as string | null, select: (path: string) => { selected = path || null; }, reveal: (path: string) => { selected = path; return path; } };
    const root = Object.assign(new EventTarget(), { querySelector: (found: string) => (selected && found === "[data-canvas-selected]" ? { dataset: { opfPath: selected } } : null) });
    shared.attach({ canvas, root } as never);
    const field = Object.assign(new EventTarget(), { isConnected: true });
    /// An input method starting or ending a word in the open field.
    const compose = (type: "compositionstart" | "compositionend") => {
      const event = new Event(type);
      Object.defineProperty(event, "target", { value: field });
      root.dispatchEvent(event);
    };
    onTestFinished(() => shared.stop());
    const { session } = shared;
    const type = (path: string, value: string) => {
      canvas.editingPath = path;
      const deck = structuredClone(session.presentation) as Rec;
      const keys = path.split(".");
      (keys.slice(0, -1).reduce((at, key) => at[key] as Rec, deck))[keys.at(-1)!] = value;
      shared.drafted(deck);
    };
    const enter = (path: string, value: string) => { type(path, value); session.set(path, value); canvas.editingPath = null; shared.committed(); };
    const escape = () => { canvas.editingPath = null; shared.cancelled(); };
    return { shared, session, canvas, root, selected: () => selected, taken: () => taken, type, enter, escape, compose, field, title: (index: number) => session.get(`slides.${index}.title`) };
  };
  const two = async (deck: unknown = start) => {
    const made = await room(JSON.stringify(deck), {}, "slides");
    const [a, b] = [await made.open(made.f.owner), await made.open(made.mia)];
    return { ...made, a, b, left: desk(a.page), right: desk(b.page) };
  };

  it("shows letters before the field is left, and saves the deck and its name", async () => {
    const { a, b, left, right, saved } = await two();
    left.type("slides.0.title", "Opening now");
    await until("the letters", () => right.title(0) === "Opening now");
    expect(left.title(0)).toBe("Opening");
    left.enter("slides.0.title", "Opening now.");
    right.session.set("name", "Pilot two");
    await settled(a.page, b.page);
    await until("saved", async () => (await saved()).title === "Pilot two");
    expect(JSON.parse((await saved()).body)).toMatchObject({ name: "Pilot two", slides: [{ title: "Opening now." }, { title: "Results" }] });
    expect(a.page.title()).toBe("Pilot two");
  });

  it("holds others' edits while a word is being composed, and no longer once its field is gone", async () => {
    const { a, b, left, right } = await two();
    left.type("slides.1.title", "Results´");
    left.compose("compositionstart");
    right.enter("slides.0.title", "Opening now");
    await settled(a.page, b.page);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(left.title(0)).toBe("Opening");
    left.field.isConnected = false;
    left.escape();
    await until("the other title", () => left.title(0) === "Opening now");
  });

  it("keeps what is selected, wherever others move it", async () => {
    const { a, b, left, right } = await two();
    left.canvas.select("slides.1.title");
    right.session.applyPatch([{ op: "add", path: "/slides/0", value: { id: "zero", title: "Before" } }]);
    await until("the new slide", () => left.title(0) === "Before");
    expect(left.selected()).toBe("slides.2.title");
    right.session.applyPatch([{ op: "remove", path: "/slides/2" }]);
    await until("it to go", () => (left.session.presentation as typeof start).slides.length === 2);
    expect(left.selected()).toBeNull();
    await settled(a.page, b.page);
  });

  it("holds others' edits during a press and an upload", async () => {
    const { a, b, left, right } = await two();
    const press = (type: string, buttons: number) => left.root.dispatchEvent(Object.assign(new Event(type), { buttons }));
    press("pointerdown", 1);
    right.enter("slides.0.title", "Opening now");
    await settled(a.page, b.page);
    press("pointermove", 1);
    await pause(250);
    expect(left.title(0)).toBe("Opening");
    press("pointermove", 0);
    await until("the other title", () => left.title(0) === "Opening now");

    let done = (_: string) => {};
    const upload = left.shared.uploading(() => new Promise<string>((resolve) => { done = resolve; }));
    right.enter("slides.0.title", "Opening later");
    await settled(a.page, b.page);
    await pause(250);
    expect(left.title(0)).toBe("Opening now");
    done("url");
    expect(await upload).toBe("url");
    expect(left.title(0)).toBe("Opening now");
    await until("the later title", () => left.title(0) === "Opening later");
  });

  it("lets a broken deck be mended, and not be broken further", async () => {
    const broken = { ...start, slides: [...start.slides, { id: "one", title: 7 }] };
    const session = (await room(JSON.stringify(start), {}, "slides").then(async (made) => desk((await made.open(made.f.owner)).page))).session;
    session.restoreState({ presentation: broken }, { rejectInvalid: false });
    expect(session.validation.valid).toBe(false);
    session.set("slides.0.title", "Still written");
    expect(session.get("slides.0.title")).toBe("Still written");
    expect(() => session.set("slides.0.title", 9)).toThrow();
    session.applyPatch([{ op: "remove", path: "/slides/2" }]);
    expect(session.validation.valid).toBe(true);
    expect(() => session.set("slides.0.title", 9)).toThrow();
  });

  it("keeps an open field while slides move and change around it", async () => {
    const { a, b, left, right } = await two();
    left.type("slides.1.title", "Results so far");
    await until("the letters", () => right.title(1) === "Results so far");
    right.enter("slides.1.items.0", "First by Mia");
    await until("hers", () => left.session.get("slides.1.items.0") === "First by Mia");
    expect(left.title(1)).toBe("Results");
    right.session.applyPatch([{ op: "add", path: "/slides/0", value: { id: "zero", title: "Before" } }]);
    await until("the new slide", () => textOn(a.page).slides.length === 3);
    await pause(150);
    // Its place would move, and the editor drops a field whose place does.
    expect(left.session.get("slides.1.id")).toBe("two");
    left.enter("slides.1.title", "Results so far!");
    await until("caught up", () => left.session.get("slides.2.title") === "Results so far!");
    await settled(a.page, b.page);
    expect(textOn(b.page).slides.map(({ title }) => title)).toEqual(["Before", "Opening", "Results so far!"]);
    expect(textOn(b.page).slides[2].items).toEqual(["First by Mia", "Second"]);
  });

  it("keeps the letters of two people in one field", async () => {
    const { a, b, left, right } = await two();
    left.type("slides.0.title", "The Opening");
    right.type("slides.0.title", "Opening day");
    await until("both", () => textOn(a.page).slides[0].title === "The Opening day" && textOn(b.page).slides[0].title === "The Opening day");
    left.enter("slides.0.title", "The Opening!");
    right.enter("slides.0.title", "Opening day.");
    await settled(a.page, b.page);
    const { title } = textOn(a.page).slides[0];
    for (const part of ["The ", "Opening", "day", "!", "."]) expect(title).toContain(part);
    await until("shown", () => left.title(0) === title && right.title(0) === title);
  });

  it("keeps both slides two people add at the same moment", async () => {
    const { a, b, left, right } = await two();
    const add = (desk: typeof left, title: string) => desk.session.applyPatch([{ op: "add", path: "/slides/2", value: { id: "slide-3", title } }]);
    add(right, "Hers");
    await until("sent", () => textOn(a.page).slides.length === 3);
    // Before this editor shows hers, as its own new slide does.
    add(left, "Mine");
    left.type("slides.2.title", "Mine too");
    await settled(a.page, b.page);
    await until("both", () => textOn(b.page).slides.some(({ title }) => title === "Mine too"));
    expect(textOn(b.page).slides.map(({ title }) => title).sort()).toEqual(["Hers", "Mine too", "Opening", "Results"]);
    left.escape();
    await until("shown", () => (left.session.presentation as typeof start).slides.length === 4 && (right.session.presentation as typeof start).slides.length === 4);
    expect(textOn(a.page).slides.map(({ title }) => title).sort()).toEqual(["Hers", "Mine", "Opening", "Results"]);
  });

  for (const first of ["left", "right"] as const) it(`keeps typing in its own new slide when both add one and the ${first} is heard first`, async () => {
    const { a, b, left, right } = await two();
    a.wire.delay = first === "left" ? 20 : 60;
    b.wire.delay = first === "left" ? 60 : 20;
    const add = (desk: typeof left, title: string) => desk.session.applyPatch([{ op: "add", path: "/slides/2", value: { id: "slide-3", title } }]);
    add(left, "Mine");
    add(right, "Hers");
    for (const typed of ["Mine t", "Mine to", "Mine too"]) { left.type("slides.2.title", typed); await pause(90); }
    left.enter("slides.2.title", "Mine too.");
    await settled(a.page, b.page);
    await until("shown", () => left.shared.deck.slides.length === 4 && right.shared.deck.slides.length === 4);
    expect(textOn(b.page).slides.slice(2).map(({ title }) => title).sort()).toEqual(["Hers", "Mine too."]);
    // Each editor still finds its own slide by the id it gave it, and both tell others the same one.
    const named = (desk: typeof left) => (desk.session.presentation as typeof start).slides.find(({ id }) => id === "slide-3")?.title;
    expect([named(left), named(right)]).toEqual(["Mine too.", "Hers"]);
    for (const desk of [left, right]) expect(desk.shared.deck.slides.map(({ id }) => id)).toEqual(textOn(a.page).slides.map(({ id }) => id));
  });

  it("gives what is added after something deleted or taken back its own id", async () => {
    const { a, b, left, right } = await two();
    const add = (title: string) => left.session.applyPatch([{ op: "add", path: "/slides/2", value: { id: "slide-3", title, blocks: [{ id: "block-1", text: title }], shapes: [{ id: "line", connector: { from: "block-1", to: "block-1" } }] } }]);
    add("First");
    left.session.undo();
    add("Second");
    left.session.applyPatch([{ op: "remove", path: "/slides/2" }]);
    add("Third");
    await settled(a.page, b.page);
    left.session.undo();
    left.session.undo();
    await settled(a.page, b.page);
    await until("shown", () => right.title(2) === "Second");
    left.session.redo();
    left.session.redo();
    left.enter("slides.2.blocks.0.text", "Third, written");
    await settled(a.page, b.page);
    const [, , last] = JSON.parse(b.page.text()).slides;
    expect(last).toMatchObject({ title: "Third", blocks: [{ text: "Third, written" }] });
    expect(last.shapes[0].connector).toEqual({ from: last.blocks[0].id, to: last.blocks[0].id });
  });

  describe("typing in a block", () => {
    const blocks = ["First", "Second", "Third"].map((text, at) => ({ id: "abc"[at], text }));
    const deck = { name: "Pilot", slides: [{ id: "one", title: "Opening", blocks }, { id: "two", title: "Two", blocks: [{ id: "q", text: "Q" }] }] };
    type Block = (typeof blocks)[number];
    for (const [what, patch] of Object.entries({
      "grouped with another": ([a, b, c]: Block[]) => [{ op: "replace", path: "/slides/0/blocks", value: [{ id: "g", blocks: [a, b] }, c] }],
      "moved to another slide": ([a]: Block[]) => [{ op: "remove", path: "/slides/0/blocks/0" }, { op: "add", path: "/slides/1/blocks/0", value: a }],
      "put beside another by region": ([a, b, c]: Block[]) => [{ op: "remove", path: "/slides/0/blocks" }, { op: "add", path: "/slides/0/start", value: a }, { op: "add", path: "/slides/0/end", value: { id: "g", blocks: [b, c] } }],
    })) it(`goes on while it is ${what}`, async () => {
      const made = await two(deck);
      made.left.type("slides.0.blocks.0.text", "First w");
      await until("the letters", () => made.right.session.get("slides.0.blocks.0.text") === "First w");
      made.right.session.applyPatch(patch(made.right.session.get("slides.0.blocks") as Block[]) as never);
      await settled(made.a.page, made.b.page);
      for (const more of ["First wo", "First wor", "First word"]) { made.left.type("slides.0.blocks.0.text", more); await pause(60); }
      made.left.enter("slides.0.blocks.0.text", "First words.");
      await settled(made.a.page, made.b.page);
      await until("shown", () => JSON.stringify(made.left.shared.deck) === made.b.page.text());
      expect(made.b.page.text().match(/First[^"]*/g)).toEqual(["First words."]);
    });
  });

  it("holds others' edits during a drag of the browser's own, and says when it shows them", async () => {
    const { a, b, left, right } = await two();
    left.root.dispatchEvent(Object.assign(new Event("pointerdown"), { buttons: 1 }));
    left.root.dispatchEvent(new Event("dragstart"));
    left.root.dispatchEvent(Object.assign(new Event("pointercancel"), { buttons: 0 }));
    const shown = left.taken();
    right.session.applyPatch([{ op: "add", path: "/slides/0", value: { id: "zero", title: "Before" } }]);
    await settled(a.page, b.page);
    await pause(250);
    expect([left.title(0), left.taken()]).toEqual(["Opening", shown]);
    left.root.dispatchEvent(new Event("dragend"));
    await until("the new slide", () => left.title(0) === "Before");
    expect(left.taken()).toBe(shown + 1);
  });

  it("keeps what others wrote in something after its move is taken back", async () => {
    const { a, b, left, right } = await two({ name: "Pilot", slides: [
      { id: "one", title: "Opening", blocks: [{ id: "a", text: "First" }, { id: "b", text: "Second" }, { id: "c", text: "Third" }] },
      { id: "two", title: "Two", start: { id: "p", text: "Left" }, end: { id: "q", text: "Right" } }] });
    const [first, second, third] = left.session.get("slides.0.blocks") as Rec[];
    left.session.applyPatch([{ op: "replace", path: "/slides/0/blocks", value: [{ id: "g", blocks: [first, second] }, third] }]);
    const { start, end, ...slide } = left.session.get("slides.1") as Rec;
    left.session.applyPatch([{ op: "replace", path: "/slides/1", value: { ...slide, blocks: [start, end] } }]);
    await settled(a.page, b.page);
    await until("both moves", () => !!right.session.get("slides.1.blocks"));
    right.enter("slides.0.blocks.0.blocks.1.text", "Second, hers");
    right.enter("slides.1.blocks.0.text", "Left, hers");
    await settled(a.page, b.page);
    left.session.undo();
    left.session.undo();
    await settled(a.page, b.page);
    const words = ["First", "Second, hers", "Third"];
    expect(textOn(b.page).slides).toMatchObject([{ blocks: words.map((text) => ({ text })) }, { start: { id: "p", text: "Left, hers" }, end: { id: "q" } }]);
    expect(left.session.canUndo).toBe(false);
    left.session.redo();
    left.session.redo();
    await settled(a.page, b.page);
    expect(textOn(b.page).slides).toMatchObject([{ blocks: [{ blocks: words.slice(0, 2).map((text) => ({ text })) }, { text: "Third" }] }, { blocks: [{ text: "Left, hers" }, { text: "Right" }] }]);
  });

  it("takes back and redoes what was done here alone", async () => {
    const { a, b, left, right } = await two();
    expect(left.session.canUndo).toBe(false);
    left.type("slides.0.title", "Ope");
    await pause(100);
    left.enter("slides.0.title", "Mine");
    left.session.applyPatch([{ op: "remove", path: "/slides/1" }]);
    right.enter("slides.0.subtitle", "Hers");
    await until("hers", () => left.session.get("slides.0.subtitle") === "Hers");
    expect(right.session.snapshot()).toMatchObject({ canUndo: true, undoDepth: 1 });
    left.session.undo();
    expect(left.session.get("slides.1.title")).toBe("Results");
    left.session.undo();
    expect([left.title(0), left.session.get("slides.0.subtitle"), left.session.canUndo]).toEqual(["Opening", "Hers", false]);
    left.session.redo();
    await settled(a.page, b.page);
    await until("redone", () => right.title(0) === "Mine" && right.session.get("slides.1.title") === "Results");
  });

  it("leaves nothing of an edit that was dropped", async () => {
    const { a, b, left, right } = await two();
    left.type("slides.0.title", "Never mind");
    await until("the letters", () => right.title(0) === "Never mind");
    right.enter("slides.1.title", "Hers");
    left.escape();
    await until("gone", () => right.title(0) === "Opening" && left.title(1) === "Hers");
    await settled(a.page, b.page);
    expect([left.session.canUndo, left.session.canRedo]).toEqual([false, false]);
  });

  it("joins both sides after a long break, the latest staying where they clash", async () => {
    const { a, b, left, right } = await two();
    a.wire.cut();
    left.enter("slides.0.title", "Offline");
    left.enter("slides.1.items.0", "First offline");
    await until("noted", () => a.seen.unsent?.markdown.includes("First offline"));
    await pause(5);
    right.enter("slides.0.title", "Later");
    await until("saved", () => !b.page.unsent);
    longAway(a.page);
    await a.wire.connect();
    await settled(a.page, b.page);
    expect(textOn(a.page).slides).toMatchObject([{ title: "Later" }, { title: "Results", items: ["First offline", "Second"] }]);
    await until("shown", () => left.title(0) === "Later");
  });

  it("goes back to an older version in every open window", async () => {
    const { f, id, a, b, left, right } = await two();
    const first = (await f.owner.ask("read", { id })).item as { revision: number };
    left.enter("slides.0.title", "Changed");
    await settled(a.page, b.page);
    const now = (await f.owner.ask("read", { id })).item as { revision: number };
    await f.owner.ask("restore", { id, revision: now.revision, version: first.revision });
    await until("back", () => left.title(0) === "Opening" && right.title(0) === "Opening");
    await settled(a.page, b.page);
  });

  it("shows an agent on the slide it changed, under its own name", async () => {
    const { mia, id, a, left } = await two();
    const { item } = await mia.ask("read", { id });
    const deck = JSON.parse(item.body as string) as typeof start;
    deck.slides[1].title = "From the agent";
    await mia.ask("update", { id, revision: item.revision, body: JSON.stringify(deck), agent: "Claude" });
    await until("its words", () => left.title(1) === "From the agent");
    expect(a.page.people.find((person) => person.agent)).toMatchObject({ agent: "Claude", name: "Mia", state: { slide: "two" } });
  });
});
