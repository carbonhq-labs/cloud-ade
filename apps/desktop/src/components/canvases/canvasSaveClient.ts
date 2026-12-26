import { savedContent, type Document } from "./document";
import { checkOpens } from "./openable";
import {
  canvasPatch,
  canvasRevision,
  inflateCanvasGzip,
  prepareCanvasSave,
  type CanvasSavePayload,
  type CanvasSaveReply,
  type CanvasSaveRequest,
} from "./canvasSave";
import { reuseUnchanged } from "./reuseUnchanged";
import { applyDocumentPatch, DraftText, type DraftReply, type SentDraft } from "./canvasDraft";
import { saveCanvas, type CanvasLocation } from "./canvasWire";

function needsWorker(doc: Document, rawLength = 0) {
  if (rawLength >= 1 << 19 || doc.elements.length >= 1000) return true;
  let remaining = 1 << 18;
  const pending: unknown[] = [doc];
  while (pending.length && remaining > 0) {
    const value = pending.pop();
    if (typeof value === "string") remaining -= value.length;
    else if (value && typeof value === "object") {
      if (Array.isArray(value) && value.length >= 1000) return true;
      for (const child of Object.values(value)) {
        remaining -= 8;
        pending.push(child);
      }
    }
  }
  return remaining <= 0;
}

/** The worker is gone or as good as gone, and the page has to do its work. */
class WorkerLost extends Error {}

const textOf = (saved: string | CanvasSavePayload) =>
  typeof saved === "string" ? saved : saved.gzip ? inflateCanvasGzip(saved.content) : saved.content;

/** How long the worker may take over one request, by the text it has to go through. */
const answerWithin = (chars: number) => 5000 + (chars >> 20) * 1000;

