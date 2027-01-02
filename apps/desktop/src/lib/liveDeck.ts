import { gallery } from "@openpresentation/gallery";
import { createEditorSession, type EditorSession } from "@openpresentation/opf-editor";
import type { OpfEditor } from "@openpresentation/opf-editor/workspace";
import type { LivePage } from "@/lib/livePage";
import { movedCaret } from "@/lib/mergeDocument";
import { aliases, type Deck } from "../../../cloud/deckText.mjs";
import { same } from "../../../cloud/jsonPatch.mjs";

const TYPING_MS = 80;
const OTHERS_MS = 100;
/// The longest reading a chosen file takes before its upload begins.
const READING_MS = 1000;
const CATALOGS = { catalogs: [gallery] };

type Rec = Record<string, unknown>;
const idAt = (list: unknown[], index: number) => { const id = (list[index] as Rec | null | undefined)?.id; return typeof id === "string" ? id : null; };
const step = (value: unknown, key: string) => (value !== null && typeof value === "object" && Object.hasOwn(value, key) ? (value as Rec)[key] : undefined);
const valueAt = (deck: unknown, path: string) => path.split(".").reduce(step, deck);

/// Where a part of a deck is, with slides and blocks by id, which holds while others move them.
export function placeOf(deck: unknown, path: string): string[] {
  let value = deck;
  return path.split(".").map((key) => {
    const id = Array.isArray(value) ? idAt(value, Number(key)) : null;
    value = step(value, key);
    return id === null ? key : `@${id}`;
  });
}
/// The path of that part in this deck, or null where it has none.
export function pathOf(deck: unknown, place: unknown): string | null {
  if (!Array.isArray(place)) return null;
  let value = deck;
  const path: string[] = [];
  for (const part of place as unknown[]) {
    if (typeof part !== "string") return null;
    const key = part.startsWith("@") && Array.isArray(value) ? String(value.findIndex((_, index) => idAt(value as unknown[], index) === part.slice(1))) : part;
    value = step(value, key);
    if (value === undefined) return null;
    path.push(key);
  }
  return path.join(".");
}

/// Whether what is at this path in one deck is still there in the other. Items without an id can't be told apart, so
/// there nothing beside it may have changed.
function stays(from: unknown, to: unknown, path: string) {
  let [before, after] = [from, to];
  for (const key of path.split(".")) {
    if (Array.isArray(before)) {
      if (!Array.isArray(after)) return false;
      const index = Number(key);
      const [was, is] = [idAt(before, index), idAt(after, index)];
      if (was !== is) return false;
      const others = after;
      if (was === null && (before.length !== others.length || before.some((item, at) => at !== index && !same(item, others[at])))) return false;
    }
    before = step(before, key);
    after = step(after, key);
    if (after === undefined) return false;
  }
  return true;
}

function withValue(deck: Deck, path: string, value: unknown): Deck {
  const put = (within: unknown, [key, ...rest]: string[]): unknown => {
    if (key === undefined) return value;
    if (Array.isArray(within)) return within.map((item, index) => (String(index) === key ? put(item, rest) : item));
    return { ...(within as Rec), [key]: put(step(within, key), rest) };
  };
  return put(deck, path.split(".")) as Deck;
}

const faults = ({ validation }: EditorSession) => validation.findings.filter(({ severity }) => severity === "error").length;
/// The editor refuses every edit of a deck that is broken already, so nobody could mend one. Those that leave it no worse are let through.
function mending(session: EditorSession): PropertyDescriptorMap {
  type Edits = Pick<EditorSession, "set" | "applyPatch">;
  const own: Edits = { set: session.set.bind(session), applyPatch: session.applyPatch.bind(session) };
  const attempt = (edit: (on: Edits, loose?: Rec) => unknown) => {
    try { return edit(own); }
    catch (error) {
      if (session.validation.valid || (error as { code?: unknown }).code !== "invalid-opf-edit") throw error;
      const trial = createEditorSession(session.presentation, CATALOGS);
      const loose = { rejectInvalid: false };
      edit(trial, loose);
      if (faults(trial) > faults(session)) throw error;
      return edit(own, loose);
    }
  };
  const set: Edits["set"] = (path, value, meta) => attempt((on, loose) => on.set(path, value, { ...meta, ...loose })) as ReturnType<Edits["set"]>;
  const applyPatch: Edits["applyPatch"] = (ops, meta, options) => attempt((on, loose) => on.applyPatch(ops, { ...meta, ...loose }, options)) as ReturnType<Edits["applyPatch"]>;
  return { set: { value: set }, applyPatch: { value: applyPatch } };
}

