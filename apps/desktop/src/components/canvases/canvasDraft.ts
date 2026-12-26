import { canvasRevision, inflateCanvasGzip } from "./canvasSave";
import { reuseUnchanged } from "./reuseUnchanged";
import { openDocument } from "./openable";
import type { Document } from "./document";

/** A draft as the server sends it: whole, or as what changed since the version at `from`. Large text comes gzipped. */
export type SentDraft = { whole: string } | { from: string; to: string; patches: string };

/** Changes to a text in order: where in its bytes, how many go, and what takes their place. */
type TextChange = [at: number, removed: number, inserted: string];

/**
 * What a draft changed in a document, by reference: `rows` rebuilds each list out of runs of the
 * old one and the rows that are new, so an untouched layer never crosses from the worker.
 */
export type DocumentPatch = {
  keys: string[];
  values: [string, unknown][];
  rows: [string, (object | [from: number, to: number])[]][];
};

/**
 * `stale` asks for the whole draft. `over` is the version of the draft the patch is for, or null for
 * the saved canvas. No `patch` is no change to it.
 */
export type DraftReply =
  | { stale: true }
  | { invalid: string }
  | { over: string | null; patch: DocumentPatch | null; revision?: string };

/** The canvas under a draft: its exact text, and the document this side holds for it. */
type Saved = { raw: string; revision(): Promise<string | undefined>; doc: Document };

const isRows = (value: unknown): value is object[] => Array.isArray(value) && value.every((row) => row && typeof row === "object" && !Array.isArray(row));

export function documentPatch(before: Document, after: Document): DocumentPatch | null {
  if (before === after) return null;
  const old = before as unknown as Record<string, unknown>;
  const next = after as unknown as Record<string, unknown>;
  const patch: DocumentPatch = { keys: Object.keys(next), values: [], rows: [] };
  for (const key of patch.keys) {
    const [a, b] = [old[key], next[key]];
    if (a === b) continue;
    if (!isRows(a) || !isRows(b)) {
      patch.values.push([key, b]);
      continue;
    }
    const at = new Map(a.map((row, i) => [row, i]));
    const rows: DocumentPatch["rows"][number][1] = [];
    for (const row of b) {
      const i = at.get(row);
      const last = rows[rows.length - 1];
      if (i === undefined) rows.push(row);
      else if (Array.isArray(last) && last[1] === i) last[1]++;
      else rows.push([i, i + 1]);
    }
    patch.rows.push([key, rows]);
  }
  return patch;
}

/** `doc` with the patch applied. Untouched rows are the same objects, and `doc` itself is left alone. */
export function applyDocumentPatch(doc: Document, patch: DocumentPatch | null): Document {
  if (!patch) return doc;
  const old = doc as unknown as Record<string, unknown>;
  const values = new Map(patch.values);
  const rows = new Map(patch.rows);
  return Object.fromEntries(
    patch.keys.map((key) => {
      if (values.has(key)) return [key, values.get(key)];
      const from = old[key] as object[];
      return [key, rows.get(key)?.flatMap((row) => (Array.isArray(row) ? from.slice(row[0], row[1]) : [row])) ?? from];
    }),
  ) as unknown as Document;
}

function applyTextChanges(before: Uint8Array, changes: TextChange[]): Uint8Array | null {
  const encoder = new TextEncoder();
  const inserted = changes.map((change) => encoder.encode(change[2]));
  const size = changes.reduce((n, change, i) => n - change[1] + inserted[i].length, before.length);
  if (size < 0) return null;
  const out = new Uint8Array(size);
  let read = 0,
    written = 0;
  for (const [i, [at, removed]] of changes.entries()) {
    if (at < read || at + removed > before.length) return null;
    out.set(before.subarray(read, at), written);
    written += at - read;
    out.set(inserted[i], written);
    written += inserted[i].length;
    read = at + removed;
  }
  out.set(before.subarray(read), written);
  return out;
}

const decode = (wire: string) => (wire.startsWith("gzip:") ? inflateCanvasGzip(wire.slice(5)) : wire);

/**
 * The draft as its own exact text, kept so a step can be put onto it. Runs in the save worker, so
 * the page never parses a draft. Nothing is answered from a text whose hash is not the server's.
 */
export class DraftText {
  /** Only ever a draft with a hash: without one no step can name it, and each comes whole. */
  private held?: { bytes: Uint8Array; revision: string; doc: Document };

  forget() {
    this.held = undefined;
  }

  text() {
    return this.held ? new TextDecoder().decode(this.held.bytes) : null;
  }

  async take(sent: SentDraft, saved: Saved): Promise<DraftReply> {
    const { held } = this;
    this.held = undefined;
    const whole = "whole" in sent;
    try {
      const bytes = whole ? new TextEncoder().encode(await decode(sent.whole)) : await this.step(sent, held, saved);
      const revision = bytes && (await canvasRevision(bytes));
      if (!bytes || (!whole && revision !== sent.to)) return { stale: true };
      const before = held?.doc ?? saved.doc;
      const doc = reuseUnchanged(before, openDocument(new TextDecoder().decode(bytes)).doc);
      if (revision) this.held = { bytes, revision, doc };
      return { over: held?.revision ?? null, patch: documentPatch(before, doc), revision: revision || undefined };
    } catch (error) {
      return whole ? { invalid: String(error) } : { stale: true };
    }
  }

  private async step(sent: Extract<SentDraft, { from: string }>, held: DraftText["held"], saved: Saved) {
    let bytes: Uint8Array | null = null;
    if (held?.revision === sent.from) bytes = held.bytes;
    else if ((await saved.revision()) === sent.from) bytes = new TextEncoder().encode(saved.raw);
    for (const changes of JSON.parse(await decode(sent.patches)) as TextChange[][]) bytes = bytes && applyTextChanges(bytes, changes);
    return bytes;
  }
}