export class CanvasSaveClient {
  private worker?: Worker;
  private ready: Promise<unknown> = Promise.resolve();
  private nextId = 0;
  private pending = new Map<
    number,
    { resolve: (value: CanvasSaveReply) => void; reject: (error: Error) => void; within: number }
  >();
  private overdue?: ReturnType<typeof setTimeout>;
  /** The length of the canvas's text, which most requests go through. */
  private chars: number;
  private failure?: WorkerLost;
  private recovering?: Promise<void>;
  private disabled = false;
  private canSeedFromPrevious = true;
  private backup: string | CanvasSavePayload;
  /** The draft last read, as the worker holds it: what the next step is patched onto. */
  private drafted?: { doc: Document; revision: string };
  /** Holds the draft's text where there is no worker to. */
  private text = new DraftText();
  /** A save on this thread, which a worker started now would not hear of. */
  private savingHere = false;
  constructor(
    private previous: string,
    private mirrored: Document,
    /** The shared service's number for `previous`. Missing, the next read takes the whole canvas. */
    public sharedRevision?: number,
  ) {
    this.backup = previous;
    this.chars = previous.length;
    if (needsWorker(mirrored, previous.length)) this.startWorker();
  }
  private startWorker() {
    if (typeof Worker === "undefined") {
      this.disabled = true;
      return;
    }
    try {
      this.worker = new Worker(new URL("./canvasSave.worker.ts", import.meta.url), { type: "module" });
    } catch {
      this.disabled = true;
      return;
    }
    this.forgetDraftHere();
    const { worker } = this;
    this.worker.onmessage = ({ data }) => {
      // One given up on can still answer, and the page has done that work by now.
      if (worker !== this.worker) return;
      const call = this.pending.get(data.id);
      if (data.error) this.fail(Error(data.error));
      else {
        this.pending.delete(data.id);
        this.watch();
        call?.resolve(data.result);
      }
    };
    this.worker.onerror = () => this.fail(Error("Canvas save worker stopped. Your changes are still open."));
    this.worker.onmessageerror = () => this.fail(Error("Canvas save worker could not read its response."));
    this.ready = this.request({ type: "reset", raw: this.previous })
      .then(() => {
        this.previous = "";
      })
      .catch(() => {
        // A blocked worker must retain the ordinary save path on older WebViews.
        this.dispose();
        this.failure = undefined;
      });
  }
  private fail({ message }: Error) {
    const lost = (this.failure = new WorkerLost(message));
    for (const call of this.pending.values()) call.reject(lost);
    this.pending.clear();
    this.watch();
  }
  /** Times the oldest request alone: the worker takes them in turn, and may be busy with it. */
  private watch() {
    clearTimeout(this.overdue);
    const [oldest] = this.pending.values();
    if (oldest) this.overdue = setTimeout(() => this.fail(Error("Canvas save worker did not answer.")), oldest.within);
  }
  private request(request: CanvasSaveRequest): Promise<CanvasSaveReply> {
    if (this.failure || !this.worker) return Promise.reject(this.failure ?? new WorkerLost("Canvas save worker stopped."));
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const sent = "raw" in request ? request.raw : request.type === "draft" ? ("whole" in request.sent ? request.sent.whole : request.sent.patches) : "";
      this.pending.set(id, { resolve, reject, within: answerWithin(this.chars + (sent?.length ?? 0)) });
      if (this.pending.size === 1) this.watch();
      try {
        this.worker!.postMessage({ id, request });
      } catch (error) {
        this.fail(error instanceof Error ? error : Error(String(error)));
      }
    });
  }
  private forgetDraftHere() {
    this.drafted = undefined;
    this.text.forget();
  }
  /** Takes the worker's place, once: a second call lost with the same worker must not put back a save made since. */
  private async fallback() {
    await (this.recovering ??= this.recover());
    this.failure = undefined;
  }
  private async recover() {
    this.disabled = true;
    this.forgetDraftHere();
    this.worker?.terminate();
    this.worker = undefined;
    this.previous = await textOf(this.backup);
  }
  async matches(raw: string): Promise<boolean> {
    await this.ready;
    try {
      return this.worker
        ? ((await this.request({ type: "matches", raw })) as boolean)
        : raw === this.previous;
    } catch (error) {
      if (!(error instanceof WorkerLost)) throw error;
      await this.fallback();
      return raw === this.previous;
    }
  }
  /** What this client believes is on disk, or nothing where that takes a full read to tell. */
  async revision(): Promise<string | undefined> {
    await this.ready;
    if (!this.worker) return canvasRevision(this.previous);
    return this.request({ type: "revision" }).then((reply) => reply as string | undefined, () => undefined);
  }
  /** The version of the draft this client holds, which the next step can be sent against. */
  get draftRevision() {
    return this.drafted?.revision;
  }
  /**
   * The draft as sent, sharing every layer it leaves alone with the last one or the saved canvas.
   * Null where it does not fit what is held here, and has to be sent whole. The worker reads it
   * whatever the canvas's size, so none is ever parsed on this thread.
   */
  async draft(sent: SentDraft): Promise<Document | null> {
    if ("from" in sent && sent.from === sent.to && sent.to === this.drafted?.revision) return this.drafted.doc;
    if (!this.worker && !this.disabled && this.canSeedFromPrevious && !this.savingHere) this.startWorker();
    await this.ready;
    if (this.failure) await this.fallback();
    const { mirrored, drafted, previous } = this;
    let reply: DraftReply;
    try {
      reply = this.worker
        ? ((await this.request({ type: "draft", sent })) as DraftReply)
        : await this.text.take(sent, { raw: previous, revision: () => canvasRevision(previous), doc: mirrored });
    } catch (error) {
      if (!(error instanceof WorkerLost)) throw error;
      await this.fallback();
      return "whole" in sent ? this.draft(sent) : null;
    }
    this.drafted = undefined;
    if ("invalid" in reply) throw Error(reply.invalid);
    if ("stale" in reply) return null;
    if (reply.over !== null && reply.over !== drafted?.revision) {
      if (this.worker) await this.request({ type: "forgetDraft" }).catch(() => {});
      else this.text.forget();
      return "whole" in sent ? this.draft(sent) : null;
    }
    const over = reply.over === null ? mirrored : drafted!.doc;
    // A changed layer comes over whole, and the image in it is one the page already has.
    const doc = reuseUnchanged(over, applyDocumentPatch(over, reply.patch));
    if (reply.revision) this.drafted = { doc, revision: reply.revision };
    return doc;
  }
  /** The exact text of the draft held, for the client that takes over when the canvas under it is saved anew. */
  async draftText(): Promise<string | null> {
    if (!this.worker) return this.text.text();
    return this.request({ type: "draftText" }).then((reply) => reply as string | null, () => null);
  }
  /** Lets go of a draft that has ended, or that must next come whole. */
  forgetDraft() {
    if (!this.drafted) return;
    this.forgetDraftHere();
    if (this.worker) void this.request({ type: "forgetDraft" }).catch(() => {});
  }
  /** A save landing right on top of `previous` merged nobody else's edits, so the service holds exactly what was sent. */
  private saved(reply: unknown) {
    const revision = (reply as { revision?: number } | null | undefined)?.revision;
    this.sharedRevision = this.sharedRevision !== undefined && revision === this.sharedRevision + 1 ? revision : undefined;
  }
  async rebase(raw: string) {
    this.sharedRevision = undefined;
    await this.ready;
    if (this.failure) await this.fallback();
    try {
      if (this.worker) await this.request({ type: "previous", raw });
      else this.previous = raw;
    } catch (error) {
      if (!(error instanceof WorkerLost)) throw error;
      await this.fallback();
      this.previous = raw;
    }
    // After Keep Mine, the disk revision can describe a different document from the local mirror.
    this.canSeedFromPrevious = false;
    this.backup = raw;
    this.chars = raw.length;
  }
  /** Saves `doc`, or `raw` where given, the damaged file `doc` was repaired from. */
  async save(args: CanvasLocation, doc: Document, raw?: string): Promise<void> {
    if (!this.worker && !this.disabled && this.canSeedFromPrevious && needsWorker(doc, this.previous.length)) this.startWorker();
    await this.ready;
    if (this.failure) await this.fallback();
    if (!this.worker) {
      if (raw === undefined) checkOpens(doc);
      const content = raw ?? savedContent(this.previous, doc);
      this.savingHere = true;
      try {
        const reply = await saveCanvas(args, await prepareCanvasSave(this.previous, content), async () => ({
          previous: this.previous,
          content,
        }));
        this.saved(reply);
      } finally {
        this.savingHere = false;
      }
      this.previous = content;
      this.backup = content;
      this.mirrored = doc;
      this.canSeedFromPrevious = true;
      return;
    }
    const { worker } = this;
    const patch = canvasPatch(this.mirrored, doc);
    const preparing = this.request({ type: "prepare", patch, raw });
    // The worker has applied the patch even if encoding or the disk write later fails.
    this.mirrored = doc;
    let payload: CanvasSavePayload;
    try {
      payload = (await preparing) as CanvasSavePayload;
    } catch (error) {
      if (!(error instanceof WorkerLost)) throw error;
      await this.fallback();
      return this.save(args, doc, raw);
    }
    try {
      this.saved(await saveCanvas(args, payload, () => this.request({ type: "plain" }) as Promise<CanvasSavePayload>));
    } catch (error) {
      // Only asking for the plain text fails so, and nothing was sent before it.
      if (!(error instanceof WorkerLost)) throw error;
      await this.fallback();
      return this.save(args, doc, raw);
    }
    this.backup = payload;
    this.chars = Math.max(this.chars, payload.content.length);
    if (this.worker !== worker) {
      // Given up on during the write, so what took its place still holds the text from before it.
      await this.recovering;
      this.previous = await textOf(payload);
      return;
    }
    try {
      await this.request({ type: "commit" });
    } catch (error) {
      if (!(error instanceof WorkerLost)) throw error;
    }
  }
  dispose() {
    this.disabled = true;
    this.forgetDraftHere();
    this.worker?.terminate();
    this.worker = undefined;
    this.fail(Error("Canvas save worker closed."));
  }
}
