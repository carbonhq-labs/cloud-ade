import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { watchDocs } from "@/lib/servers";
import { canvasKey, canvasPath, type CanvasFile } from "@/lib/canvasFile";
import { listen, qualify, serverOfPath } from "@/lib/transport";
import { readCanvas, readCanvasWithPreview, settleCanvasDraft, sharedCanvas, stopCanvasDraft } from "./canvasWire";
import { checkCanvasImportSize } from "./canvasSave";
import { CanvasSaveClient } from "./canvasSaveClient";
import { crossesLock, draftLock, HELD, type DraftLock } from "./draftLock";
import { mergeDraft, mergeEdits } from "./draftMerge";
import { editRefusal, openDocument } from "./openable";
import { reuseUnchanged } from "./reuseUnchanged";
import { duplicateLayer, type Document, type Layer } from "./document";

type Snapshot = {
  doc: Document | null;
  preview: Document | null;
  /** The session drafting `preview`, where the server says. */
  previewOwner: string | null;
  /** An unfinished draft its agent left for the reader. Without a `preview`, the canvas has changed since and it can only be discarded. */
  waiting: string | null;
  /** Whether the draft survives the reader's edits. Not on an older server, so there the whole canvas locks. */
  merges: boolean;
  /** `doc` is on the board ahead of a draft still being put onto it. What the draft holds is not known yet, so all of it is held. */
  joining: boolean;
  error: string;
  saving: boolean;
  conflict: boolean;
  /** What was repaired to open the file, and where the layers it lost can still be had, a sentence each. */
  repairs: readonly string[];
  /** Why the last edit was turned down. The document is still the one before it. */
  refused: string;
};
const NONE: readonly string[] = [];
const open = new Map<string, CanvasSession>();

/// Canvases no editor shows any more, oldest first, kept parsed with their save worker: switching
/// back paints at once, and the read that follows compares rather than parses. Released, a 30MB
/// canvas was read and parsed again on every switch (#400).
const parked: CanvasSession[] = [];
const PARKED_COUNT = 3;
const PARKED_CHARS = 64 << 20;
// Unviewed this long, a parked canvas goes too, which also lets go of one whose project left.
const PARKED_MS = 10 * 60_000;

function trimParked() {
  let chars = parked.reduce((n, s) => n + s.chars, 0);
  while (parked.length > PARKED_COUNT || (parked.length && chars > PARKED_CHARS)) {
    const oldest = parked.shift()!;
    chars -= oldest.chars;
    oldest.drop();
  }
}

/// Lets every parked canvas go, worker and all.
export function releaseParkedCanvases() {
  while (parked.length) parked.shift()!.drop();
}

/** Says that undo brings back the layers `doc` lost from `before`, the document the canvas showed until then. */
function undoHolds(before: Document, doc: Document) {
  const ids = new Set(doc.elements.map((l) => l.id));
  const lost = before.elements.filter((l) => !ids.has(l.id));
  if (!lost.length) return [];
  return [`Undo brings back ${lost.length > 3 ? lost.length + " layers" : lost.map((l) => `“${l.name}”`).join(", ")}.`];
}

/** The notice for `repairs`: the first few, then what is true of the file now. */
function said(repairs: string[], ...after: string[]): readonly string[] {
  if (!repairs.length) return NONE;
  const more = repairs.length > 4 ? [`There were ${repairs.length - 4} more repairs.`] : [];
  return [...repairs.slice(0, 4), ...more, ...after];
}

const watchedCanvases = new Map<symbol, string>();
const updateCanvasWatch = () => watchDocs("canvas", [...new Set(watchedCanvases.values())]);

