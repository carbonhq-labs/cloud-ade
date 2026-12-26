import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke, listen } from "@/lib/transport";
import * as save from "./canvasSave";
import { watchDocs } from "@/lib/servers";
import { CanvasSession, openCanvasDocument, relocateCanvasDocument } from "./useCanvasDocument";
import { canvasContent, newLayer, readDocument, type Document } from "./document";
import * as drafts from "./draftMerge";
import { mergeDraft } from "./draftMerge";
import { openDocument } from "./openable";

vi.mock("@/lib/transport", async (original) => ({
  ...await original<typeof import("@/lib/transport")>(),
  invoke: vi.fn(),
  listen: vi.fn(),
}));
vi.mock("@/lib/servers", () => ({ watchDocs: vi.fn().mockResolvedValue(undefined) }));
const original = JSON.stringify({ version: 1, elements: [] });
let disk: string;
const file = { project: "/studio", folder: "", name: "test" };
const background =
  (value: string) =>
  (d: Document): Document => ({
    ...d,
    pages: [{ ...d.pages[0], background: value }],
  });

beforeEach(() => {
  vi.useFakeTimers();
  disk = original;
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async (command, args) => {
      if (command === "read_canvas_document") return disk;
      if (command !== "save_canvas_document") throw new Error("Unexpected command");
      if (args?.previous !== disk) throw new Error("Canvas changed on disk");
      disk = String(args.content);
    });
});
afterEach(() => vi.useRealTimers());

it("refuses imports into frames that have moved to a different page", async () => {
  const session = new CanvasSession(file);
  await session.load();
  const page = session.get().doc!.pages[0];
  const frame = newLayer("Frame", "other", null, 0, 0);
  session.change(d => ({ ...d, pages: [...d.pages, { ...page, id: "other" }], elements: [frame] }));
  const doc = session.get().doc;
  await expect(session.importLayers(page.id, frame.id, [newLayer("Text", page.id, frame.id, 0, 0)]))
    .rejects.toThrow(/destination/);
  await expect(session.importLayers(page.id, null, [newLayer("Text", page.id, null, 0, 0), newLayer("Text", page.id, frame.id, 0, 0)]))
    .rejects.toThrow(/destination/);
  expect(session.get().doc).toBe(doc);
});

it("keeps two concurrent imports when the second one finishes checking an older document", async () => {
  const session = new CanvasSession(file);
  await session.load();
  const page = session.get().doc!.pages[0].id;
  const layers = [newLayer("Rectangle", page, null, 0, 0), newLayer("Text", page, null, 0, 0)];
  await Promise.all(layers.map(layer => session.importLayers(page, null, [layer])));
  expect(session.get().doc!.elements).toEqual(layers);
});
it("keeps the original selection target, document and undo history when a duplicate cannot be saved", async () => {
  const session = new CanvasSession(file);
  await session.load();
  const frame = newLayer("Frame", "page-1", null, 0, 0);
  session.change(d => ({ ...d, elements: [frame] }));
  const before = session.get().doc;
  const check = vi.spyOn(save, "checkCanvasImportSize").mockRejectedValueOnce(Error("too large to save"));
  try {
    await expect(session.duplicate(frame.id)).rejects.toThrow("too large to save");
    expect(check.mock.calls[0][0].elements).toHaveLength(2);
    expect(session.get().doc).toBe(before);
    expect(session.travel(false)).toBe(true);
    expect(session.get().doc?.elements).toHaveLength(0);
  } finally {
    check.mockRestore();
  }
});

it("coalesces continuous edits into one save and undo step", async () => {
  const session = new CanvasSession(file);
  await session.load();
  session.change(background("red"));
  for (let i = 0; i < 100; i++) session.change(background(String(i)), "typing");
  expect(invoke).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(250);
  expect(invoke).toHaveBeenCalledTimes(2);
  session.travel(false);
  expect(session.get().doc?.pages[0].background).toBe("red");
  session.travel(false);
  expect(session.get().doc?.pages[0].background).toBe("#282828");
  await session.flush();
});

it("refreshes clean documents and preserves edits made while a refresh was in flight", async () => {
  const session = new CanvasSession(file);
  await session.load();
  disk = JSON.stringify(background("blue")(session.get().doc!));
  await session.load(true);
  expect(session.get().doc?.pages[0].background).toBe("blue");
  const refresh = session.load(true);
  session.change(background("green"));
  await refresh;
  expect(session.get().doc?.pages[0].background).toBe("green");
  await session.flush();
});

it("keeps local edits on conflict and compares again if the external revision changes", async () => {
  const session = new CanvasSession(file);
  await session.load();
  session.change(background("green"));
  disk = JSON.stringify(background("red")(session.get().doc!));
  await session.flush();
  expect(session.get().conflict).toBe(true);
  const newer = JSON.stringify(background("blue")(session.get().doc!));
  disk = newer;
  await session.keepMine();
  expect(disk).toBe(newer);
  expect(session.get().conflict).toBe(true);
  await session.keepMine();
  expect(JSON.parse(disk).pages[0].background).toBe("green");
  expect(session.get().conflict).toBe(false);
});

