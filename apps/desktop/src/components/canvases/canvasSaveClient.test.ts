import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@/lib/transport";
import { CanvasSession, openCanvasDocument, releaseParkedCanvases } from "./useCanvasDocument";
import { CanvasSaveState, type CanvasSaveRequest } from "./canvasSave";
import { CanvasSaveClient } from "./canvasSaveClient";
import { canvasContent, newLayer, readDocument, type Document } from "./document";

vi.mock("@/lib/transport", () => ({ invoke: vi.fn() }));
const file = { project: "/studio", folder: "", name: "worker" };
const original = JSON.stringify({ version: 1, elements: [] });
const largeOriginal = original + " ".repeat(1 << 19);
let disk: string;
let unknownGzip = false;
let prepareGate: Promise<void> | undefined;
let holdWrite: (() => Promise<void>) | undefined;
let matchGate: Promise<void> | undefined;
const background =
  (color: string) =>
  (doc: Document): Document => ({ ...doc, pages: [{ ...doc.pages[0], background: color }] });

class SaveWorker {
  static instances: SaveWorker[] = [];
  onmessage?: (event: { data: unknown }) => void;
  onerror?: () => void;
  onmessageerror?: () => void;
  state = new CanvasSaveState();
  queue = Promise.resolve();
  terminated = false;
  requests: CanvasSaveRequest[] = [];
  constructor() {
    SaveWorker.instances.push(this);
  }
  postMessage(message: { id: number; request: CanvasSaveRequest }) {
    const { id, request } = structuredClone(message);
    this.requests.push(request);
    this.queue = this.queue.then(async () => {
      if (request.type === "prepare") await prepareGate;
      if (request.type === "matches") await matchGate;
      try {
        const result = await this.state.request(request);
        if (!this.terminated) this.onmessage?.({ data: { id, result } });
      } catch (error) {
        this.onmessage?.({ data: { id, error: String(error) } });
      }
    });
  }
  terminate() {
    this.terminated = true;
  }
}

beforeEach(() => {
  disk = largeOriginal;
  unknownGzip = false;
  prepareGate = undefined;
  holdWrite = undefined;
  matchGate = undefined;
  SaveWorker.instances = [];
  vi.stubGlobal("Worker", SaveWorker);
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async (command, args) => {
      if (command === "read_canvas_document") return disk;
      await holdWrite?.();
      if (command === "save_canvas_document_gzip") {
        if (unknownGzip) throw Error("unknown command: save_canvas_document_gzip");
        if (args?.previous !== createHash("sha256").update(disk).digest("hex"))
          throw Error("Canvas changed on disk");
        disk = gunzipSync(Buffer.from(String(args.content), "base64")).toString();
      } else {
        if (args?.previous !== disk) throw Error("Canvas changed on disk");
        disk = String(args.content);
      }
    });
});
afterEach(() => {
  vi.unstubAllGlobals();
  releaseParkedCanvases();
});
const tick = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

it("keeps queued edits, concurrent flushes, undo and redo through a delayed worker save", async () => {
  const session = new CanvasSession(file);
  await session.load();
  let release!: () => void;
  prepareGate = new Promise((resolve) => {
    release = resolve;
  });
  session.change(background("red"));
  const first = session.flush();
  await tick();
  let answered = false;
  const second = session.flush().then(() => {
    answered = true;
  });
  session.change(background("blue"));
  session.travel(false);
  session.travel(true);
  expect(answered).toBe(false);
  release();
  await Promise.all([first, second]);
  expect(disk).toBe(canvasContent(session.get().doc!));
  expect(JSON.parse(disk).pages[0].background).toBe("blue");
  expect(SaveWorker.instances[0].requests.filter((r) => r.type === "prepare")).toHaveLength(2);
});

it("checks the acknowledged revision after conflicts and on each keep-local retry", async () => {
  const session = new CanvasSession(file);
  await session.load();
  session.change(background("green"));
  disk = original + " ";
  await session.flush();
  expect(session.get().conflict).toBe(true);
  const local = session.get().doc;
  await session.load(true);
  expect(session.get().doc).toBe(local);
  expect(session.get().conflict).toBe(true);
  disk = original + "  ";
  await session.keepMine();
  expect(session.get().conflict).toBe(true);
  expect(disk).toBe(original + "  ");
  await session.keepMine();
  expect(session.get().conflict).toBe(false);
  expect(disk).toBe(canvasContent(session.get().doc!));
  const saved = session.get().doc;
  await session.load(true);
  expect(session.get().doc).toBe(saved);
  disk = canvasContent(background("blue")(readDocument(disk)));
  await session.load(true);
  session.change(background("red"));
  await session.flush();
  expect(disk).toBe(canvasContent(session.get().doc!));
  expect(JSON.parse(disk).pages[0].background).toBe("red");
});