export class CanvasSession {
  private snapshot: Snapshot = { doc: null, preview: null, previewOwner: null, waiting: null, merges: false, joining: false, error: "", saving: false, conflict: false, repairs: NONE, refused: "" };
  private listeners = new Set<() => void>();
  private writer: CanvasSaveClient | null = null;
  private persisted: Document | null = null;
  private conflictRevision: string | null = null;
  private timer?: ReturnType<typeof setTimeout>;
  private group: string | Element | null = null;
  private input: Element | null = null;
  private groupedAt = 0;
  private reading: Promise<void> | null = null;
  private writing: Promise<void> | null = null;
  private refreshAgain = false;
  /** A read skipped over unsaved edits, which may have been the only word of the draft ending. */
  private missedRead = false;
  /** The server was out of reach, so the next read takes the whole draft rather than what changed. */
  private wholeDraft = false;
  private held?: { doc: Document; preview: Document; lock: DraftLock };
  private history: Document[] = [];
  private future: Document[] = [];
  /** History entries an outside change followed, rather than one of the reader's edits. */
  private outside = new WeakSet<Document>();
  /** The damaged file each repaired document was read from. Undoing back to one saves that file again. */
  private damaged = new WeakMap<Document, string>();
  private saves = 0;
  private loading = false;
  private discardingDraft = false;
  private archived = false;
  /** The saved file's length, what parking it costs. */
  chars = 0;
  private expiry?: ReturnType<typeof setTimeout>;
  constructor(public file: CanvasFile) {}
  private key() {
    return (this.archived ? "archive:" : "") + canvasKey(this.file);
  }
  relocate(file: CanvasFile, archived: boolean) {
    open.delete(this.key());
    this.file = file;
    this.archived = archived;
    open.set(this.key(), this);
    if (this.reading) this.refreshAgain = true;
    if (this.snapshot.doc !== this.persisted && !this.snapshot.conflict) void this.flush();
  }
  get = () => this.snapshot;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    clearTimeout(this.expiry);
    const at = parked.indexOf(this);
    if (at >= 0) parked.splice(at, 1);
    return () => {
      this.listeners.delete(fn);
      queueMicrotask(() => {
        if (!this.listeners.size) {
          if (this.timer) void this.flush();
          // The turned-down edit is over once its editor closes; what was repaired still holds.
          this.update({ refused: "" });
        }
        this.release();
      });
    };
  };
  private release() {
    const key = this.key();
    if (
      !this.listeners.size &&
      !this.loading &&
      !this.reading &&
      !this.writing &&
      this.snapshot.doc === this.persisted &&
      open.get(key) === this
    ) {
      if (!this.snapshot.doc) return this.drop();
      const at = parked.indexOf(this);
      if (at >= 0) parked.splice(at, 1);
      parked.push(this);
      clearTimeout(this.expiry);
      this.expiry = setTimeout(() => {
        const at = parked.indexOf(this);
        if (at >= 0) parked.splice(at, 1).forEach((s) => s.drop());
      }, PARKED_MS);
      trimParked();
    }
  }
  /** Forgets the session, so the next open reads the file again. */
  drop() {
    clearTimeout(this.expiry);
    const key = this.key();
    if (open.get(key) === this) open.delete(key);
    this.writer?.dispose();
    this.writer = null;
  }
  private update(change: Partial<Snapshot>) {
    // A save starting while the edit already said "saving" changes nothing, and publishing it
    // anyway re-rendered the whole editor once per save.
    if ((Object.keys(change) as (keyof Snapshot)[]).every((key) => this.snapshot[key] === change[key])) return;
    this.snapshot = { ...this.snapshot, ...change };
    this.listeners.forEach((fn) => fn());
  }
  private args() {
    const { project: projectPath, folder, name } = this.file;
    return { projectPath, folder, name, archived: this.archived };
  }
  /**
   * Watches the file for saves made elsewhere. `armed` settles once the watch is in place; the
   * caller reads after it, so no save can land unseen between its read and the watch.
   */
  watchFile() {
    if (sharedCanvas(this.file.project)) {
      const timer = setInterval(() => {
        if (document.visibilityState === "visible" && !this.reading && !this.writing) void this.load(true);
      }, 1500);
      return { armed: Promise.resolve(), stop: () => clearInterval(timer) };
    }
    const owner = Symbol();
    const path = canvasPath(this.file);
    let active = true;
    const refresh = () => {
      if (active && canvasPath(this.file) === path) void this.load(true);
    };
    const arm = async () => {
      if (!active) return;
      watchedCanvases.set(owner, path);
      await updateCanvasWatch();
    };
    const changed = listen<string>("doc_changed", ({ payload }) => {
      if (payload === path) refresh();
    });
    // A reconnect may have missed saves while the server was out of reach.
    const reconnect = listen("live_state", ({ server }) => {
      if (server !== serverOfPath(path)) return;
      this.wholeDraft = true;
      void arm().then(refresh);
    });
    const armed = Promise.all([changed, reconnect]).then(arm);
    return {
      armed,
      stop: () => {
        active = false;
        watchedCanvases.delete(owner);
        void updateCanvasWatch();
        void changed.then(off => off());
        void reconnect.then(off => off());
      },
    };
  }
  async load(refresh = false): Promise<void> {
    if (this.reading) {
      if (refresh) {
        this.refreshAgain = true;
        return this.reading;
      }
      await this.reading;
      return this.load(false);
    }
    if (this.writing) {
      await this.writing;
      return this.load(refresh);
    }
    this.reading = this.read(refresh).then(() => (this.snapshot.joining && !refresh ? this.read(true) : undefined)).finally(() => {
      this.reading = null;
      this.refreshIfQueued();
      this.release();
    });
    return this.reading;
  }
  reload(discardFocusedDraft: () => void) {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.discardingDraft = true;
    try {
      discardFocusedDraft();
    } finally {
      this.discardingDraft = false;
    }
    return this.load();
  }
  async synchronize() {
    if (this.snapshot.doc !== this.persisted || this.writing) await this.flush();
    while (this.reading) await this.reading;
    await this.load(true);
    if (this.snapshot.error || this.snapshot.conflict) throw Error(this.snapshot.error || "Canvas has unsaved conflicts.");
    if (this.snapshot.doc !== this.persisted) throw Error("Canvas changed during the command. Try again.");
  }
  private async read(refresh: boolean) {
    const key = this.key();
    const before = this.snapshot.doc;
    if (refresh) {
      if (before !== this.persisted || this.snapshot.conflict) {
        this.missedRead = true;
        return;
      }
    } else this.loading = true;
    const writer = this.writer;
    const saves = this.saves;
    let opened: CanvasSaveClient | null = null;
    /** Whether this read is of a canvas that has moved on since, which it checks after every wait. */
    const overtaken = () => {
      if (key !== this.key()) return true;
      if (!refresh) return false;
      if (this.loading || this.writing || before !== this.snapshot.doc || before !== this.persisted) return (this.missedRead = true);
      // An edit undone and saved during the read leaves the same document over older content.
      return saves !== this.saves && (this.refreshAgain = true);
    };
    const whole = this.wholeDraft;
    this.wholeDraft = false;
    let landed = false;
    try {
      const known = refresh && before && writer ? writer : undefined;
      let result = await readCanvasWithPreview(this.args(), known, whole, !refresh);
      let drafted: Document | null = null;
      if (result.draft && "from" in result.draft) {
        drafted = writer && (await writer.draft(result.draft));
        // Steps from a version this editor does not hold. Nothing was made of them.
        if (!drafted) result = await readCanvasWithPreview(this.args(), known, true);
      }
      const raw = result.content;
      const unchanged = raw === null || (refresh && before && await this.writer?.matches(raw));
      if (overtaken()) return;
      const read = unchanged ? null : openDocument(raw);
      const doc = read && refresh && before ? reuseUnchanged(before, read.doc) : (read?.doc ?? null);
      if (doc) opened = new CanvasSaveClient(raw!, doc, result.sharedRevision);
      if (result.draft && "whole" in result.draft) {
        drafted = await (opened ?? writer!).draft(result.draft);
        if (overtaken()) return;
      } else if (drafted && opened) {
        // Handed over, or the next read would be sent the draft again.
        const text = await writer!.draftText();
        if (text !== null) drafted = (await opened.draft({ whole: text })) ?? drafted;
        if (overtaken()) return;
      } else if (!result.draft) writer?.forgetDraft();
      landed = true;
      // Sharing what it can with the board's last one: a draft that says the same thing stays the same object.
      const over = doc ?? before!;
      const shown = drafted && reuseUnchanged(this.snapshot.preview ?? over, drafted);
      const { owner: previewOwner, waiting, merges, joining } = result;
      const typing = refresh && shown && merges ? this.typingIn?.(this.lockOver(over, shown), over, shown) : undefined;
      if (!doc) {
        if (this.saveTyping(typing)) return;
        if (writer) writer.sharedRevision = result.sharedRevision;
        this.update({ preview: shown, previewOwner, waiting, merges, joining: false, error: "" });
        return;
      }
      const { repairs } = read!;
      this.holdDamage(doc, raw!, repairs);
      const repaired = said(repairs, ...(refresh && before ? undoHolds(before, doc) : []),
        "The file changes only when you edit it, and undoing your edits puts the damaged version back.");
      this.persisted = doc;
      this.writer?.dispose();
      this.writer = opened!;
      opened = null;
      this.chars = raw!.length;
      if (!refresh) this.history = [];
      else if (before && doc !== before) {
        this.outside.add(before);
        this.remember(before);
      }
      if (doc !== before) this.future = [];
      this.group = null;
      this.conflictRevision = null;
      if (typing) {
        // The typing goes onto the file as it is now, still under the draft that left it free.
        const preview = this.carried(doc);
        flushSync(() => this.update({ doc, preview, repairs: repaired }));
        if (this.saveTyping(typing)) return;
      }
      flushSync(() => this.update({ doc, preview: shown, previewOwner, waiting, merges, joining, error: "", conflict: false, saving: false, repairs: repaired, refused: "" }));
    } catch (err) {
      if (key === this.key() && (!refresh || before === this.snapshot.doc)) this.update({ error: String(err) });
    } finally {
      opened?.dispose();
      if (!landed) this.wholeDraft ||= whole;
      if (!refresh) this.loading = false;
    }
  }
  /** Answers the draft on the board. The read after it shows what the server has, refused or not. */
  async settleDraft(keep: boolean) {
    const { waiting, merges } = this.snapshot;
    if (!waiting) return;
    // The server keeps the draft onto the file, so an edit still waiting to save has to be in it.
    if (keep && merges) await this.flushForAgent();
    try {
      await settleCanvasDraft(this.args(), waiting, keep);
    } finally {
      await this.load(true);
      while (this.reading) await this.reading;
    }
    // That read is skipped over an unsaved edit or a conflict, which would leave the answered
    // draft on the board. Cleared after it, or Keep would show the canvas from before the draft.
    if (this.snapshot.waiting === waiting) this.update({ preview: null, previewOwner: null, waiting: null });
  }
  /** Set or cleared on every read: `doc` may be the one already open, over a file repaired since. */
  private holdDamage(doc: Document, raw: string, repairs: readonly string[]) {
    if (repairs.length) this.damaged.set(doc, raw);
    else this.damaged.delete(doc);
  }
  dismiss(notice: "repairs" | "refused") {
    this.update(notice === "repairs" ? { repairs: NONE } : { refused: "" });
  }
  /** Stops the agent drafting on the board. The draft then waits for `settleDraft`. */
  async stopDraft() {
    try {
      await stopCanvasDraft(this.args());
    } finally {
      await this.load(true);
      while (this.reading) await this.reading;
    }
  }
  /** Set by the editor: how to end the reader's typing where this lock is about to take what they type in. */
  typingIn?: (lock: DraftLock, saved: Document, draft: Document) => (() => void) | undefined;
  /** Ends typing a draft would cut short. True where that made an edit, so the draft waits for it to save. */
  private saveTyping(end: (() => void) | undefined) {
    const { doc } = this.snapshot;
    end?.();
    if (this.snapshot.doc === doc) return false;
    this.missedRead = true;
    return true;
  }
  /** What the draft on the board holds, or null with none, or one that locks the whole canvas. */
  lock(): DraftLock | null {
    const { doc, preview, merges } = this.snapshot;
    return doc && preview && merges ? this.lockOver(doc, preview) : null;
  }
  private lockOver(doc: Document, preview: Document) {
    if (this.held?.doc !== doc || this.held.preview !== preview) this.held = { doc, preview, lock: draftLock(doc, preview) };
    return this.held.lock;
  }
  /**
   * Takes an edit made on `base`, the document the board showed, and refuses it with false. Over a
   * draft that is the draft, so what the edit changed is put on the reader's own document.
   */
  edit(next: Document, base: Document, group?: string) {
    const { doc, preview } = this.snapshot;
    if (!doc || base !== (preview ?? doc)) return false;
    const lock = this.lock();
    if (next === base) return true;
    if (preview && (!lock || crossesLock(lock, preview, next))) return false;
    const edited = preview ? mergeDraft(preview, next, doc) : next;
    this.change(() => edited, group, next);
    // A token only the draft has went into the file as its value, which reads as the draft's change
    // until the server's merge is on the board.
    if (lock && (this.lock()?.roots.size ?? 0) > lock.roots.size) this.missedRead = true;
    return this.snapshot.doc === edited;
  }
  private refreshIfQueued() {
    if (!this.refreshAgain) return;
    this.refreshAgain = false;
    void this.load(true);
  }
  groupInput(input: Element) {
    this.input = input;
    queueMicrotask(() => {
      if (this.input === input) this.input = null;
    });
  }
  private remember(doc: Document) {
    this.history.push(doc);
    if (this.history.length <= 80) return;
    // An agent saving a hundred times folds into fewer steps before it costs the reader one.
    const run = this.history.findIndex((entry, i) => i > 0 && this.outside.has(entry) && this.outside.has(this.history[i - 1]));
    this.history.splice(Math.max(run, 0), 1);
  }
  change = (apply: (doc: Document) => Document, group?: string | Element, preview?: Document) => {
    const old = this.snapshot.doc;
    if (!old || this.loading || this.discardingDraft || this.snapshot.joining) return;
    const doc = apply(old);
    if (old === doc) return;
    const refused = editRefusal(old, doc);
    if (refused) return this.update({ refused });
    const key = group ?? this.input;
    const now = Date.now();
    if (!key || key !== this.group || now - this.groupedAt > 500) {
      this.remember(old);
    }
    this.group = key;
    this.groupedAt = now;
    this.future = [];
    this.replace(doc, preview);
  };
  async importLayers(page: string, parent: string | null, layers: Layer[]) {
    // Files dropped together can go into different frames, each named on its own layer.
    const own = new Set(layers.map(l => l.id));
    const parents = new Set([parent, ...layers.map(l => l.parent)].filter(id => id !== null && !own.has(id)));
    await this.checkedLayerEdit(doc => {
      if (!doc.pages.some(p => p.id === page) ||
          [...parents].some(id => !doc.elements.some(l => l.id === id && l.kind === "Frame" && l.page === page))) {
        throw Error("The import destination has been removed or moved.");
      }
      return { elements: [...doc.elements, ...layers], value: undefined };
    });
  }
  duplicate(id: string) {
    return this.checkedLayerEdit(doc => {
      const { elements, copies } = duplicateLayer(doc, { id });
      return { elements, value: copies[0].id };
    });
  }
  private refuseDuringDraft() {
    if (this.snapshot.joining) throw Error("Wait for the agent's draft to load before editing layers.");
    if (!this.snapshot.preview || this.snapshot.merges) return;
    throw Error(this.snapshot.waiting ? "Keep or discard the unfinished draft before editing layers." : "Wait for the canvas preview to finish before editing layers.");
  }
  private async checkedLayerEdit<T>(edit: (doc: Document) => { elements: Layer[]; value: T }) {
    for (;;) {
      const { doc: saved, preview } = this.snapshot;
      const doc = preview ?? saved;
      this.refuseDuringDraft();
      if (this.loading || this.discardingDraft || !doc || !this.writer) throw Error("Reopen the canvas to edit its layers.");
      const { elements, value } = edit(doc);
      const next = { ...doc, elements };
      await checkCanvasImportSize(next, this.args());
      this.refuseDuringDraft();
      if (this.snapshot.doc !== saved || this.snapshot.preview !== preview) continue;
      if (this.loading || this.discardingDraft || !this.writer) throw Error("Reopen the canvas to edit its layers.");
      const refused = editRefusal(doc, next);
      if (refused) throw Error(refused);
      if (!this.edit(next, doc)) throw Error(HELD);
      return value;
    }
  }
  /** Whether undo, or redo, has a step to take. Safe to read at render: every history change also publishes a snapshot. */
  canTravel(redo: boolean) {
    return !!this.nextStep(redo);
  }
  /** Whether a draft holds what the next step would change, so it waits for the draft to end. */
  stepHeld(redo: boolean) {
    const next = (redo ? this.future : this.history).at(-1);
    const lock = this.lock();
    return !!next && !!lock && crossesLock(lock, this.snapshot.doc!, next);
  }
  private nextStep(redo: boolean) {
    if (this.loading || this.snapshot.joining || !this.snapshot.doc || this.stepHeld(redo)) return;
    return (redo ? this.future : this.history).at(-1);
  }
  travel(redo: boolean) {
    const next = this.nextStep(redo);
    if (!next || !this.snapshot.doc) return;
    (redo ? this.future : this.history).pop();
    this.group = null;
    (redo ? this.history : this.future).push(this.snapshot.doc);
    this.replace(next);
    return true;
  }
  /** The draft over `doc`, which was over the document before it. */
  private carried(doc: Document) {
    const { doc: old, preview, merges } = this.snapshot;
    return old && preview && merges ? mergeDraft(old, preview, doc) : null;
  }
  private replace(doc: Document, shown?: Document) {
    clearTimeout(this.timer);
    const { waiting, previewOwner, conflict } = this.snapshot;
    const preview = this.lock() ? (shown ?? this.carried(doc)) : null;
    this.update({ doc, preview, previewOwner: preview || waiting ? previewOwner : null, saving: !conflict, refused: "" });
    if (!this.snapshot.conflict) this.timer = setTimeout(() => void this.flush(), 250);
  }
  async keepMine() {
    if (this.writing || this.loading || !this.snapshot.conflict) return;
    if (this.conflictRevision === null) {
      this.loading = true;
      try {
        this.conflictRevision = await readCanvas(this.args());
      } catch (err) {
        this.update({ error: String(err) });
        return;
      } finally {
        this.loading = false;
      }
    }
    await this.writer?.rebase(this.conflictRevision);
    this.persisted = null;
    this.conflictRevision = null;
    this.update({ conflict: false });
    await this.flush();
  }
  async flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.writing) return this.writing;
    if (this.loading || this.snapshot.conflict) return;
    if (this.snapshot.joining) {
      // Nothing can be edited yet, so what there is to try again is the read of the draft.
      if (this.reading) return this.reading;
      this.update({ error: "" });
      return this.load(true);
    }
    this.writing = this.saveChanges().finally(() => {
      this.writing = null;
      this.update({ saving: false });
      if (this.missedRead) this.refreshAgain = true;
      this.missedRead = false;
      this.refreshIfQueued();
      this.release();
    });
    return this.writing;
  }
  /** Gives the agent a receipt only after the open canvas has caught up with disk. */
  async flushForAgent() {
    const pending = this.snapshot.doc !== this.persisted || !!this.writing;
    if (pending) await this.flush();
    if (this.snapshot.conflict) throw Error("Resolve the canvas save conflict in the editor and try again.");
    if (this.snapshot.error) throw Error(this.snapshot.error);
    if (!this.snapshot.doc || this.loading || this.snapshot.doc !== this.persisted)
      throw Error("The canvas is still loading or saving. Try again.");
    return pending ? "saved" as const : "clean" as const;
  }
  /**
   * An agent can save its draft while the reader has edits still to save. The two never meet in one
   * frame, so they go together without asking; anything that does meet is still a conflict.
   */
  private async takeSavedDraft() {
    const base = this.persisted;
    if (!base || !this.lock()) return false;
    const raw = await readCanvas(this.args()).catch(() => null);
    if (raw === null || !this.writer) return false;
    await this.writer.rebase(raw);
    // Read after the last wait, so an edit made meanwhile is in the merge.
    const { doc } = this.snapshot;
    const { doc: read, repairs } = openDocument(raw);
    const theirs = reuseUnchanged(base, read);
    this.holdDamage(theirs, raw, repairs);
    const merged = doc && mergeEdits(base, doc, theirs);
    // Not saved where it could not be opened again: the reader is asked instead.
    if (!merged || editRefusal(theirs, merged)) return false;
    const preview = this.carried(merged);
    // Undo from here steps back over somebody else's save, so it must not bring old damage with it.
    this.damaged.delete(doc);
    this.outside.add(doc);
    this.remember(doc);
    this.future = [];
    this.group = null;
    this.persisted = theirs;
    this.missedRead = true;
    this.update({ doc: merged, preview, repairs: said(repairs, "Your edit saves the repaired version.") });
    return true;
  }
  private async saveChanges() {
    this.update({ saving: true, error: "" });
    try {
      while (this.snapshot.doc && this.snapshot.doc !== this.persisted) {
        const doc = this.snapshot.doc;
        const key = this.key();
        try {
          await this.writer!.save(this.args(), doc, this.damaged.get(doc));
        } catch (err) {
          if (key !== this.key()) continue;
          if (String(err).includes("Canvas changed on disk") && (await this.takeSavedDraft())) continue;
          throw err;
        }
        this.persisted = doc;
        this.saves++;
      }
    } catch (err) {
      const error = String(err);
      if (error.includes("Canvas changed on disk")) {
        this.conflictRevision = null;
        this.update({ error, conflict: true });
        this.conflictRevision = await readCanvas(this.args()).catch(() => null);
      } else this.update({ error });
    }
  }
}