it("flushes pending edits when the tab closes", async () => {
  const session = new CanvasSession(file);
  const close = session.subscribe(() => {});
  await session.load();
  session.change(background("green"));
  close();
  await vi.waitFor(() => expect(JSON.parse(disk).pages?.[0].background).toBe("green"));
});

it("a CLI flush waits for the editor's pending save", async () => {
  const session = new CanvasSession(file);
  await session.load();
  session.change(background("blue"));
  let finish!: () => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  const originalSave = session.flush();
  let answered = false;
  const cliSave = session.flush().then(() => { answered = true; });
  await Promise.resolve();
  expect(answered).toBe(false);
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  finish();
  await Promise.all([originalSave, cliSave]);
  expect(answered).toBe(true);
});

it("waits for an outstanding read and picks up the next CLI edit before returning", async () => {
  const session = new CanvasSession(file);
  await session.load();
  let finish!: (raw: string) => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve; }));
  const pending = session.load(true);
  disk = JSON.stringify(background("red")(session.get().doc!));
  let answered = false;
  const command = session.synchronize().then(() => { answered = true; });
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  expect(answered).toBe(false);
  finish(original);
  await Promise.all([pending, command]);
  expect(session.get().doc?.pages[0].background).toBe("red");
});

it("keeps dirty edits through a move during a write and through archive and restore", async () => {
  const source = { ...file, name: "relocated" };
  const moved = { ...source, folder: "design" };
  const session = openCanvasDocument(source);
  const close = session.subscribe(() => {});
  await session.load();
  session.change(background("green"));
  let fail!: (error: Error) => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
  const writing = session.flush();
  await vi.waitFor(() => expect(fail).toBeTypeOf("function"));
  relocateCanvasDocument(source, moved, false);
  expect(openCanvasDocument(moved)).toBe(session);
  fail(Error("source moved"));
  await writing;
  expect(invoke).toHaveBeenLastCalledWith("save_canvas_document", expect.objectContaining({ folder: "design", archived: false }));
  expect(JSON.parse(disk).pages[0].background).toBe("green");

  session.change(background("blue"));
  relocateCanvasDocument(moved, moved, true);
  await session.flush();
  expect(invoke).toHaveBeenLastCalledWith("save_canvas_document", expect.objectContaining({ folder: "design", archived: true }));
  relocateCanvasDocument(moved, moved, false, true);
  expect(openCanvasDocument(moved)).toBe(session);
  expect(JSON.parse(disk).pages[0].background).toBe("blue");
  close();
});

it("discards focused and debounced edits when reloading the document", async () => {
  const session = new CanvasSession(file);
  await session.load();
  session.change(background("red"));
  await session.reload(() => session.change(background("green")));
  await vi.advanceTimersByTimeAsync(300);
  expect(session.get().doc?.pages[0].background).toBe("#282828");
  expect(disk).toBe(original);
});

it("shows successive file edits on the open canvas without a CLI event or refocus", async () => {
  const file = { project: "carbon://mac/studio", folder: "design/mobile", name: "Home" };
  const path = "carbon://mac/studio/canvases/design/mobile/Home.canvas.json";
  const handlers = new Map<string, (event: { payload: string; server: string }) => void>();
  vi.mocked(listen<string>).mockImplementation(async (name, callback) => {
    handlers.set(name, event => callback({ ...event, event: name, id: 0 }));
    return () => { handlers.delete(name); };
  });
  const session = new CanvasSession(file);
  await session.load();
  const watch = session.watchFile();
  await watch.armed;
  await vi.advanceTimersByTimeAsync(0);
  const scope = vi.mocked(watchDocs).mock.calls[0][0];
  expect(watchDocs).toHaveBeenCalledWith(scope, [path]);

  for (const color of ["blue", "green"]) {
    disk = JSON.stringify(background(color)(session.get().doc!));
    handlers.get("doc_changed")?.({ payload: path, server: "mac" });
    await vi.waitFor(() => expect(session.get().doc?.pages[0].background).toBe(color));
  }
  disk = JSON.stringify(background("red")(session.get().doc!));
  handlers.get("doc_changed")?.({ payload: path + ".other", server: "mac" });
  await vi.advanceTimersByTimeAsync(0);
  expect(session.get().doc?.pages[0].background).toBe("green");
  handlers.get("live_state")?.({ payload: "", server: "mac" });
  await vi.waitFor(() => expect(session.get().doc?.pages[0].background).toBe("red"));

  watch.stop();
  await vi.advanceTimersByTimeAsync(0);
  expect(watchDocs).toHaveBeenLastCalledWith(scope, []);
  expect(handlers.size).toBe(0);
});

