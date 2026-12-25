// @vitest-environment happy-dom
import { applyAttrs, attrs, bind } from "@ui-sdk/core/renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { editedContent, newLayer, readDocument, type Document, type Layer } from "../document";
import { copyLayers, readLayers } from "../layerClipboard";
import { drawnLayer } from "./doc";
import { canvasEditor, chord } from "./primitive";

const make = (id: string, kind: Layer["kind"], parent: string | null, more: Partial<Layer> = {}): Layer => ({ ...newLayer(kind, "p", parent, 0, 0), id, name: id, ...more });
const doc: Document = {
  version: 1,
  pages: [{ id: "p", name: "Page", background: "#fff" }],
  tokens: [],
  elements: [make("backdrop", "Frame", null, { locked: true }), make("art", "Text", "backdrop"), make("card", "Frame", null), make("pin", "Text", "card", { locked: true }), make("free", "Rectangle", "card")],
};
const raw = JSON.stringify(doc);

function open(document_: Document) {
  let steps = 0;
  const editor = canvasEditor({ id: "board", document: document_, openLayers: "all", onDocumentChange: () => void steps++ });
  const undo: (() => void)[] = [];
  const mount = (slot: string, parent: Element, props = {}) => {
    const part = editor.part(slot as never, props as never),
      el = document.createElement("div");
    parent.append(el);
    applyAttrs(el, attrs(part));
    undo.push(bind(part as never, el) as () => void);
    return el;
  };
  const root = mount("root", document.body),
    board = mount("board", root),
    tree = mount("tree", root);
  const els: Record<string, HTMLElement> = {},
    rows: Record<string, HTMLElement> = {};
  for (const l of document_.elements) {
    const el = (els[l.id] = document.createElement("div"));
    el.setAttribute("data-layer", l.id);
    (l.parent ? els[l.parent] : board).append(el);
    undo.push(editor.api.attach(el, l.id));
    rows[l.id] = mount("row", tree, { value: l.id });
  }
  const press = (el: Element, init: PointerEventInit = {}) => {
    for (const type of ["pointerdown", "pointerup"])
      el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: "mouse", isPrimary: true, ...init }));
  };
  const key = (k: string, init: KeyboardEventInit = {}) => void board.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init }));
  return {
    setDoc: (next: Document) => editor.setOptions({ id: "board", document: next, openLayers: "all", onDocumentChange: () => void steps++ }),
    api: editor.api, els, rows, press, key,
    get: () => editor.get(),
    layer: (id: string) => editor.get().doc.elements.find((l) => l.id === id),
    steps: () => steps,
    close: () => (undo.reverse().forEach((f) => f()), editor.destroy(), root.remove()),
  };
}
let e: ReturnType<typeof open>;
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  e = open(doc);
});
afterEach(() => {
  e.close();
  vi.unstubAllGlobals();
});

it("picks a locked layer in the list or with a right-click, and never with a press on the board, its children included", () => {
  for (const id of ["backdrop", "art", "pin"]) {
    e.press(e.els[id], { metaKey: true });
    expect(e.get().selected, id).toEqual([]);
    e.press(e.rows[id]);
    expect(e.get().selected, id).toEqual([id]);
    // The menu is for the layer whose lock it is, which it can take off.
    e.api.select([]);
    expect(e.api.pickForMenu(id, true), id).toBe(true);
    expect(e.get().selected, id).toEqual([id === "art" ? "backdrop" : id]);
    e.api.select([]);
  }
  e.key("a", { ctrlKey: true });
  expect(e.get().selected).toEqual(["card", "free"]);
});

it("leaves a locked layer alone for every key that changes one, and says why", () => {
  for (const id of ["backdrop", "art"]) {
    e.press(e.rows[id]);
    for (const [k, init] of [["Delete"], ["ArrowRight"], ["Enter"], ["]"], ["d", { ctrlKey: true }], ["H", { shiftKey: true }]] as [string, KeyboardEventInit?][]) e.key(k, init);
    e.api.edit(id);
  }
  expect([e.steps(), e.get().editing]).toEqual([0, null]);
  expect(e.get().notice).toContain("Locked layers");
  // The unlocked half of a mixed selection still goes.
  e.api.select(["backdrop", "free"]);
  e.key("Delete");
  expect([e.layer("free"), e.layer("backdrop")?.id, e.get().selected]).toEqual([undefined, "backdrop", ["backdrop"]]);
  expect(e.get().notice).toContain("Locked layers");
});