export function relocateCanvasDocument(file: CanvasFile, destination: CanvasFile, archived: boolean, restoring = false) {
  const session = open.get((restoring ? "archive:" : "") + canvasKey(file));
  if (!session) return;
  const focused = typeof document === "undefined" ? null : document.activeElement;
  if (focused && focused instanceof HTMLElement && focused.closest<HTMLElement>("[data-canvas-key]")?.dataset.canvasKey === canvasKey(file))
    focused.blur();
  session.relocate(destination, archived);
}

/**
 * Saves an open canvas's pending edits now rather than after the debounce, so an agent command
 * about to read the file sees them. A field still being typed in stays as it is: blurring it
 * would take the reader's focus every time an agent ran a command.
 */
export async function flushCanvasDocument(file: CanvasFile) {
  const session = open.get(canvasKey(file));
  if (!session) return { open: false };
  return { open: true, status: await session.flushForAgent() };
}

export function openCanvasDocument(file: CanvasFile) {
  const key = canvasKey(file);
  const current = open.get(key) ?? new CanvasSession(file);
  open.set(key, current);
  return current;
}

/**
 * The open canvas and its session. `saving` is left out and read with `useCanvasSaving`: it flips
 * twice per save, and in this snapshot each flip re-rendered everything that holds the document.
 */