it("keeps the agent preview out of local edits and undo history", async () => {
  const session = new CanvasSession(file);
  await session.load();
  const saved = session.get().doc!;
  const preview = JSON.stringify(background("blue")(saved));
  vi.mocked(invoke).mockResolvedValueOnce({ content: original, preview });
  await session.load(true);
  expect(session.get().doc).toBe(saved);
  expect(session.get().preview?.pages[0].background).toBe("blue");
  expect(session.travel(false)).toBeUndefined();
  session.change(background("green"));
  expect(session.get().preview).toBeNull();
  await session.flush();
  expect(JSON.parse(disk).pages[0].background).toBe("green");
});

it("takes an outside change back as one undo step, and keeps the reader's own steps behind it", async () => {
  const session = new CanvasSession(file);
  await session.load();
  const color = () => session.get().doc?.pages[0].background;
  session.change(background("red"));
  await session.flush();
  disk = JSON.stringify(background("blue")(session.get().doc!));
  await session.load(true);
  expect(color()).toBe("blue");

  session.travel(false);
  expect(color()).toBe("red");
  await session.flush();
  expect(session.get().conflict).toBe(false);
  expect(JSON.parse(disk).pages[0].background).toBe("red");
  session.travel(false);
  expect(color()).toBe("#282828");
  expect(session.canTravel(false)).toBe(false);

  session.travel(true);
  session.travel(true);
  expect(color()).toBe("blue");
  expect(session.canTravel(true)).toBe(false);
  await session.flush();
  expect(JSON.parse(disk).pages[0].background).toBe("blue");
});

it("adds no undo step, and drops no redo, when the file is only laid out differently", async () => {
  const session = new CanvasSession(file);
  await session.load();
  session.change(background("red"));
  await session.flush();
  session.travel(false);
  await session.flush();
  const doc = session.get().doc;
  disk = JSON.stringify(JSON.parse(disk));
  await session.load(true);
  expect(session.get().doc).toBe(doc);
  expect(session.canTravel(false)).toBe(false);
  session.travel(true);
  await session.flush();
  expect(JSON.parse(disk).pages[0].background).toBe("red");
});

it("shares the layers an outside change left alone with the undo step before it", async () => {
  const session = new CanvasSession(file);
  await session.load();
  const [a, b, c] = ["a", "b", "c"].map(name => ({ ...newLayer("Text", "page-1", null, 0, 0), name }));
  session.change(d => ({ ...d, elements: [a, b] }));
  await session.flush();
  disk = JSON.stringify({ ...session.get().doc!, elements: [c, a, { ...b, name: "renamed" }] });
  await session.load(true);
  const { elements } = session.get().doc!;
  expect(elements.map(l => l.name)).toEqual(["c", "a", "renamed"]);
  expect(elements[1]).toBe(a);
  expect(elements[2].effects).toBe(b.effects);
});

it("reads a file once it moves past the editor's own save, and not before", async () => {
  let sent = 0;
  const save = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command !== "read_canvas_document") return save(command, args);
    if (args?.known === createHash("sha256").update(disk).digest("hex")) return { unchanged: true };
    sent++;
    return disk;
  });
  const session = new CanvasSession(file);
  await session.load();
  session.change(background("red"));
  await session.flush();
  await session.load(true);
  expect(sent).toBe(1);

  // The watcher reports both saves at once; the one read that follows has to see the second.
  session.change(background("green"));
  await session.flush();
  disk = JSON.stringify(background("blue")(session.get().doc!));
  await session.load(true);
  expect(sent).toBe(2);
  expect(session.get().doc?.pages[0].background).toBe("blue");
});

it("clears an ended draft without reading the file again", async () => {
  const session = new CanvasSession(file);
  await session.load();
  const preview = JSON.stringify(background("blue")(session.get().doc!));
  vi.mocked(invoke).mockResolvedValueOnce({ unchanged: true, preview, owner: "agent" });
  await session.load(true);
  expect(session.get().preview?.pages[0].background).toBe("blue");
  expect(session.get().previewOwner).toBe("agent");
  vi.mocked(invoke).mockResolvedValueOnce({ unchanged: true });
  await session.load(true);
  expect(session.get().preview).toBeNull();
});

it("keeps the reader's own steps when an agent saves more often than history is long", async () => {
  const session = new CanvasSession(file);
  await session.load();
  session.change(background("red"));
  await session.flush();
  for (let i = 0; i < 100; i++) {
    disk = JSON.stringify(background("agent " + i)(session.get().doc!));
    await session.load(true);
  }
  const seen: string[] = [];
  while (session.travel(false)) seen.push(session.get().doc!.pages[0].background);
  expect(seen).toHaveLength(80);
  expect(seen[0]).toBe("agent 98");
  expect(seen.slice(-2)).toEqual(["red", "#282828"]);
  await session.flush();
});