it("flushes the last queued change after closing and releases the worker only after saving", async () => {
  const session = openCanvasDocument({ ...file, name: "closing-worker" });
  const close = session.subscribe(() => {});
  await session.load();
  let release!: () => void;
  holdWrite = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  session.change(background("red"));
  const saving = session.flush();
  await tick();
  session.change(background("blue"));
  close();
  await tick();
  expect(SaveWorker.instances[0].terminated).toBe(false);
  holdWrite = undefined;
  release();
  await saving;
  expect(JSON.parse(disk).pages[0].background).toBe("blue");
  // Closed and saved, the canvas is parked with its worker until it is let go.
  expect(SaveWorker.instances[0].terminated).toBe(false);
  releaseParkedCanvases();
  expect(SaveWorker.instances[0].terminated).toBe(true);
});

it("keeps edits made while an external refresh is comparing revisions", async () => {
  const session = new CanvasSession(file);
  await session.load();
  disk = original + " ";
  let release!: () => void;
  matchGate = new Promise((resolve) => {
    release = resolve;
  });
  const refresh = session.load(true);
  await tick();
  session.change(background("green"));
  release();
  await refresh;
  expect(session.get().doc?.pages[0].background).toBe("green");
  await session.flush();
  expect(session.get().conflict).toBe(true);
});

it("uses the exact raw revision for old-server gzip fallback and clean refreshes", async () => {
  disk = original + " ".repeat(1 << 20);
  unknownGzip = true;
  const session = new CanvasSession(file);
  await session.load();
  session.change(background("green"));
  await session.flush();
  expect(invoke).toHaveBeenCalledWith("save_canvas_document_gzip", expect.anything());
  expect(session.get().error).toBe("");
  expect(disk).toBe(canvasContent(session.get().doc!));
  const doc = session.get().doc;
  await session.load(true);
  expect(session.get().doc).toBe(doc);
  disk = canvasContent(background("blue")(readDocument(disk)));
  await session.load(true);
  expect(session.get().doc?.pages[0].background).toBe("blue");
});

it("falls back when worker construction or startup is blocked", async () => {
  vi.stubGlobal(
    "Worker",
    class {
      constructor() {
        throw Error("blocked");
      }
    },
  );
  const session = new CanvasSession(file);
  await session.load();
  session.change(background("green"));
  await session.flush();
  expect(disk).toBe(canvasContent(session.get().doc!));
  vi.stubGlobal(
    "Worker",
    class extends SaveWorker {
      override postMessage() {}
    },
  );
  disk += " ".repeat(1 << 19);
  const second = new CanvasSession(file);
  await second.load();
  SaveWorker.instances[0].onerror?.();
  second.change(background("blue"));
  await second.flush();
  expect(disk).toBe(canvasContent(second.get().doc!));
});

it("recovers the exact saved revision if the worker fails after a gzip save", async () => {
  disk = original + " ".repeat(1 << 20);
  const session = new CanvasSession(file);
  await session.load();
  session.change(background("green"));
  await session.flush();
  session.change(background("blue"));
  SaveWorker.instances[0].onerror?.();
  await session.flush();
  expect(disk).toBe(canvasContent(session.get().doc!));
  expect(session.get().doc?.pages[0].background).toBe("blue");
  expect(session.get().error).toBe("");
});

it("retries a failed write and can undo an unacknowledged worker revision", async () => {
  const session = new CanvasSession(file);
  await session.load();
  const before = disk;
  session.change(background("red"));
  vi.mocked(invoke).mockRejectedValueOnce(Error("connection dropped"));
  await session.flush();
  expect(disk).toBe(before);
  expect(session.get().error).toContain("connection dropped");
  session.travel(false);
  await session.flush();
  expect(disk).toBe(before);
  session.travel(true);
  await session.flush();
  expect(disk).toBe(canvasContent(session.get().doc!));
  expect(JSON.parse(disk).pages[0].background).toBe("red");
});

it("falls back without losing edits when a worker dies during preparation", async () => {
  const session = new CanvasSession(file);
  await session.load();
  let release!: () => void;
  prepareGate = new Promise((resolve) => {
    release = resolve;
  });
  session.change(background("red"));
  const saving = session.flush();
  await tick();
  session.change(background("blue"));
  SaveWorker.instances[0].onerror?.();
  await saving;
  expect(disk).toBe(canvasContent(session.get().doc!));
  expect(JSON.parse(disk).pages[0].background).toBe("blue");
  expect(session.get().error).toBe("");
  release();
});