/// What the slide editor needs to be one of several on the same deck. Undo takes back only what was done here.
export class SharedDeck {
  readonly session: EditorSession;
  editor: OpfEditor | null = null;
  /// The deck as this editor would report it with nothing new done here, which is what its next change is measured from.
  private typed: Deck;
  private draft: Deck | null = null;
  private readonly names = aliases();
  private told: { shown: unknown; deck: Deck } | null = null;
  /// What undo held when the open edit began.
  private began: { history: LivePage["history"]; steps: number } | null = null;
  /// The field an input method is writing in. One that closes meanwhile may never say it ended.
  private composing: Node | null = null;
  private pressed = false;
  private dragging = false;
  private uploads = 0;
  private reading = 0;
  /// How long the last redraw with others' changes took. A long deck is drawn less often, or nothing else gets a turn.
  private cost = 0;
  private stopped = false;
  private timers: { typing?: ReturnType<typeof setTimeout>; others?: ReturnType<typeof setTimeout> } = {};
  private readonly ends: (() => void)[] = [];

  /// `taken` hears when this editor shows what others did.
  constructor(private readonly live: LivePage, private readonly taken = () => {}) {
    this.typed = live.deck();
    this.session = this.ownHistory(createEditorSession(this.typed, { ...CATALOGS, rejectInvalid: true }));
    // Heard before any part of the editor, which asks at once whether there is something to undo.
    this.ends.push(this.session.subscribe((event) => {
      if (event.type !== "patch") return;
      this.cancelDraft();
      this.put(event.snapshot.presentation as Deck);
      this.live.history?.stopCapturing();
      this.began = null;
      this.soon(0);
    }), live.subscribe(() => this.soon(OTHERS_MS)));
  }

  attach(editor: OpfEditor) {
    this.editor = editor;
    const hear = (on: EventTarget, kinds: string[], heard: (event: Event) => void) => {
      for (const kind of kinds) {
        on.addEventListener(kind, heard, true);
        this.ends.push(() => on.removeEventListener(kind, heard, true));
      }
    };
    hear(editor.root, ["compositionstart", "compositionend"], (event) => {
      this.composing = event.type === "compositionstart" ? event.target as Node : null;
      if (!this.composing) this.soon(0);
    });
    hear(editor.root, ["change"], ({ target }) => { if ((target as HTMLInputElement).type === "file") this.reading = Date.now() + READING_MS; });
    hear(editor.root.ownerDocument ?? editor.root, ["pointerdown", "pointermove", "pointerup", "pointercancel"], (event) => {
      // The end of a press outside the window may never be heard, only that the next move has no button down.
      const pressed = event.type === "pointerdown" || (this.pressed && event.type === "pointermove" && (event as PointerEvent).buttons > 0);
      if (this.pressed && !pressed) this.soon(0);
      if (this.dragging && (event.type === "pointerdown" || event.type === "pointermove")) this.dropped();
      this.pressed = pressed;
    });
    // A drag of the browser's own ends the press, and no pointer moves until it is over.
    hear(editor.root.ownerDocument ?? editor.root, ["dragstart", "dragend"], (event) => {
      if (event.type === "dragstart") this.dragging = true;
      else this.dropped();
    });
  }
  private dropped() {
    this.dragging = false;
    this.soon(0);
  }

  /// The deck this editor shows, with the ids everybody has.
  get deck(): Deck {
    const shown = this.session.snapshot().presentation;
    if (!this.told || this.told.shown !== shown) this.told = { shown, deck: this.names.toDeck(shown as Deck) };
    return this.told.deck;
  }

  /// The editor drops an upload when the deck changed since the file was chosen.
  async uploading<T>(upload: () => Promise<T>): Promise<T> {
    this.uploads++;
    try { return await upload(); }
    // The editor puts the picture in as soon as it has this answer, before any timer.
    finally { setTimeout(() => { this.uploads--; this.reading = 0; this.soon(0); }, 0); }
  }
  /// Whether something under way here is about the deck exactly as it is shown: a drag, a menu on a slide, a picture on its way.
  private busy() {
    const { canvas, root } = this.editor ?? {};
    return !!this.composing?.isConnected || this.pressed || this.dragging || this.uploads > 0 || Date.now() < this.reading || !!canvas?.connecting || !!canvas?.cropping ||
      [...(root?.ownerDocument?.querySelectorAll(".opf-ui [role=menu]") ?? [])].some((menu) => menu.getClientRects().length > 0);
  }

  /// The editor says on each frame what the open edit would make of the deck.
  drafted(deck: unknown) {
    this.began ??= { history: this.live.history, steps: this.live.history?.undoStack.length ?? 0 };
    this.draft = deck as Deck;
    this.timers.typing ??= setTimeout(() => this.sendDraft(), TYPING_MS);
  }
  committed() {
    this.sendDraft();
    this.live.history?.stopCapturing();
    this.began = null;
    this.soon(0);
  }
  cancelled() {
    this.cancelDraft();
    const { began } = this;
    const { history } = this.live;
    this.began = null;
    if (began && history && began.history === history) {
      history.stopCapturing();
      if (history.undoStack.length > began.steps) { history.undo(); history.clear(false, true); }
      this.typed = this.live.deck();
    } else if (began) this.put(this.session.presentation as Deck);
    this.soon(0);
  }

