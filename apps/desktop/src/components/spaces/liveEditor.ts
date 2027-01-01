import { Extension, type Editor } from "@tiptap/core";
import type { Plugin } from "@tiptap/pm/state";
import { TextSelection } from "@tiptap/pm/state";
import { defaultDeleteFilter, defaultProtectedNodes, redo, undo, yCursorPlugin, yCursorPluginKey, ySyncPlugin, ySyncPluginKey, yUndoPlugin, yUndoPluginKey } from "@tiptap/y-tiptap";
import { UndoManager } from "yjs";
import type { LivePage } from "@/lib/livePage";

type Drawn = { name: string; color: string; seat?: string };

function caret(user: Drawn) {
  const mark = document.createElement("span");
  mark.className = "spaces-live-caret";
  mark.style.setProperty("--person", user.color);
  if (user.seat) mark.dataset.seat = user.seat;
  const name = document.createElement("span");
  name.textContent = user.name;
  // Word joiners keep the line from breaking at the caret.
  mark.append("\u2060", name, "\u2060");
  return mark;
}

const histories = new WeakMap<LivePage["doc"], UndoManager>();
/// Undo takes back this window's changes alone. Kept with the document, since starting the editor's plugins
/// over, or opening the source for a moment, would otherwise end it.
function historyOf(live: LivePage) {
  const made = histories.get(live.doc);
  if (made) return made;
  const manager = new UndoManager(live.doc.getXmlFragment("page"), {
    trackedOrigins: new Set([ySyncPluginKey]),
    deleteFilter: (item) => defaultDeleteFilter(item, defaultProtectedNodes),
    captureTransaction: (transaction) => transaction.meta.get("addToHistory") !== false,
  });
  manager.destroy = () => {};
  histories.set(live.doc, manager);
  return manager;
}

const keys = [ySyncPluginKey, yUndoPluginKey, yCursorPluginKey];
const pluginsFor = (live: LivePage): Plugin[] => [
  ySyncPlugin(live.doc.getXmlFragment("page")),
  yUndoPlugin({ undoManager: historyOf(live) }),
  yCursorPlugin(live.awareness, {
    cursorBuilder: caret,
    selectionBuilder: (user: Drawn) => ({ class: "spaces-live-selection", style: `--person: ${user.color}` }),
  }),
];

/// Binds the editor to a page's shared document, and to the next one when the room hands it another.
export const liveEditing = (live: LivePage) => Extension.create({
  name: "liveEditing",
  // Before the editor's own keys, which know nothing of who typed what.
  priority: 1000,
  addCommands: () => ({
    undo: () => ({ tr, state, dispatch }) => step("undo", tr, state, dispatch),
    redo: () => ({ tr, state, dispatch }) => step("redo", tr, state, dispatch),
  }),
  addKeyboardShortcuts() {
    return {
      "Mod-z": () => this.editor.commands.undo(),
      "Mod-y": () => this.editor.commands.redo(),
      "Shift-Mod-z": () => this.editor.commands.redo(),
    };
  },
  addProseMirrorPlugins: () => pluginsFor(live),
  onCreate() {
    const { editor } = this;
    // Asked of the editor itself: React can make two from this one extension, which share its storage.
    const follow = () => {
      if (editor.isDestroyed || live.form !== "rich" || ySyncPluginKey.getState(editor.state)?.doc === live.doc) return;
      rebind(editor, pluginsFor(live));
    };
    editor.on("destroy", live.subscribe(follow));
    follow();
  },
});

function step(way: "undo" | "redo", tr: { setMeta(key: string, value: unknown): unknown }, state: Parameters<typeof undo>[0], dispatch: unknown) {
  // The shared document changes the editor itself, so this transaction must not.
  tr.setMeta("preventDispatch", true);
  const manager = yUndoPluginKey.getState(state)?.undoManager;
  if (!manager || !(way === "undo" ? manager.undoStack : manager.redoStack).length) return false;
  if (!dispatch) return true;
  return (way === "undo" ? undo : redo)(state) ?? false;
}

/// All in one step: each change of plugins starts every plugin over, and binding draws the page again.
/// The old plugins leave first, since a plugin put in another's place under its key takes over its state.
function rebind(editor: Editor, next: Plugin[]) {
  const { doc: before, selection } = editor.state;
  const focused = editor.isFocused;
  const others = editor.state.plugins.filter((plugin) => !keys.some((key) => key.get(editor.state) === plugin));
  editor.view.updateState(editor.state.reconfigure({ plugins: others }).reconfigure({ plugins: [...next, ...others] }));
  const { doc, tr } = editor.state;
  const start = before.content.findDiffStart(doc.content);
  const end = start === null ? null : before.content.findDiffEnd(doc.content);
  const moved = (at: number) => {
    const to = start === null || at <= start || !end ? at : at >= end.a ? at + end.b - end.a : Math.min(at, end.b);
    return Math.max(0, Math.min(to, doc.content.size));
  };
  editor.view.dispatch(tr.setSelection(TextSelection.between(doc.resolve(moved(selection.anchor)), doc.resolve(moved(selection.head)))).setMeta("addToHistory", false));
  if (focused) editor.view.focus();
}
