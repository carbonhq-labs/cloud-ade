import { editedSlot } from "./layerEdit";
import { canvasContent, savedContent } from "./model.js";
import { checkOpens, openDocument } from "./openable";
import type { Document, Layer } from "./document";
import { DraftText, type DraftReply, type SentDraft } from "./canvasDraft";

export type CanvasSavePayload = { previous: string; content: string; gzip?: boolean };
export type CanvasPatch = {
  keys: string[];
  values: [string, unknown][];
  arrays: [string, { length: number; entries: [number, unknown][] }][];
};

// Reference comparisons keep a one-layer edit from cloning every untouched layer into the worker.
export function canvasPatch(before: Document, after: Document): CanvasPatch {
  const old = before as unknown as Record<string, unknown>;
  const next = after as unknown as Record<string, unknown>;
  const patch: CanvasPatch = { keys: Object.keys(next), values: [], arrays: [] };
  for (const key of patch.keys) {
    const a = old[key],
      b = next[key];
    if (a === b) continue;
    if (Array.isArray(a) && Array.isArray(b)) {
      const entries: [number, unknown][] = [];
      const slot = key === "elements" ? editedSlot(before.elements, after.elements) : undefined;
      if (slot !== undefined) entries.push([slot, b[slot]]);
      else for (let i = 0; i < b.length; i++) if (a[i] !== b[i]) entries.push([i, b[i]]);
      patch.arrays.push([key, { length: b.length, entries }]);
    } else patch.values.push([key, b]);
  }
  return patch;
}

export function applyCanvasPatch(doc: Document, patch: CanvasPatch): Document {
  const values = new Map(patch.values);
  const arrays = new Map(patch.arrays);
  const previous = doc as unknown as Record<string, unknown>;
  return Object.fromEntries(
    patch.keys.map((key) => {
      if (values.has(key)) return [key, values.get(key)];
      const delta = arrays.get(key);
      const value = previous[key];
      if (delta && Array.isArray(value)) {
        // A draft's document can share this list.
        const list = value.slice(0, delta.length);
        for (const [index, item] of delta.entries) list[index] = item;
        return [key, list];
      }
      return [key, value];
    }),
  ) as Document;
}

export const maxCanvasBytes = 256 << 20;

// The server accepts one 16 MiB WebSocket frame per command. Include the envelope and the next save’s revision.
export async function checkCanvasImportSize(doc: Document, location: import("./canvasWire").CanvasLocation,
  compressedSave = typeof CompressionStream !== "undefined" && !!globalThis.crypto?.subtle) {
  const blob = new Blob([canvasContent(doc)]);
  const frameLimit = 16 << 20;
  if (blob.size > maxCanvasBytes) throw Error("This import exceeds the 256 MiB canvas document limit.");
  const envelope = (cmd: string) => new Blob([JSON.stringify({
    id: "18446744073709551615", cmd, args: { ...location, previous: "", content: "" },
  })]).size;
  // JSON escaping takes at most six bytes per source byte, even on the plain two-copy save path.
  if (blob.size * 12 + envelope("save_canvas_document") <= frameLimit) return;
  const tooLarge = () => Error("These files would make this canvas too large to save. Choose smaller files.");
  if (!compressedSave) {
    const escaped = new Blob([JSON.stringify(await blob.text())]).size - 2;
    if (2 * escaped + envelope("save_canvas_document") > frameLimit) throw tooLarge();
    return;
  }
  const reader = blob.stream().pipeThrough(new CompressionStream("gzip")).getReader();
  const overhead = envelope("save_canvas_document_gzip") + 64;
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    bytes += value.byteLength;
    if (4 * Math.ceil(bytes / 3) + overhead > frameLimit) {
      await reader.cancel();
      throw tooLarge();
    }
  }
}

/** The server's name for this exact file content, or nothing where the page has no crypto. */
export async function canvasRevision(raw: string | Uint8Array) {
  if (!globalThis.crypto?.subtle) return undefined;
  const bytes = typeof raw === "string" ? new TextEncoder().encode(raw) : (raw as Uint8Array<ArrayBuffer>);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function prepareCanvasSave(
  previous: string,
  content: string,
  revision = () => canvasRevision(previous),
): Promise<CanvasSavePayload> {
  if (
    previous.length + content.length < 1 << 20 ||
    typeof CompressionStream === "undefined" ||
    !globalThis.crypto?.subtle
  )
    return { previous, content };
  const [digest, data] = await Promise.all([
    revision(),
    new Response(new Blob([content]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer(),
  ]);
  const bytes = new Uint8Array(data);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return {
    previous: digest!,
    content: btoa(binary),
    gzip: true,
  };
}

export async function inflateCanvasGzip(base64: string) {
  const binary = atob(base64);
  const compressed = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) compressed[i] = binary.charCodeAt(i);
  return new Response(new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
}

export type CanvasSaveRequest =
  | { type: "reset"; raw: string }
  /** `raw` is saved in place of the document's own text, to put a damaged file back as it was. */
  | { type: "prepare"; patch: CanvasPatch; raw?: string }
  | { type: "commit" }
  | { type: "previous"; raw: string }
  | { type: "matches"; raw: string }
  | { type: "revision" }
  | { type: "plain" }
  | { type: "draft"; sent: SentDraft }
  | { type: "draftText" }
  | { type: "forgetDraft" };
export type CanvasSaveReply = CanvasSavePayload | DraftReply | string | boolean | null | undefined;

export class CanvasSaveState {
  private doc!: Document;
  private previous = "";
  private content = "";
  private revision?: Promise<string | undefined>;
  private draft = new DraftText();
  // Asked for after each save and again by the next one, so one hash serves both.
  private previousRevision = () => (this.revision ??= canvasRevision(this.previous));
  private setPrevious(raw: string) {
    this.previous = raw;
    this.revision = undefined;
  }
  async request(request: CanvasSaveRequest): Promise<CanvasSaveReply> {
    switch (request.type) {
      case "reset":
        this.doc = openDocument(request.raw).doc;
        this.setPrevious(request.raw);
        return;
      case "prepare":
        this.doc = applyCanvasPatch(this.doc, request.patch);
        if (request.raw === undefined) {
          // A throw ends this worker, so no later patch builds on a document that failed here.
          const edited = (name: string) => (request.patch.arrays.find(([key]) => key === name)?.[1].entries ?? []).map(([, item]) => item);
          checkOpens(this.doc, edited("elements") as Layer[], edited("pages") as Document["pages"]);
        }
        this.content = request.raw ?? savedContent(this.previous, this.doc);
        return prepareCanvasSave(this.previous, this.content, this.previousRevision);
      case "commit":
        this.setPrevious(this.content);
        return;
      case "previous":
        this.setPrevious(request.raw);
        return;
      case "matches":
        return this.previous === request.raw;
      case "revision":
        return this.previousRevision();
      case "plain":
        return { previous: this.previous, content: this.content };
      case "draft":
        return this.draft.take(request.sent, { raw: this.previous, revision: this.previousRevision, doc: this.doc });
      case "draftText":
        return this.draft.text();
      case "forgetDraft":
        this.draft.forget();
        return;
    }
  }
}
