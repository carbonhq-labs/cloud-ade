import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke, listen } from "@/lib/transport";
import { DraftReplies, revisionOf } from "@/demo/canvasSdk/draftReplies";
import { CanvasSaveState, type CanvasSaveRequest } from "./canvasSave";
import { CanvasSaveClient } from "./canvasSaveClient";
import { applyDocumentPatch, documentPatch, DraftText } from "./canvasDraft";
import { canvasContent, newLayer, readDocument, type Document, type Layer } from "./document";
import { mergeDraft } from "./draftMerge";
import { openDocument } from "./openable";
import { reuseUnchanged } from "./reuseUnchanged";
import { CanvasSession, releaseParkedCanvases } from "./useCanvasDocument";

vi.mock("@/lib/transport", async (original) => ({ ...(await original<typeof import("@/lib/transport")>()), invoke: vi.fn(), listen: vi.fn() }));
vi.mock("@/lib/servers", () => ({ watchDocs: vi.fn().mockResolvedValue(undefined) }));

/** The save worker's own code behind the messages it gets, so what crosses is a copy as in the app. */
class SaveWorker {
  static live = 0;
  onmessage?: (event: { data: unknown }) => void;
  state = new CanvasSaveState();
  queue = Promise.resolve();
  terminated = false;
  constructor() {
    SaveWorker.live++;
  }
  postMessage(message: { id: number; request: CanvasSaveRequest }) {
    const { id, request } = structuredClone(message);
    this.queue = this.queue.then(async () => {
      let data: object;
      try {
        data = { id, result: structuredClone(await this.state.request(request)) };
      } catch (error) {
        data = { id, error: String(error) };
      }
      if (!this.terminated) this.onmessage?.({ data });
    });
  }
  terminate() {
    if (!this.terminated) SaveWorker.live--;
    this.terminated = true;
  }
}

const file = { project: "/studio", folder: "", name: "steps" };
const layer = (id: string, parent: string | null = null, x = 0): Layer => ({
  ...newLayer(parent ? "Text" : "Frame", "page-1", parent, x, 0), id, name: id, effects: [],
});
const start: Document = {
  version: 1,
  pages: [{ id: "page-1", name: "Page 1", background: "#fff" }],
  tokens: [],
  elements: [layer("home"), layer("title", "home"), layer("cart", null, 500), layer("price", "cart"), layer("note", null, 900)],
};
const set = (id: string, change: Partial<Layer>) => (d: Document): Document => ({
  ...d,
  elements: d.elements.map((l) => (l.id === id ? { ...l, ...change } : l)),
});

/** A server holding one canvas and one draft over it, answering as `canvas_commands.rs` does. */
let disk: string;
let draft: { base: string; content: string } | null;
let replies: DraftReplies;
let reads: { sent: "whole" | "steps" | "none"; canvas: boolean; bytes: number }[];
/** Changes one reply on its way, or holds it back. */
let onReply: ((reply: Record<string, unknown>) => unknown) | undefined;

const rebase = () => {
  if (!draft || draft.base === disk) return;
  const [base, mine, saved] = [draft.base, draft.content, disk].map((raw) => readDocument(raw));
  draft = { base: disk, content: canvasContent(mergeDraft(base, mine, saved)) };
};
/** One command of the agent's. */
const drafts = (apply: (d: Document) => Document) => {
  rebase();
  draft = { base: disk, content: canvasContent(apply(readDocument(draft?.content ?? disk))) };
};
/** `preview save`. */
const saves = () => {
  rebase();
  disk = draft?.content ?? disk;
  draft = null;
};
const content = () => draft?.content ?? null;
const board = (session: CanvasSession) => session.get().preview ?? session.get().doc!;
const text = (doc: Document) => canvasContent(doc);
const opened = async () => {
  const session = new CanvasSession(file);
  await session.load();
  return session;
};