it("keeps small canvases on the direct save path", async () => {
  disk = original;
  const session = new CanvasSession(file);
  await session.load();
  session.change(background("green"));
  await session.flush();
  expect(SaveWorker.instances).toHaveLength(0);
  expect(disk).toBe(canvasContent(session.get().doc!));
});

it("promotes a small canvas when a pasted layer introduces a large string", async () => {
  disk = original;
  const session = new CanvasSession(file);
  await session.load();
  session.change(background("green"));
  await session.flush();
  const previous = disk;
  session.change((doc) => ({
    ...doc,
    elements: [
      {
        id: "pasted",
        page: "page-1",
        parent: null,
        kind: "Text",
        name: "text",
        text: "é".repeat(1 << 19),
        x: 0,
        y: 0,
        style: {},
        effects: [],
      },
    ],
  }));
  await session.flush();
  expect(SaveWorker.instances).toHaveLength(1);
  expect(SaveWorker.instances[0].requests[0]).toEqual({ type: "reset", raw: previous });
  expect(disk).toBe(canvasContent(session.get().doc!));
  session.change(background("blue"));
  await session.flush();
  expect(disk).toBe(canvasContent(session.get().doc!));
});

it("falls back if startup cannot deliver a message", async () => {
  vi.stubGlobal(
    "Worker",
    class extends SaveWorker {
      override postMessage() {}
    },
  );
  const session = new CanvasSession(file);
  await session.load();
  SaveWorker.instances[0].onmessageerror?.();
  session.change(background("green"));
  await session.flush();
  expect(disk).toBe(canvasContent(session.get().doc!));
  expect(session.get().error).toBe("");
});

it("recovers after a postMessage failure and retries against the exact disk revision", async () => {
  const session = new CanvasSession(file);
  await session.load();
  await tick();
  const before = disk;
  vi.spyOn(SaveWorker.instances[0], "postMessage").mockImplementationOnce(() => {
    throw Error("post failed");
  });
  vi.mocked(invoke).mockRejectedValueOnce(Error("write failed"));
  session.change(background("red"));
  await session.flush();
  expect(disk).toBe(before);
  expect(session.get().error).toContain("write failed");
  session.change(background("blue"));
  await session.flush();
  expect(disk).toBe(canvasContent(session.get().doc!));
  expect(session.get().error).toBe("");
});

it("recovers from a prepare error reply before the worker applies the patch", async () => {
  const session = new CanvasSession(file);
  await session.load();
  await tick();
  vi.spyOn(SaveWorker.instances[0].state, "request").mockRejectedValueOnce(Error("prepare failed"));
  session.change(background("red"));
  await session.flush();
  expect(disk).toBe(canvasContent(session.get().doc!));
  session.change(background("blue"));
  await session.flush();
  expect(disk).toBe(canvasContent(session.get().doc!));
  expect(session.get().error).toBe("");
});

it("recovers when a prepared response cannot be delivered", async () => {
  const session = new CanvasSession(file);
  await session.load();
  await tick();
  let release!: () => void;
  prepareGate = new Promise((resolve) => {
    release = resolve;
  });
  session.change(background("red"));
  const saving = session.flush();
  await tick();
  SaveWorker.instances[0].onmessageerror?.();
  await saving;
  expect(disk).toBe(canvasContent(session.get().doc!));
  expect(session.get().error).toBe("");
  release();
});

it("keeps only local content when a conflict makes a small canvas eligible for a worker", async () => {
  disk = original;
  const session = new CanvasSession(file);
  await session.load();
  session.change(background("green"));
  disk = canvasContent({ ...readDocument(original), elements: [newLayer("Rectangle", "page-1", null, 0, 0)] }) + " ".repeat(1 << 19);
  await session.flush();
  expect(session.get().conflict).toBe(true);
  await session.keepMine();
  expect(session.get().error).toBe("");
  expect(disk).toBe(canvasContent(session.get().doc!));
});

it("keeps the worker alive through a queued refresh after the last tab closes", async () => {
  const session = openCanvasDocument({ ...file, name: "closing-refresh" });
  const close = session.subscribe(() => {});
  await session.load();
  let finish!: (value: string) => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve; }));
  const firstRead = session.load(true);
  void session.load(true);
  close();
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  expect(SaveWorker.instances[0].terminated).toBe(false);
  finish(disk);
  await firstRead;
  await tick();
  expect(SaveWorker.instances.map(worker => worker.terminated)).toEqual([false]);
  releaseParkedCanvases();
  expect(SaveWorker.instances.map(worker => worker.terminated)).toEqual([true]);
});