it("ignores a read that an edit, its undo and their saves overtook", async () => {
  const session = new CanvasSession(file);
  await session.load();
  let finish!: (raw: string) => void;
  session.change(background("red"));
  await session.flush();
  session.travel(false);
  await session.flush();
  const doc = session.get().doc;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve; }));
  const reading = session.load(true);
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  session.travel(true);
  await session.flush();
  const stale = disk;
  session.travel(false);
  await session.flush();
  finish(stale);
  await reading;
  expect(session.get().doc).toBe(doc);
  expect(session.canTravel(true)).toBe(true);
  await session.synchronize();
  expect(session.get().doc).toBe(doc);
});

describe("a canvas the layers list damaged", () => {
  const damaged = readFileSync(new URL("./fixtures/damaged/frame-stored-twice.canvas.json", import.meta.url), "utf8");
  const rename = (d: Document): Document => ({ ...d, elements: d.elements.map((l) => (l.id === "title" ? { ...l, name: "Renamed" } : l)) });

  // Past 512 KB the save goes through the worker, where there is one, and here through its fallback.
  it.each([["small", damaged], ["large", damaged + " ".repeat(1 << 19)]])("changes on disk only with an edit, and undo puts the exact file back: %s", async (_, raw) => {
    disk = raw;
    const session = new CanvasSession(file);
    await session.load();
    expect(session.get()).toMatchObject({ error: "", repairs: [expect.stringContaining("“Header” was in the file twice"), expect.stringContaining("“Dot”"), expect.stringContaining("may be missing"), expect.stringContaining("damaged version back")] });
    await session.flush();
    expect(disk).toBe(raw);
    session.change(rename);
    await session.flush();
    expect(readDocument(disk).elements.map((l) => l.id)).toEqual(["side", "dot", "header", "title"]);
    session.travel(false);
    await session.flush();
    expect(disk).toBe(raw);
    session.travel(true);
    await session.flush();
    expect(readDocument(disk).elements[3].name).toBe("Renamed");
    expect(session.get().error).toBe("");
    session.dismiss("repairs");
    expect(session.get().repairs).toEqual([]);
  });

  it("says undo brings back a layer that another window's save lost, and it does", async () => {
    const icon = newLayer("Frame", "page-1", "header", 10, 12);
    const { doc } = openDocument(damaged);
    disk = JSON.stringify({ ...doc, elements: [...doc.elements.map((l) => (l.id === "dot" ? { ...l, parent: "icon" } : l)), { ...icon, id: "icon", name: "Icon" }] });
    const session = new CanvasSession(file);
    await session.load();
    expect(session.get().repairs).toEqual([]);
    disk = damaged;
    await session.load(true);
    expect(session.get().repairs).toContain("Undo brings back “Icon”.");
    session.travel(false);
    await session.flush();
    expect(readDocument(disk).elements.map((l) => l.id)).toContain("icon");
  });

  it("stays repaired through an edit and its undo once something else saved the repair", async () => {
    disk = damaged;
    const session = new CanvasSession(file);
    await session.load();
    const { doc } = openDocument(damaged);
    disk = canvasContent(doc);
    await session.load(true);
    expect(session.get().repairs).toEqual([]);
    session.change(rename);
    await session.flush();
    session.travel(false);
    await session.flush();
    expect(readDocument(disk)).toEqual(doc);
  });

  it("lets the turned-down edit's notice go when dismissed, and when the canvas closes", async () => {
    const session = new CanvasSession(file);
    await session.load();
    const bad = (d: Document): Document => ({ ...d, elements: [newLayer("Text", "page-1", "gone", 0, 0)] });
    const close = session.subscribe(() => {});
    session.change(bad);
    expect(session.get().refused).not.toBe("");
    session.dismiss("refused");
    expect(session.get().refused).toBe("");
    session.change(bad);
    close();
    await Promise.resolve();
    expect(session.get().refused).toBe("");
  });

  it("is not made by an edit: the canvas and the file stay at the last good version", async () => {
    const session = new CanvasSession(file);
    await session.load();
    const box = newLayer("Rectangle", "page-1", null, 0, 0), label = newLayer("Text", "page-1", null, 0, 0);
    session.change((d) => ({ ...d, elements: [box, label] }));
    await session.flush();
    const good = session.get().doc, saved = disk;
    session.change((d) => ({ ...d, elements: [box, { ...label, parent: box.id }] }));
    await session.flush();
    expect(session.get()).toMatchObject({ error: "", refused: expect.stringContaining("Invalid layer hierarchy.") });
    expect(session.get().doc).toBe(good);
    expect(disk).toBe(saved);
    await expect(session.importLayers("page-1", null, [box])).rejects.toThrow("Duplicate canvas identifiers.");
    expect(session.get().doc).toBe(good);
    session.change(background("red"));
    expect(session.get().refused).toBe("");
    await session.flush();
    expect(JSON.parse(disk).pages[0].background).toBe("red");
  });
});

