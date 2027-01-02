import { gallery } from "@openpresentation/gallery";
import { createEditorSession, type EditorSession } from "@openpresentation/opf-editor";
import type { OpfEditor } from "@openpresentation/opf-editor/workspace";
import type { LivePage } from "@/lib/livePage";
import { movedCaret } from "@/lib/mergeDocument";
import { renamed, type Deck, type Names } from "../../../cloud/deckText.mjs";
import { same } from "../../../cloud/jsonPatch.mjs";

const TYPING_MS = 80;
const OTHERS_MS = 100;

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

/// What the slide editor needs to be one of several on the same deck. Undo takes back only what was done here.
export class SharedDeck {
  readonly session: EditorSession;
  private editor: OpfEditor | null = null;
  /// The deck as this editor would report it with nothing new done here, which is what its next change is measured from.
  private typed: Deck;
  private draft: Deck | null = null;
  /// What the deck calls things this editor still has under the id it gave them, oldest first.
  private names: Names[] = [];
  /// What undo held when the open edit began.
  private began: { history: LivePage["history"]; steps: number } | null = null;
  private composing = false;
  private stopped = false;
  private timers: { typing?: ReturnType<typeof setTimeout>; others?: ReturnType<typeof setTimeout> } = {};
  private readonly ends: (() => void)[] = [];

  constructor(private readonly live: LivePage) {
    this.typed = live.deck();
    this.session = this.ownHistory(createEditorSession(this.typed, { catalogs: [gallery], rejectInvalid: true }));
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
    const compose = (event: Event) => { this.composing = event.type === "compositionstart"; if (!this.composing) this.soon(0); };
    for (const kind of ["compositionstart", "compositionend"]) {
      editor.root.addEventListener(kind, compose);
      this.ends.push(() => editor.root.removeEventListener(kind, compose));
    }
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
    let deck = this.names.reduce(renamed, told);
    if (!same(this.typed, deck)) {
      const names = this.live.changeDeck(this.typed, deck);
      if (names.size) { this.names.push(names); deck = renamed(deck, names); }
    }
    this.typed = deck;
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
    this.timers.others = setTimeout(() => this.take(), wait);
  }
  /// Shows what others did, around an edit that is still open.
  private take() {
    this.timers.others = undefined;
    if (this.stopped || this.composing) return;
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
    this.names = [];
    if (!same(shown, this.session.presentation)) this.session.restoreState({ presentation: shown }, { rejectInvalid: false });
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