it("reopens a closed canvas from memory and only compares the next read", async () => {
  const session = openCanvasDocument({ ...file, name: "parked" });
  const close = session.subscribe(() => {});
  await session.load();
  const doc = session.get().doc;
  close();
  await tick();
  const again = openCanvasDocument({ ...file, name: "parked" });
  expect(again).toBe(session);
  again.subscribe(() => {});
  await again.load(true);
  expect(again.get().doc).toBe(doc);
});

it("lets the oldest parked canvas go past the cap", async () => {
  const sessions = ["a", "b", "c", "d"].map((name) => openCanvasDocument({ ...file, name: `cap-${name}` }));
  for (const session of sessions) {
    const close = session.subscribe(() => {});
    await session.load();
    close();
    await tick();
  }
  expect(openCanvasDocument({ ...file, name: "cap-a" })).not.toBe(sessions[0]);
  expect(openCanvasDocument({ ...file, name: "cap-d" })).toBe(sessions[3]);
});

it("publishes an edit and the end of its save, and nothing for the save starting in between", async () => {
  const session = new CanvasSession({ ...file, name: "quiet-save" });
  await session.load();
  const seen: { doc: Document | null; saving: boolean }[] = [];
  const close = session.subscribe(() => seen.push({ doc: session.get().doc, saving: session.get().saving }));
  session.change(background("red"));
  await session.flush();
  close();
  expect(seen.map((s) => s.saving)).toEqual([true, false]);
  expect(seen[0].doc).toBe(seen[1].doc);
});

it("reads nothing back after its own gzip save, and hashes each saved revision once", async () => {
  disk = original + " ".repeat(1 << 20);
  const sha = (raw: string) => createHash("sha256").update(raw).digest("hex");
  let sent = 0;
  const plain = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command !== "read_canvas_document") return plain(command, args);
    if (args?.known === sha(disk)) return { unchanged: true };
    sent++;
    return disk;
  });
  const session = new CanvasSession(file);
  await session.load();
  // Large enough that the save after this one is compressed too.
  session.change((doc) => ({ ...doc, elements: [{ ...newLayer("Text", "page-1", null, 0, 0), text: "é".repeat(1 << 20) }] }));
  await session.flush();
  const digest = vi.spyOn(crypto.subtle, "digest");
  try {
    const doc = session.get().doc;
    await session.load(true);
    expect(session.get().doc).toBe(doc);
    expect(sent).toBe(1);
    session.change(background("green"));
    await session.flush();
    expect(invoke).toHaveBeenLastCalledWith("save_canvas_document_gzip", expect.anything());
    expect(digest).toHaveBeenCalledTimes(1);
  } finally {
    digest.mockRestore();
  }
});

it("puts a damaged file back through the worker, and never writes one that cannot be opened", async () => {
  const damaged = readFileSync(new URL("./fixtures/damaged/frame-stored-twice.canvas.json", import.meta.url), "utf8") + " ".repeat(1 << 19);
  disk = damaged;
  const session = new CanvasSession(file);
  await session.load();
  session.change(background("red"));
  await session.flush();
  const saved = disk;
  expect(readDocument(saved).pages[0].background).toBe("red");
  session.travel(false);
  await session.flush();
  expect(disk).toBe(damaged);
  expect(SaveWorker.instances).toHaveLength(1);
  expect(SaveWorker.instances[0].terminated).toBe(false);

  const doc = readDocument(saved);
  disk = saved + " ".repeat(1 << 19);
  const client = new CanvasSaveClient(disk, doc);
  const bad = { ...doc, elements: [...doc.elements, doc.elements[0]] };
  const args = { projectPath: "/studio", folder: "", name: "worker", archived: false };
  // Refused by the worker first, then by the fallback, however often it is retried.
  for (let i = 0; i < 2; i++) await expect(client.save(args, bad)).rejects.toThrow("Duplicate canvas identifiers.");
  expect(disk).toBe(saved + " ".repeat(1 << 19));
  await client.save(args, background("blue")(doc));
  expect(readDocument(disk).pages[0].background).toBe("blue");
});