describe("an unfinished draft", () => {
  const preview = JSON.stringify({ version: 1, pages: [{ id: "page-1", name: "Page 1", background: "blue" }], elements: [] });
  let draft: { base: string; waiting: string } | null;
  let settle: (args: Record<string, unknown>) => void;
  beforeEach(() => {
    draft = { base: disk, waiting: "left" };
    settle = (args) => {
      if (args.waiting !== draft?.waiting) throw Error("The agent has continued this draft.");
      if (args.keep) disk = preview;
      draft = null;
    };
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "settle_canvas_draft") return settle(args as Record<string, unknown>);
      if (command === "save_canvas_document") {
        if (args?.previous !== disk) throw Error("Canvas changed on disk");
        return void (disk = String(args.content));
      }
      const unchanged = args?.known === createHash("sha256").update(disk).digest("hex");
      if (!draft || !args?.includeWaiting) return unchanged ? { unchanged } : disk;
      return { ...(unchanged ? { unchanged } : { content: disk }), owner: "agent", waiting: draft.waiting, ...(draft.base === disk ? { preview } : {}) };
    });
  });

  it("is there when the canvas opens and becomes the canvas when kept", async () => {
    const session = new CanvasSession(file);
    await session.load();
    expect(session.get()).toMatchObject({ waiting: "left", previewOwner: "agent" });
    expect(session.get().preview?.pages[0].background).toBe("blue");
    await expect(session.importLayers("page-1", null, [])).rejects.toThrow(/Keep or discard/);
    await session.settleDraft(true);
    expect(session.get()).toMatchObject({ waiting: null, preview: null, previewOwner: null });
    expect(session.get().doc?.pages[0].background).toBe("blue");
  });

  it("takes a Keep back as one undo step, with the reader's own steps behind it", async () => {
    draft = null;
    const session = new CanvasSession(file);
    await session.load();
    const color = () => session.get().doc?.pages[0].background;
    session.change(background("red"));
    await session.flush();
    draft = { base: disk, waiting: "left" };
    await session.load(true);
    await session.settleDraft(true);
    expect(color()).toBe("blue");

    session.travel(false);
    expect(color()).toBe("red");
    await session.flush();
    expect(session.get().conflict).toBe(false);
    expect(JSON.parse(disk).pages[0].background).toBe("red");
    session.travel(false);
    expect(color()).toBe("#282828");
    expect(session.canTravel(false)).toBe(false);
    session.travel(true);
    session.travel(true);
    expect(color()).toBe("blue");
    await session.flush();
    expect(JSON.parse(disk).pages[0].background).toBe("blue");
  });

  it("never shows the canvas from before the draft while Keep lands", async () => {
    const session = new CanvasSession(file);
    await session.load();
    const seen = new Set<string>();
    session.subscribe(() => {
      const { doc, preview } = session.get();
      seen.add((preview ?? doc)!.pages[0].background);
    });
    await session.settleDraft(true);
    expect([...seen]).toEqual(["blue"]);
  });

  it("leaves the saved canvas when discarded", async () => {
    const session = new CanvasSession(file);
    await session.load();
    const { doc } = session.get();
    await session.settleDraft(false);
    expect(session.get()).toMatchObject({ waiting: null, preview: null, doc });
    expect(disk).toBe(original);
  });

  it("shows what the server has after refusing an answer", async () => {
    const session = new CanvasSession(file);
    await session.load();
    draft!.waiting = "continued";
    await expect(session.settleDraft(true)).rejects.toThrow(/continued/);
    expect(session.get().waiting).toBe("continued");
    expect(disk).toBe(original);
  });

  it("can only be discarded once the reader has edited the canvas", async () => {
    const session = new CanvasSession(file);
    await session.load();
    draft!.base = "older";
    await session.load(true);
    expect(session.get()).toMatchObject({ waiting: "left", preview: null, previewOwner: "agent" });
    session.change(background("green"));
    await session.flush();
    expect(session.get()).toMatchObject({ waiting: "left", preview: null, previewOwner: "agent" });
    expect(session.get().doc?.pages[0].background).toBe("green");
  });

  it("goes at once when discarded over an unsaved edit, which is still saved", async () => {
    draft!.base = "older";
    const session = new CanvasSession(file);
    await session.load();
    session.change(background("green"));
    await session.settleDraft(false);
    expect(disk).toBe(original);
    expect(session.get()).toMatchObject({ waiting: null, previewOwner: null });
    await session.flush();
    expect(JSON.parse(disk).pages[0].background).toBe("green");
  });

  it("goes when discarded during a save conflict, which stays the reader's to resolve", async () => {
    draft!.base = "older";
    const session = new CanvasSession(file);
    await session.load();
    session.change(background("green"));
    disk = JSON.stringify(background("red")(session.get().doc!));
    await session.flush();
    expect(session.get()).toMatchObject({ conflict: true, waiting: "left" });
    await session.settleDraft(false);
    expect(session.get()).toMatchObject({ conflict: true, waiting: null, previewOwner: null });
    expect(session.get().doc?.pages[0].background).toBe("green");
    await session.keepMine();
    expect(session.get()).toMatchObject({ conflict: false, waiting: null });
    expect(JSON.parse(disk).pages[0].background).toBe("green");
  });
});