export function useCanvasDocument(file: CanvasFile) {
  const [session] = useState(() => openCanvasDocument(file));
  const steady = useRef<Snapshot | null>(null);
  const { saving: _saving, ...snapshot } = useSyncExternalStore(session.subscribe, () => {
    const now = session.get(),
      last = steady.current;
    if (last && (Object.keys(now) as (keyof Snapshot)[]).every((key) => key === "saving" || now[key] === last[key])) return last;
    return (steady.current = now);
  });
  useEffect(() => {
    let live = true;
    const watch = session.watchFile();
    const refresh = () => {
      if (document.visibilityState === "visible") void session.load(true);
      else if (session.get().saving) void session.flush();
    };
    type Change = { project: string; folder: string; canvas?: string; command?: { group: string } };
    const onChange = ({ payload, server }: { payload: Change; server: string }) => {
      if (!["move", "archive", "restore"].includes(payload.command?.group ?? "") && session.file.project === qualify(payload.project, server) && session.file.folder === payload.folder && session.file.name === payload.canvas)
        void session.load(true);
    };
    const off = listen<Change>("canvas_changed", onChange);
    const offPreview = listen<Change>("canvas_preview_changed", onChange);
    // One read, once every watch is in place. Read first, each watch arming then had to read
    // again for a save landing in between: a second full read of a 30MB canvas on every open (#400).
    // A parked canvas is already on screen; this read only compares. Arming asks every server
    // holding a watched canvas, so one slow or out of reach must not hold this canvas shut: past
    // a second it reads anyway, and compares again once the watch is in place.
    let readAt = 0;
    const first = () => {
      readAt = performance.now();
      if (live) void session.load(!!session.get().doc);
    };
    const late = setTimeout(first, 1000);
    void Promise.all([watch.armed, off, offPreview]).then(() => {
      clearTimeout(late);
      if (!readAt) first();
      else if (live) void session.load(true);
    });
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      live = false;
      watch.stop();
      void off.then(remove => remove());
      void offPreview.then(remove => remove());
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [session]);
  return { ...snapshot, session };
}

/** Whether the session is saving, for the few places that say so. */
export function useCanvasSaving(session: CanvasSession) {
  return useSyncExternalStore(session.subscribe, () => session.get().saving);
}