  /// Hands over what was typed last.
  flush() { this.sendDraft(); }
  stop() {
    this.sendDraft();
    this.live.history?.stopCapturing();
    this.stopped = true;
    clearTimeout(this.timers.others);
    for (const end of this.ends) end();
  }

  private put(told: Deck) {
    const deck = this.names.toDeck(told);
    if (same(this.typed, deck)) return;
    const { names, mine } = this.live.changeDeck(this.typed, deck);
    this.names.add(names);
    this.typed = mine;
  }
  private cancelDraft() {
    clearTimeout(this.timers.typing);
    this.timers.typing = undefined;
    this.draft = null;
  }
  private sendDraft() {
    const { draft } = this;
    this.cancelDraft();
    if (draft) this.put(draft);
  }

  private soon(wait: number) {
    if (this.stopped || (this.timers.others && wait)) return;
    clearTimeout(this.timers.others);
    this.timers.others = setTimeout(() => this.take(), wait && Math.max(wait, this.cost * 4));
  }
  /// Shows what others did, around an edit that is still open.
  private take() {
    this.timers.others = undefined;
    if (this.stopped) return;
    if (this.busy()) return this.soon(OTHERS_MS);
    // Measured from the deck before others' changes, so it can't wait until after them.
    this.sendDraft();
    const next = this.live.deck();
    const path = this.editor?.canvas?.editingPath ?? null;
    let shown = next;
    if (path === null) this.typed = next;
    else {
      // The editor drops an open edit whose place changed, so the rest waits until it ends.
      if (!stays(this.typed, next, path)) return;
      const held = this.session.get(path);
      const letters = this.letters(path, valueAt(next, path));
      this.typed = withValue(next, path, letters ?? valueAt(this.typed, path));
      shown = withValue(next, path, held);
    }
    shown = this.names.toEditor(shown);
    if (same(shown, this.session.presentation)) return;
    const selected = this.editor?.root.querySelector<SVGElement>("[data-canvas-selected]")?.dataset.opfPath;
    const place = selected && path === null ? placeOf(this.session.presentation, selected) : null;
    const began = performance.now();
    this.session.restoreState({ presentation: shown }, { rejectInvalid: false });
    if (place) this.reselect(selected!, pathOf(shown, place));
    this.cost = performance.now() - began;
    this.taken();
  }
  /// The editor selects by place, where something else may stand now.
  private reselect(was: string, now: string | null) {
    const canvas = this.editor?.canvas;
    if (now !== was && !(now && canvas?.reveal(now))) canvas?.select("");
  }
  /// Puts others' letters into the field that is open here. Null where that field doesn't hold the plain text.
  private letters(path: string, now: unknown) {
    const field = this.editor?.root.querySelector<HTMLTextAreaElement>("textarea.opf-inline-input");
    if (!field || typeof now !== "string" || field.value !== valueAt(this.typed, path)) return null;
    if (field.value === now) return now;
    const [from, to] = [field.selectionStart, field.selectionEnd].map((at) => movedCaret(field.value, now, at));
    const direction = field.selectionDirection;
    field.value = now;
    field.setSelectionRange(from, to, direction);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    return now;
  }

  private ownHistory(session: EditorSession): EditorSession {
    const { live } = this;
    const plain = session.snapshot.bind(session);
    const move = (way: "undo" | "redo") => () => {
      this.sendDraft();
      live.history?.stopCapturing();
      const done = live.history?.[way]();
      live.history?.stopCapturing();
      if (done) this.take();
      return null;
    };
    let last: { of: unknown; undo: number; redo: number; snapshot: ReturnType<typeof plain> } | null = null;
    return Object.defineProperties(session, {
      ...mending(session),
      undo: { value: move("undo") },
      redo: { value: move("redo") },
      canUndo: { get: () => !!live.history?.canUndo() },
      canRedo: { get: () => !!live.history?.canRedo() },
      // The editor compares snapshots to see whether anything changed.
      snapshot: { value: () => {
        const of = plain();
        const [undo, redo] = [live.history?.undoStack.length ?? 0, live.history?.redoStack.length ?? 0];
        if (last?.of !== of || last.undo !== undo || last.redo !== redo) {
          last = { of, undo, redo, snapshot: { ...of, canUndo: undo > 0, canRedo: redo > 0, undoDepth: undo, redoDepth: redo } };
        }
        return last.snapshot;
      } },
    });
  }
}