describe("editing beside a draft", () => {
  const frame = (id: string, x = 0) => ({ ...newLayer("Frame", "page-1", null, x, 0), id, name: id, effects: [] });
  const base = { version: 1, pages: [{ id: "page-1", name: "Page 1", background: "#fff" }], tokens: [], elements: [frame("home"), frame("cart")] } as Document;
  const move = (id: string, x: number) => (d: Document): Document => ({ ...d, elements: d.elements.map((l) => (l.id === id ? { ...l, x } : l)) });
  const at = (d: Document | null, id: string) => d?.elements.find((l) => l.id === id)?.x;
  let draft: { base: string; content: string; waiting?: string } | null;
  let stops: number;
  const parse = (raw: string) => JSON.parse(raw) as Document;
  /** What the server does with a draft whose file moved on. */
  const rebase = () => {
    if (draft && draft.base !== disk) draft = { ...draft, base: disk, content: JSON.stringify(mergeDraft(openDocument(draft.base).doc, parse(draft.content), openDocument(disk).doc)) };
  };
  /** An agent's `preview save`. */
  const agentSaves = () => {
    rebase();
    disk = draft!.content;
    draft = null;
  };
  beforeEach(() => {
    disk = JSON.stringify(base);
    draft = { base: disk, content: JSON.stringify(move("home", 50)(base)) };
    stops = 0;
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "stop_canvas_draft") {
        stops++;
        return void (draft = { ...draft!, waiting: "stopped" });
      }
      if (command === "settle_canvas_draft") {
        rebase();
        if (args?.keep) disk = draft!.content;
        return void (draft = null);
      }
      if (command === "save_canvas_document") {
        if (args?.previous !== disk) throw Error("Canvas changed on disk");
        return void (disk = String(args.content));
      }
      if (!draft || !args?.includePreview) return disk;
      rebase();
      return { content: disk, preview: draft.content, owner: "agent", waiting: draft.waiting, merges: true };
    });
  });
  const opened = async () => {
    const session = new CanvasSession(file);
    await session.load();
    return session;
  };
  const shown = (session: CanvasSession) => session.get().preview ?? session.get().doc!;

  describe("on a large canvas that changed under it", () => {
    let join: () => void, lost: (error: Error) => void;
    beforeEach(() => {
      join = lost = undefined as never;
      const answer = vi.mocked(invoke).getMockImplementation()!;
      vi.mocked(invoke).mockImplementation(async (command, args) => {
        if (command !== "read_canvas_document") return answer(command, args);
        if (args?.joinLater) return { content: disk, owner: "agent", joining: true };
        await new Promise<void>((resolve, reject) => [join, lost] = [resolve, reject]);
        return answer(command, args);
      });
    });

    it("opens before the draft is joined, and takes no edit until it is", async () => {
      const session = new CanvasSession(file);
      const loading = session.load();
      await vi.waitFor(() => expect(session.get().joining).toBe(true));
      const { doc } = session.get();
      expect(session.get()).toMatchObject({ preview: null, previewOwner: "agent", error: "" });
      expect(at(doc, "home")).toBe(0);
      session.change(move("cart", 9));
      expect(session.edit(move("home", 9)(doc!), doc!)).toBe(false);
      await expect(session.importLayers("page-1", null, [frame("more")])).rejects.toThrow("Wait for the agent's draft");
      expect(session.get().doc).toBe(doc);
      await vi.waitFor(() => join());
      await loading;
      expect(session.get()).toMatchObject({ joining: false, merges: true });
      expect([at(session.get().doc, "home"), at(session.get().preview, "home")]).toEqual([0, 50]);
      expect(session.edit(move("cart", 9)(session.get().preview!), session.get().preview!)).toBe(true);
      await session.flush();
      expect(parse(disk).elements.map((l) => l.x)).toEqual([0, 9]);
    });

    it("stays held where the draft did not come, until a later read brings it", async () => {
      const session = new CanvasSession(file);
      const loading = session.load();
      await vi.waitFor(() => lost(Error("The server went away.")));
      await loading;
      expect(session.get()).toMatchObject({ joining: true, error: expect.stringContaining("went away") });
      const { doc } = session.get();
      session.change(move("cart", 9));
      expect(session.get().doc).toBe(doc);
      lost = undefined as never;
      const again = session.load(true);
      await vi.waitFor(() => { expect(lost).toBeDefined(); join(); });
      await again;
      expect(session.get()).toMatchObject({ joining: false, error: "" });
      expect(at(session.get().preview, "home")).toBe(50);
    });
  });

  it("saves the reader's edit without the draft, and shows both", async () => {
    const session = await opened();
    expect(session.edit(move("cart", 9)(shown(session)), shown(session))).toBe(true);
    expect([at(shown(session), "home"), at(shown(session), "cart")]).toEqual([50, 9]);
    await session.flush();
    expect([at(parse(disk), "home"), at(parse(disk), "cart")]).toEqual([0, 9]);
    const board = shown(session);
    await session.load(true);
    expect(shown(session)).toBe(board);
    session.travel(false);
    expect([at(shown(session), "home"), at(shown(session), "cart")]).toEqual([50, 0]);
    await session.flush();
  });

  it("refuses an edit to the drafted frame, and an undo that would change it", async () => {
    draft = null;
    const session = await opened();
    session.change(move("home", 5));
    session.change(move("cart", 5));
    await session.flush();
    draft = { base: disk, content: JSON.stringify(move("home", 50)(parse(disk))) };
    await session.load(true);
    expect(session.edit(move("home", 1)(shown(session)), shown(session))).toBe(false);
    await expect(session.importLayers("page-1", "home", [newLayer("Text", "page-1", "home", 0, 0)])).rejects.toThrow(/locked/);
    await session.importLayers("page-1", "cart", [newLayer("Text", "page-1", "cart", 0, 0)]);
    session.travel(false);
    expect(session.travel(false)).toBe(true);
    expect(at(shown(session), "cart")).toBe(0);
    expect(session.canTravel(false)).toBe(false);
    expect(session.stepHeld(false)).toBe(true);
    expect(session.travel(false)).toBeUndefined();
    expect(at(session.get().doc, "home")).toBe(5);
    await session.flush();
  });

  it("puts an edit still to save together with a draft its agent just saved", async () => {
    const session = await opened();
    session.edit(move("cart", 9)(shown(session)), shown(session));
    agentSaves();
    await session.load(true);
    await session.flush();
    while (session.get().preview) await vi.advanceTimersByTimeAsync(10);
    expect(session.get().conflict).toBe(false);
    expect([at(parse(disk), "home"), at(parse(disk), "cart")]).toEqual([50, 9]);
    // The agent's save is a step of its own, over the reader's.
    session.travel(false);
    expect([at(session.get().doc, "home"), at(session.get().doc, "cart")]).toEqual([0, 9]);
    await session.flush();
  });

  /** `doc` as the old layers list could leave it, with "home" in the file twice. */
  const doubled = (doc: Document) => JSON.stringify({ ...doc, elements: [...doc.elements, doc.elements.find((l) => l.id === "home")] });

  it("takes an edit beside a draft on a damaged canvas, which the save then repairs", async () => {
    disk = doubled(base);
    draft = { base: disk, content: JSON.stringify(move("home", 50)(openDocument(disk).doc)) };
    const session = await opened();
    expect(session.get().repairs[0]).toContain("was in the file twice");
    expect(session.edit(move("cart", 9)(shown(session)), shown(session))).toBe(true);
    await session.flush();
    expect([at(parse(disk), "home"), at(parse(disk), "cart")]).toEqual([0, 9]);
    expect([at(shown(session), "home"), at(shown(session), "cart")]).toEqual([50, 9]);
    agentSaves();
    await session.load(true);
    expect([at(readDocument(disk), "home"), at(readDocument(disk), "cart")]).toEqual([50, 9]);
  });

  it("merges a draft onto the damaged file an undo put back", async () => {
    disk = doubled(base);
    const damaged = disk;
    draft = { base: disk, content: JSON.stringify(move("home", 50)(openDocument(disk).doc)) };
    const session = await opened();
    session.edit(move("cart", 9)(shown(session)), shown(session));
    await session.flush();
    session.travel(false);
    await session.flush();
    expect(disk).toBe(damaged);
    await session.load(true);
    expect(at(shown(session), "home")).toBe(50);
    agentSaves();
    await session.load(true);
    expect(at(readDocument(disk), "home")).toBe(50);
    expect(session.get().repairs).toEqual([]);
  });

  it("never writes old damage back over what an agent saved meanwhile", async () => {
    disk = doubled(base);
    draft = { base: disk, content: JSON.stringify(move("home", 50)(openDocument(disk).doc)) };
    const session = await opened();
    session.edit(move("cart", 9)(shown(session)), shown(session));
    await session.flush();
    // Back at the damaged version, but not saved yet when the agent's draft is.
    session.travel(false);
    agentSaves();
    await session.flush();
    expect(session.get().conflict).toBe(false);
    expect([at(readDocument(disk), "home"), at(readDocument(disk), "cart")]).toEqual([50, 0]);
    session.travel(false);
    await session.flush();
    expect(at(readDocument(disk), "home")).toBe(0);
  });

  it("asks rather than saves where the two together could not be opened again", async () => {
    const session = await opened();
    session.edit(move("cart", 9)(shown(session)), shown(session));
    agentSaves();
    const saved = disk;
    const merged = vi.spyOn(drafts, "mergeEdits").mockImplementationOnce((_, mine) => ({ ...mine, elements: [...mine.elements, mine.elements[0]] }));
    try {
      await session.flush();
      expect(merged).toHaveBeenCalledOnce();
    } finally {
      merged.mockRestore();
    }
    expect(session.get().conflict).toBe(true);
    expect(disk).toBe(saved);
    expect(() => readDocument(JSON.stringify(session.get().doc))).not.toThrow();
  });

  it("puts an edit still to save onto a file damaged under it, and claims nothing of the damaged version", async () => {
    const session = await opened();
    session.edit(move("cart", 9)(shown(session)), shown(session));
    disk = doubled(move("home", 50)(base));
    draft = null;
    await session.flush();
    expect(session.get().conflict).toBe(false);
    expect([at(parse(disk), "home"), at(parse(disk), "cart")]).toEqual([50, 9]);
    expect(session.get().repairs.join(" ")).toMatch(/in the file twice.*Your edit saves the repaired version\.$/);
  });

  it("still asks where both changed the same value", async () => {
    const session = await opened();
    session.edit(move("cart", 9)(shown(session)), shown(session));
    disk = JSON.stringify(move("cart", 77)(base));
    await session.flush();
    expect(session.get().conflict).toBe(true);
    expect(at(parse(disk), "cart")).toBe(77);
  });

  it("stops the draft, then keeps it with an edit that had not saved yet", async () => {
    const session = await opened();
    await session.stopDraft();
    expect(stops).toBe(1);
    expect(session.get().waiting).toBe("stopped");
    session.edit(move("cart", 9)(shown(session)), shown(session));
    await session.settleDraft(true);
    expect(session.get()).toMatchObject({ preview: null, waiting: null, conflict: false });
    expect([at(parse(disk), "home"), at(parse(disk), "cart")]).toEqual([50, 9]);
  });

  const setLock = (locked: boolean) => (d: Document): Document => ({ ...d, elements: d.elements.map(({ locked: _, ...l }) => (l.id === "home" && locked ? { ...l, locked } : l)) });
  const home = (d: Document | null) => {
    const l = d!.elements.find(({ id }) => id === "home")!;
    return [!!l.locked, l.x];
  };
  it.each([
    ["a lock", true, true], ["a lock still being saved", true, false], ["an unlock", false, true], ["an unlock still being saved", false, false],
  ])("keeps %s on the drafted layer through Discard, Keep and an undo of each", async (_, locked, saved) => {
    for (const keep of [false, true]) {
      disk = JSON.stringify(setLock(!locked)(base));
      draft = null;
      const session = await opened();
      session.change(move("cart", 3));
      await session.flush();
      if (!saved) draft = { base: disk, content: JSON.stringify(move("home", 50)(parse(disk))) };
      session.change(setLock(locked));
      if (saved) {
        await session.flush();
        draft = { base: disk, content: JSON.stringify(move("home", 50)(parse(disk))) };
      }
      await session.load(true);
      await session.flush();
      await session.load(true);
      expect(home(shown(session))).toEqual([locked, 50]);
      await session.stopDraft();
      session.edit(move("cart", 9)(shown(session)), shown(session));
      await session.settleDraft(keep);
      await session.flush();
      expect(session.get().preview).toBeNull();
      expect([home(session.get().doc), home(parse(disk)), session.get().conflict]).toEqual([[locked, keep ? 50 : 0], [locked, keep ? 50 : 0], false]);
      // After Keep that is the draft's own step, after Discard the reader's last one.
      expect(session.travel(false)).toBe(true);
      expect([home(session.get().doc), at(session.get().doc, "cart")]).toEqual([[locked, 0], keep ? 9 : 3]);
      await session.flush();
      expect(home(parse(disk))).toEqual([locked, 0]);
    }
  });

  it("locks the whole canvas where the server would end the draft", async () => {
    const answer = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      const reply = await answer(command, args);
      return typeof reply === "object" && reply ? { ...reply, merges: undefined } : reply;
    });
    const session = await opened();
    expect(session.lock()).toBeNull();
    expect(session.edit(move("cart", 9)(shown(session)), shown(session))).toBe(false);
  });
});