describe("a worker that never answers", () => {
  const args = { projectPath: "/studio", folder: "", name: "worker", archived: false };
  const small = canvasContent({ ...readDocument(original), elements: [newLayer("Rectangle", "page-1", null, 0, 0)] });
  const never = new Promise<void>(() => {});
  const realTimeout = setTimeout;
  const pause = () => new Promise((resolve) => realTimeout(resolve, 5));
  /** The request types left unanswered. */
  let silent: string[];
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    silent = [];
    const request = CanvasSaveState.prototype.request;
    vi.spyOn(CanvasSaveState.prototype, "request").mockImplementation(async function (this: CanvasSaveState, message) {
      if (silent.includes(message.type)) await never;
      return request.call(this, message);
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  /** Lets `ms` pass while `work` goes on, hashing and gzip included, which no timer drives. */
  const within = async <T,>(work: Promise<T>, ms: number): Promise<T> => {
    let done = false;
    const settled = work.finally(() => (done = true));
    settled.catch(() => {});
    for (let passed = 0; passed < ms && !done; passed += 100) {
      await vi.advanceTimersByTimeAsync(100);
      await pause();
    }
    if (!done) throw Error(`Still waiting after ${ms} ms`);
    return settled;
  };
  const saves = () => vi.mocked(invoke).mock.calls.filter(([command]) => command.startsWith("save_canvas_document")).length;

  it.each(["reset", "draft"])("holds up neither a small canvas's draft nor its saves: %s", async (type) => {
    disk = small;
    silent = [type];
    const drafted = small.replace('"name":"Rectangle"', '"name":"Drafted"');
    vi.mocked(invoke).mockImplementation(async (command, sent) => {
      if (command === "read_canvas_document") return sent?.includePreview ? { content: disk, preview: drafted, owner: "agent", merges: true } : disk;
      if (sent?.previous !== disk) throw Error("Canvas changed on disk");
      disk = String(sent?.content);
    });
    const session = new CanvasSession(file);
    await within(session.load(), 8000);
    expect(SaveWorker.instances).toHaveLength(1);
    expect(SaveWorker.instances[0].terminated).toBe(true);
    expect(session.get()).toMatchObject({ error: "", previewOwner: "agent" });
    expect(session.get().preview!.elements[0].name).toBe("Drafted");
    session.change(background("red"));
    await within(session.flush(), 1000);
    expect(readDocument(disk).pages[0].background).toBe("red");
  });

  it("saves once, though its answer comes in the end", async () => {
    const client = new CanvasSaveClient(disk, readDocument(disk));
    const doc = readDocument(disk);
    const [worker] = SaveWorker.instances;
    silent = ["prepare"];
    await within(client.save(args, background("red")(doc)), 8000);
    expect([saves(), worker.terminated]).toEqual([1, true]);
    const saved = disk;
    for (let id = 1; id < 9; id++) worker.onmessage!({ data: { id, result: { previous: "late", content: "late" } } });
    worker.onmessage!({ data: { id: 2, error: "late" } });
    await vi.advanceTimersByTimeAsync(20_000);
    expect([saves(), disk]).toEqual([1, saved]);
    await within(client.save(args, background("blue")(doc)), 1000);
    expect(readDocument(disk).pages[0].background).toBe("blue");
    expect(saves()).toBe(2);
  });

  it("is given up on while a save is being written, and the save after goes onto that one", async () => {
    const doc = readDocument(disk);
    const client = new CanvasSaveClient(disk, doc);
    await within(client.revision(), 1000);
    let written!: () => void;
    holdWrite = () => new Promise((resolve) => (written = resolve));
    const saving = client.save(args, background("red")(doc));
    await vi.waitFor(async () => {
      await pause();
      expect(written).toBeDefined();
    });
    silent = ["draft"];
    expect(await within(client.draft({ from: "a", to: "b", patches: "[]" }), 8000)).toBeNull();
    written();
    await within(saving, 1000);
    holdWrite = undefined;
    expect(readDocument(disk).pages[0].background).toBe("red");
    await within(client.save(args, background("blue")(doc)), 1000);
    expect(readDocument(disk).pages[0].background).toBe("blue");
  });

  it("gets as long as a large canvas takes", async () => {
    const large = original + " ".repeat(30 << 20);
    const client = new CanvasSaveClient(large, readDocument(large));
    let release!: () => void;
    matchGate = new Promise((resolve) => (release = resolve));
    const matching = client.matches(large);
    await vi.advanceTimersByTimeAsync(20_000);
    release();
    expect(await within(matching, 1000)).toBe(true);
    expect(SaveWorker.instances[0].terminated).toBe(false);
    client.dispose();
  });
});
