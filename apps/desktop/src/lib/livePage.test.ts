import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
// @ts-expect-error It ships no types.
import Socket from "ws";

vi.mock("@/lib/transport", () => ({ listen: vi.fn(async () => () => {}), invoke: vi.fn(), LOCAL: "local", qualify: (path: string) => path }));
import { LivePage, type LiveHost, type PageBase, type Unsent } from "./livePage";
import type { Line, Rec, Said, Seat } from "./liveSpaces";
import { pageVersion } from "../../../cloud/pageForm.mjs";
import { writePage } from "../../../cloud/pageFormat.mjs";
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

async function room(body: string, timing: Record<string, number> = {}) {
  const f = await setup({ after: onTestFinished }, undefined, { ...quick, ...timing });
  const mia = await f.join("Mia");
  const { item } = await f.owner.ask("create", { kind: "page", title: "Plan", body });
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
    }, base, kept);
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