it("locks and unlocks with ⇧⌘L in one step each, but not a layer its frame holds", () => {
  e.api.select(["card", "backdrop"]);
  e.key("L", { ctrlKey: true, shiftKey: true, code: "KeyL" });
  expect([e.layer("card")!.locked, e.layer("backdrop")!.locked, e.steps()]).toEqual([true, true, 1]);
  e.key("L", { ctrlKey: true, shiftKey: true, code: "KeyL" });
  expect(["card", "backdrop"].map((id) => "locked" in e.layer(id)!)).toEqual([false, false]);
  e.api.toggleLocked(["backdrop"]);
  const before = e.get().doc;
  e.api.toggleLocked(["art"]);
  expect(e.get().doc).toBe(before);
  expect(e.get().notice).toContain("frame");
});

it("stops editing a layer once it is locked", () => {
  e.api.select(["free"]);
  e.api.edit("free");
  e.api.toggleLocked(["card"]);
  expect(e.get().editing).toBeNull();
});

it("puts nothing new inside a locked frame", () => {
  const at = { x: 5, y: 5 };
  expect(drawnLayer(doc, "p", "Rectangle", at).parent).toBe("card");
  expect(drawnLayer({ ...doc, elements: doc.elements.slice(0, 2) }, "p", "Rectangle", at).parent).toBeNull();
  e.api.select(["backdrop"]);
  expect(e.api.pasteTarget(() => false).parent).toBeNull();
  e.api.select(["art"]);
  expect(e.api.pasteTarget(() => false).parent).toBeNull();
});

it("saves the lock, and pastes a locked layer unlocked with the locks inside it kept", () => {
  expect(readDocument(editedContent(raw, doc)).elements.map((l) => l.locked)).toEqual([true, undefined, undefined, true, undefined]);
  expect(() => readDocument(raw.replace('"locked":true', '"locked":"yes"'))).toThrow("unsupported");
  const clip = readLayers(copyLayers({ ...doc, elements: doc.elements.map((l) => (l.id === "card" ? { ...l, locked: true } : l)) }, ["card"], () => ({ x: 0, y: 0, width: 10, height: 10 })));
  expect(clip.elements.map((l) => l.locked)).toEqual([undefined, true, undefined]);
});

it("reads a chord by the letter typed, and by the key's place where no Latin letter is", () => {
  const at = (key: string, code: string) => chord({ key, code, metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }, "r");
  expect([at("r", "KeyR"), at("r", "KeyO"), at("к", "KeyR"), at("p", "KeyR")]).toEqual([true, true, true, false]);
});

it("stops the drop of a drag or a resize whose layer was locked meanwhile", () => {
  const lock = (id: string) => e.setDoc({ ...e.get().doc, elements: e.get().doc.elements.map((l) => (l.id === id ? { ...l, locked: true } : l)) });
  e.api.select(["free", "card"]);
  lock("free");
  // What the SDK calls at the drop, with no more asking.
  e.api.move.moveBy(["free"], 40, 0, { reason: "drag" });
  e.api.resize.resizeTo("free", { x: 0, y: 0, width: 5, height: 5 }, { reason: "drag" });
  e.api.resizeTarget();
  e.api.resize.resizeTo(" selection", { x: 0, y: 0, width: 5, height: 5 }, { reason: "drag" });
  expect(e.steps()).toBe(0);
  // One of several: the others still land.
  e.api.move.moveBy(["free", "card"], 40, 0, { reason: "drag" });
  expect([e.layer("free")!.x, e.layer("card")!.x, e.steps()]).toEqual([0, 40, 1]);
  lock("card");
  e.api.move.moveBy(["card"], 40, 0, { reason: "drag" });
  expect([e.layer("card")!.x, e.steps()]).toEqual([40, 1]);
});

it("carries a row past a locked frame, above or below it, and never into it", () => {
  const order = () => e.get().doc.elements.filter((l) => !l.parent).map((l) => l.id).join();
  const carry = (id: string, ...keys: string[]) => {
    for (const k of [" ", ...keys, " "]) e.rows[id].dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  };
  carry("card", "ArrowUp");
  expect([order(), e.layer("card")!.parent]).toEqual(["card,backdrop", null]);
  carry("card", "ArrowDown");
  expect([order(), e.layer("card")!.parent]).toEqual(["backdrop,card", null]);
  carry("free", "ArrowUp", "ArrowUp", "ArrowUp");
  expect(e.layer("free")!.parent).not.toBe("backdrop");
  expect(e.layer("art")!.parent).toBe("backdrop");
});