beforeEach(() => {
  disk = canvasContent(start);
  draft = null;
  replies = new DraftReplies();
  reads = [];
  onReply = undefined;
  vi.stubGlobal("Worker", SaveWorker);
  vi.mocked(listen).mockResolvedValue(() => {});
  vi.mocked(invoke).mockReset().mockImplementation(async (command, args = {}) => {
    if (command === "save_canvas_document") {
      if (args.previous !== disk) throw Error("Canvas changed on disk");
      return void (disk = String(args.content));
    }
    if (command !== "read_canvas_document") throw Error("Unexpected command");
    rebase();
    const unchanged = args.known === (await revisionOf(disk));
    const over = draft && { ...(await replies.reply(disk, draft.content, args)), owner: "agent", merges: true };
    const reply: Record<string, unknown> = { ...(unchanged ? { unchanged } : { content: disk }), ...over };
    reads.push({ sent: reply.steps ? "steps" : reply.preview ? "whole" : "none", canvas: !unchanged, bytes: JSON.stringify(reply).length });
    return (await onReply?.(reply)) ?? reply;
  });
});
afterEach(() => {
  releaseParkedCanvases();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(["worker", "no worker"])("a draft sent step by step, with %s", (kind) => {
  beforeEach(() => {
    if (kind === "no worker") vi.stubGlobal("Worker", undefined);
  });

  it("sends each step alone, and never the canvas again", async () => {
    const session = await opened();
    reads = [];
    for (const [i, id] of ["title", "price", "title"].entries()) {
      drafts(set(id, { text: `Step ${i} — ☕🍵` }));
      await session.load(true);
      expect(text(board(session))).toBe(draft!.content);
    }
    expect(reads.map((read) => [read.sent, read.canvas])).toEqual(Array(3).fill(["steps", false]));
    expect(session.get()).toMatchObject({ error: "", merges: true, previewOwner: "agent" });
  });

  it("keeps the objects of every layer a step leaves alone", async () => {
    const session = await opened();
    drafts(set("title", { text: "One" }));
    await session.load(true);
    const [doc, before] = [session.get().doc!, board(session)];
    expect(before.elements.filter((l, i) => l !== doc.elements[i]).map((l) => l.id)).toEqual(["title"]);
    expect(before.pages).toBe(doc.pages);
    drafts((d) => ({ ...set("price", { text: "Two" })(d), elements: [layer("first"), ...set("price", { text: "Two" })(d).elements] }));
    await session.load(true);
    const now = board(session);
    const old = new Set<object>(before.elements);
    expect(now.elements.filter((l) => !old.has(l)).map((l) => l.id)).toEqual(["first", "price"]);
    expect(now.elements[1].style).toBe(before.elements[0].style);
    expect(session.get().doc).toBe(doc);
  });

  it("sends nothing of a draft that has not changed, as when the window is focused", async () => {
    const session = await opened();
    drafts(set("title", { text: "One" }));
    await session.load(true);
    const shown = session.get();
    reads = [];
    await session.load(true);
    expect(session.get()).toBe(shown);
    expect(reads).toHaveLength(1);
    expect(reads[0].bytes).toBeLessThan(400);
  });

  it("catches up on steps it never read", async () => {
    const session = await opened();
    drafts(set("title", { text: "One" }));
    await session.load(true);
    for (const x of [1, 2, 3]) {
      drafts(set("price", { x }));
      await replies.reply(disk, draft!.content, {});
    }
    reads = [];
    await session.load(true);
    expect(reads.map((read) => read.sent)).toEqual(["steps"]);
    expect(text(board(session))).toBe(draft!.content);
  });

  it("asks for the whole draft where a step arrives twice, late, damaged or not at all", async () => {
    const session = await opened();
    drafts(set("title", { text: "One" }));
    await session.load(true);
    let kept: unknown;
    drafts(set("title", { text: "Two" }));
    onReply = (reply) => void (kept ??= structuredClone(reply));
    await session.load(true);
    const wrong: [string, (reply: Record<string, unknown>) => unknown][] = [
      ["the last step again", () => structuredClone(kept)],
      ["a step from a version never seen", (reply) => ({ ...reply, steps: { ...(reply.steps as object), from: "0".repeat(64) } })],
      ["a step that makes something else", (reply) => ({ ...reply, steps: { ...(reply.steps as object), patches: '[[[0,0," "]]]' } })],
      ["a step past the end", (reply) => ({ ...reply, steps: { ...(reply.steps as object), patches: "[[[99999999,1,\"\"]]]" } })],
      ["a step cut short", (reply) => ({ ...reply, steps: { ...(reply.steps as object), patches: "[[[0,1" } })],
    ];
    for (const [i, [name, spoil]] of wrong.entries()) {
      drafts(set("title", { text: `Wrong ${i}` }));
      const shown: string[] = [];
      const off = session.subscribe(() => shown.push(text(board(session))));
      onReply = (reply) => (reply.steps ? spoil(reply) : reply);
      reads = [];
      await session.load(true);
      expect(reads.map((read) => read.sent), name).toEqual(["steps", "whole"]);
      expect(new Set(shown), name).toEqual(new Set([draft!.content]));
      onReply = undefined;
      drafts(set("price", { text: `Right ${i}` }));
      reads = [];
      await session.load(true);
      expect(reads.map((read) => read.sent), name).toEqual(["steps"]);
      expect(text(board(session)), name).toBe(draft!.content);
      off();
    }
  });

  it("is sent against the saved canvas by a server that forgot its steps", async () => {
    const session = await opened();
    drafts(set("title", { text: "One" }));
    await session.load(true);
    replies.forget();
    drafts(set("price", { text: "Two" }));
    reads = [];
    await session.load(true);
    expect(reads.map((read) => read.sent)).toEqual(["steps"]);
    expect(text(board(session))).toBe(draft!.content);
  });

  it("follows a saved canvas that moved under the draft", async () => {
    const session = await opened();
    drafts(set("title", { text: "One" }));
    await session.load(true);
    disk = canvasContent(set("note", { x: 77 })(readDocument(disk)));
    reads = [];
    await session.load(true);
    expect(reads.map((read) => [read.sent, read.canvas])).toEqual([["steps", true]]);
    expect(text(board(session))).toBe(draft!.content);
    const shown = session.get();
    reads = [];
    onReply = (reply) => void expect(reply.steps).toMatchObject({ patches: "[]" });
    await session.load(true);
    onReply = undefined;
    expect(session.get()).toBe(shown);
    drafts(set("price", { text: "Two" }));
    await session.load(true);
    expect(reads.map((read) => [read.sent, read.canvas])).toEqual(Array(2).fill(["steps", false]));
    expect(text(board(session))).toBe(draft!.content);
  });

  it("holds through the reader's edit, its save and its undo beside the draft", async () => {
    const session = await opened();
    drafts(set("title", { text: "One" }));
    await session.load(true);
    const settles = async () => {
      await session.flush();
      await session.load(true);
      expect(text(board(session))).toBe(draft!.content);
      expect(text(session.get().doc!)).toBe(disk);
    };
    expect(session.edit(set("price", { text: "Mine" })(board(session)), board(session))).toBe(true);
    await settles();
    drafts(set("title", { text: "Two" }));
    expect(session.travel(false)).toBe(true);
    await settles();
    expect(session.travel(true)).toBe(true);
    await settles();
    expect(reads.slice(1).every((read) => read.sent === "steps" && !read.canvas)).toBe(true);
  });

  it("reads a draft from a server that sends no steps, and one already there when the canvas opens", async () => {
    vi.spyOn(replies, "reply").mockImplementation(async (_, content) => ({ preview: content }));
    drafts(set("title", { text: "One" }));
    const session = await opened();
    expect(text(board(session))).toBe(draft!.content);
    drafts(set("title", { text: "Two" }));
    await session.load(true);
    expect(text(board(session))).toBe(draft!.content);
    draft = null;
    await session.load(true);
    expect(session.get().preview).toBeNull();
  });

  it("ends on the server's draft after any run of drafts, edits, undos, saves and lost replies", async () => {
    let seed = 179;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const id = (d: Document) => d.elements[random(d.elements.length)].id;
    let made = 0;
    for (let round = 0; round < 12; round++) {
      disk = canvasContent(start);
      draft = null;
      replies = new DraftReplies();
      onReply = undefined;
      const windows = [await opened(), await opened()];
      const agentStep = (d: Document): Document => {
        const what = random(6);
        if (what === 0) return { ...d, elements: [...d.elements, layer(`new-${made++}`, d.elements.some((l) => l.id === "home") && random(2) ? "home" : null)] };
        if (what === 1) return { ...d, elements: [layer(`new-${made++}`), ...d.elements] };
        if (what === 2 && d.elements.length > 3) {
          const gone = id(d);
          return { ...d, elements: d.elements.filter((l) => l.id !== gone && l.parent !== gone) };
        }
        if (what === 3) return { ...d, pages: d.pages.map((p) => ({ ...p, name: `Página ${made++} 🍵` })) };
        if (what === 4) return { ...d, elements: [...d.elements.filter((l) => l.parent), ...d.elements.filter((l) => !l.parent)].sort((a, b) => Number(!!a.parent) - Number(!!b.parent)) };
        return set(id(d), { name: `é ${made++}`, x: random(900) })(d);
      };
      for (let step = 0; step < 25; step++) {
        const session = windows[random(2)];
        const what = random(10);
        if (what < 5) drafts(agentStep);
        else if (what === 5) session.edit(set(id(board(session)), { y: random(900) })(board(session)), board(session));
        else if (what === 6) session.travel(random(2) === 0);
        else if (what === 7) replies.forget();
        else if (what === 8) saves(); else onReply = (reply) => { onReply = undefined; if (reply.steps) (reply.steps as { patches: string }).patches = '[[[3,2,"x"]]]'; };
        if (random(3)) void session.load(true);
      }
      onReply = undefined;
      for (const session of windows) {
        await session.flush();
        if (session.get().conflict) {
          await session.reload(() => {});
        }
      }
      for (const session of windows) {
        do await session.load(true); while (session.get().saving);
        await session.synchronize();
        expect(session.get().error, `round ${round}`).toBe("");
        expect(text(session.get().doc!), `round ${round}`).toBe(disk);
        expect(session.get().preview && text(session.get().preview!), `round ${round}`).toBe(content());
      }
    }
  });
});

it("holds one copy of an image, however many of its layers the agent changes", async () => {
  const image = "data:image/png;base64," + "Ab3+".repeat(5000);
  const photo = (id: string) => ({ ...layer(id), effects: [{ ...newLayer("Rectangle", "page-1", null, 0, 0).effects[0], id: "fill", fields: { type: "Image", image } }] });
  disk = canvasContent({ ...start, elements: [photo("a"), photo("b")] });
  const own = readDocument(disk);
  const held = new CanvasSaveClient(disk, own);
  const moved = canvasContent({ ...own, elements: own.elements.map((l) => ({ ...l, x: 9 })) });
  const drafted = (await held.draft({ whole: moved }))!;
  expect(drafted.elements.map((l) => l.x)).toEqual([9, 9]);
  expect(drafted.elements.map((l, i) => l.effects === own.elements[i].effects)).toEqual([true, true]);
  held.dispose();
});

it("opens a draft whose text an older layers list damaged", async () => {
  const damaged = readFileSync(new URL("./fixtures/damaged/frame-stored-twice.canvas.json", import.meta.url), "utf8");
  disk = canvasContent(openDocument(damaged).doc);
  const session = await opened();
  draft = { base: disk, content: damaged };
  await session.load(true);
  expect(session.get()).toMatchObject({ error: "", previewOwner: "agent" });
  expect(board(session)).toEqual(openDocument(damaged).doc);
});

it("parses no draft on the page's own thread", async () => {
  const parsed = vi.spyOn(JSON, "parse");
  const session = await opened();
  const pages = parsed.mock.calls.length;
  let inWorker = 0;
  const request = CanvasSaveState.prototype.request;
  vi.spyOn(CanvasSaveState.prototype, "request").mockImplementation(async function (this: CanvasSaveState, message) {
    const before = parsed.mock.calls.length;
    try {
      return await request.call(this, message);
    } finally {
      inWorker += parsed.mock.calls.length - before;
    }
  });
  // Straight onto the text, so the faked server parses nothing either.
  draft = { base: disk, content: disk.replace('"name":"title"', '"name":"Title"') };
  await session.load(true);
  draft = { base: disk, content: disk.replace('"name":"title"', '"name":"Titles"') };
  await session.load(true);
  expect(board(session).elements[1].name).toBe("Titles");
  expect(inWorker).toBeGreaterThan(0);
  expect(parsed.mock.calls.length - pages).toBe(inWorker);
});

it("takes the whole draft after a reconnect", async () => {
  const handlers = new Map<string, (event: never) => void>();
  vi.mocked(listen).mockImplementation(async (event, handler) => {
    handlers.set(event, handler as never);
    return () => {};
  });
  const session = await opened();
  const watch = session.watchFile();
  await watch.armed;
  drafts(set("title", { text: "One" }));
  await session.load(true);
  reads = [];
  handlers.get("live_state")!({ server: "local" } as never);
  await vi.waitFor(() => expect(reads.map((read) => read.sent)).toEqual(["whole"]));
  await session.load(true);
  expect(text(board(session))).toBe(draft!.content);
  drafts(set("title", { text: "Two" }));
  await session.load(true);
  expect(reads.at(-1)!.sent).toBe("steps");
  expect(text(board(session))).toBe(draft!.content);
  watch.stop();
});

it("carries on from the same step when the worker stops", async () => {
  const session = await opened();
  drafts(set("title", { text: "One" }));
  await session.load(true);
  vi.spyOn(CanvasSaveState.prototype, "request").mockRejectedValue(Error("worker stopped"));
  drafts(set("title", { text: "Two" }));
  await session.load(true);
  expect(text(board(session))).toBe(draft!.content);
  expect(session.get().error).toBe("");
});

it("patches a document by reference, runs of untouched rows included", () => {
  const before = readDocument(canvasContent(start));
  const next = { ...set("cart", { x: 1 })(before), dividers: [{ id: "d", index: 0 }] };
  const after = reuseUnchanged(before, readDocument(canvasContent({ ...next, elements: [...next.elements.slice(3), layer("new"), ...next.elements.slice(0, 3)] })));
  const patch = documentPatch(before, after)!;
  expect(patch.rows.map(([key, rows]) => [key, rows.map((row) => (Array.isArray(row) ? row : (row as Layer).id))])).toEqual([
    ["elements", [[3, 5], "new", [0, 2], "cart"]],
  ]);
  const applied = applyDocumentPatch(before, structuredClone(patch));
  expect(applied).toEqual(after);
  expect(applied.elements[0]).toBe(before.elements[3]);
  expect(documentPatch(before, before)).toBeNull();
});

/** What canvas_steps.rs answered, committed so the two languages are held to one wire. */
it("reads the steps the server writes", async () => {
  const cases = JSON.parse(readFileSync(new URL("./fixtures/draft-steps.json", import.meta.url), "utf8")) as { saved: string; drafts: string[]; replies: { from: string; to: string; patches: string }[] };
  const doc = readDocument(cases.saved);
  const saved = { raw: cases.saved, doc, revision: () => revisionOf(cases.saved) };
  const held = new DraftText();
  let shown = doc;
  for (const [i, sent] of cases.replies.entries()) {
    const packed = i % 2 ? { ...sent, patches: "gzip:" + gzipSync(sent.patches).toString("base64") } : sent;
    const reply = await held.take(packed, saved);
    if (!("patch" in reply)) throw Error("stale");
    shown = applyDocumentPatch(shown, reply.patch);
    expect(text(shown)).toBe(cases.drafts[i]);
  }
  expect(cases.replies.length).toBeGreaterThan(2);
});
