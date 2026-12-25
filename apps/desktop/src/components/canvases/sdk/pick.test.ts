// @vitest-environment happy-dom
import { applyAttrs, attrs, bind } from "@ui-sdk/core/renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newLayer, type Document, type Layer } from "../document";
import { deeperAt, parentsOf, pickAt } from "./pick";
import { canvasEditor } from "./primitive";

const make = (id: string, kind: Layer["kind"], parent: string | null, more: Partial<Layer> = {}): Layer => ({ ...newLayer(kind, "p", parent, 0, 0), id, name: id, ...more });
const doc: Document = {
  version: 1,
  pages: [{ id: "p", name: "Page", background: "#fff" }],
  tokens: [],
  elements: [
    make("screen", "Frame", null),
    make("card", "Frame", "screen"),
    make("row", "Frame", "card", { group: true }),
    make("label", "Text", "row"),
    make("icon", "Vector", "row"),
    make("badge", "Frame", "row", { group: true }),
    make("count", "Text", "badge"),
    make("other", "Frame", "screen"),
    make("otherLabel", "Text", "other"),
    make("title", "Text", "screen"),
    make("group", "Frame", null, { group: true }),
    make("dot", "Rectangle", "group"),
    make("note", "Text", null),
  ],
};

it("picks the outermost layer inside a top-level frame, or the one already selected on the way down", () => {
  expect(pickAt(doc, [], "label")).toBe("card");
  expect(pickAt(doc, [], "screen")).toBe("screen");
  expect(pickAt(doc, ["screen"], "label")).toBe("card");
  expect(pickAt(doc, ["row"], "label")).toBe("row");
  // A group on the page is itself the outermost layer, not a frame to look inside.
  expect(pickAt(doc, [], "dot")).toBe("group");
  expect(pickAt(doc, [], "note")).toBe("note");
});

it("steps one level down at a time and stops at the pressed layer", () => {
  expect(deeperAt(doc, ["card"], "label")).toBe("row");
  expect(deeperAt(doc, ["row"], "label")).toBe("label");
  expect(deeperAt(doc, ["label"], "label")).toBeUndefined();
  expect(deeperAt(doc, [], "label")).toBeUndefined();
});

it("goes from layers to their parents, and from the page to nothing", () => {
  expect(parentsOf(doc, ["label", "icon"])).toEqual(["row"]);
  expect(parentsOf(doc, ["label", "note"])).toEqual(["row", "note"]);
  expect(parentsOf(doc, ["card", "label"])).toEqual(["screen"]);
  expect(parentsOf(doc, ["screen", "note"])).toEqual([]);
});

it("stays at the depth stepped into: beside the selected layer, or beside a layer around it", () => {
  expect(pickAt(doc, ["label"], "icon")).toBe("icon");
  // A group beside it is picked whole, and is stepped into from there.
  expect(pickAt(doc, ["label"], "count")).toBe("badge");
  expect(pickAt(doc, ["count"], "label")).toBe("label");
  expect(pickAt(doc, ["label"], "row")).toBe("row");
  expect(pickAt(doc, ["label"], "card")).toBe("card");
  expect(pickAt(doc, ["label"], "otherLabel")).toBe("other");
  expect(pickAt(doc, ["label"], "screen")).toBe("screen");
  // Back at the card, or selected somewhere else on the page, nothing is stepped into.
  expect(pickAt(doc, ["card"], "otherLabel")).toBe("other");
  expect(pickAt(doc, ["screen"], "icon")).toBe("card");
  expect(pickAt(doc, ["note"], "icon")).toBe("card");
  expect(pickAt(doc, ["dot"], "icon")).toBe("card");
});

it("takes the deepest level any of several selected layers stepped into", () => {
  expect(pickAt(doc, ["title", "label"], "icon")).toBe("icon");
  expect(pickAt(doc, ["label", "title"], "count")).toBe("badge");
  expect(pickAt(doc, ["label", "count"], "badge")).toBe("badge");
  expect(pickAt(doc, ["label", "otherLabel"], "other")).toBe("other");
  expect(pickAt(doc, ["title", "note"], "icon")).toBe("card");
  // One of them under the pointer still wins.
  expect(pickAt(doc, ["card", "label"], "icon")).toBe("card");
});

function draw() {
  const editor = canvasEditor({ id: "board", document: doc, openLayers: "all" });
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
    world = mount("world", board),
    tree = mount("tree", root);
  const els: Record<string, HTMLElement> = {},
    rows: Record<string, HTMLElement> = {};
  for (const l of doc.elements) {
    const el = (els[l.id] = document.createElement("div"));
    el.setAttribute("data-layer", l.id);
    (l.parent ? els[l.parent] : world).append(el);
    undo.push(editor.api.attach(el, l.id));
    rows[l.id] = mount("row", tree, { value: l.id });
  }
  const fire = (el: Element, type: string, init: PointerEventInit = {}) =>
    el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, pointerId: 1, pointerType: "mouse", isPrimary: true, ...init }));
  const click = (el: Element, init: PointerEventInit = {}) => void (fire(el, "pointerdown", init), fire(el, "pointerup", init));
  return {
    editor, board, els, rows, fire, click,
    double: (el: Element, init: PointerEventInit = {}) => void (click(el, init), click(el, init), fire(el, "dblclick", init)),
    escape: () => board.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })),
    selected: () => editor.get().selected,
    destroy: () => (undo.reverse().forEach((f) => f()), editor.destroy(), root.remove()),
  };
}
let b: ReturnType<typeof draw>;
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  b = draw();
});
afterEach(() => {
  b.destroy();
  vi.unstubAllGlobals();
});

it("clicks the outer layer, double-clicks down to the text, and edits it only once it is selected", () => {
  b.click(b.els.label);
  expect(b.selected()).toEqual(["card"]);
  b.double(b.els.label);
  expect(b.selected()).toEqual(["row"]);
  b.double(b.els.label);
  expect(b.selected()).toEqual(["label"]);
  expect(b.editor.get().editing).toBeNull();
  b.double(b.els.label);
  expect(b.editor.get().editing).toBe("label");
  // Straight inside the frame, the first click already selects it.
  b.double(b.els.title);
  expect(b.editor.get().editing).toBe("title");
});

it("⌘-click picks the deepest layer, and shift adds by the same rule", () => {
  b.click(b.els.title);
  b.click(b.els.label, { metaKey: true });
  expect(b.selected()).toEqual(["label"]);
  b.click(b.els.icon, { metaKey: true, shiftKey: true });
  expect(b.selected()).toEqual(["label", "icon"]);
  b.click(b.els.title);
  b.click(b.els.label, { shiftKey: true });
  expect(b.selected()).toEqual(["title", "card"]);
  b.click(b.els.label, { shiftKey: true });
  expect(b.selected()).toEqual(["title"]);
});

it("Escape climbs to the top-level frame before it clears", () => {
  b.click(b.els.label, { metaKey: true });
  const seen = [];
  for (let i = 0; i < 4; i++) {
    b.escape();
    seen.push(b.selected());
  }
  expect(seen).toEqual([["row"], ["card"], ["screen"], []]);
});

it("keeps ⌘ as a range in the layers list", () => {
  b.click(b.rows.card);
  b.click(b.rows.icon, { metaKey: true });
  expect(b.selected()).toEqual(["card", "row", "label", "icon"]);
});

it("outlines what a press would pick, as ⌘ and the selection change it", () => {
  const hovered = () => b.editor.get().hovered;
  const meta = (type: string) => window.dispatchEvent(new KeyboardEvent(type, { key: "Meta" }));
  b.fire(b.els.label, "pointerover");
  expect(hovered()).toBe("card");
  meta("keydown");
  expect(hovered()).toBe("label");
  meta("keyup");
  expect(hovered()).toBe("card");
  b.double(b.els.label);
  expect(hovered()).toBe("row");
  b.escape();
  b.escape();
  expect(b.selected()).toEqual(["screen"]);
  expect(hovered()).toBe("card");
  b.fire(b.board, "pointerover");
  expect(hovered()).toBeNull();
});

it("clicks a sibling once stepped in, and the outer layer again after Escape", () => {
  b.double(b.els.label);
  b.double(b.els.label);
  expect(b.selected()).toEqual(["label"]);
  b.click(b.els.icon);
  expect(b.selected()).toEqual(["icon"]);
  b.click(b.els.count);
  expect(b.selected()).toEqual(["badge"]);
  b.double(b.els.count);
  expect(b.selected()).toEqual(["count"]);
  b.click(b.els.label, { shiftKey: true });
  expect(b.selected()).toEqual(["count", "label"]);
  b.click(b.els.card);
  expect(b.selected()).toEqual(["card"]);
  b.click(b.els.icon, { metaKey: true });
  b.click(b.els.otherLabel);
  expect(b.selected()).toEqual(["other"]);
  b.click(b.els.icon);
  expect(b.selected()).toEqual(["card"]);
  b.click(b.els.icon, { metaKey: true });
  b.escape();
  b.escape();
  expect(b.selected()).toEqual(["card"]);
  b.click(b.els.icon);
  expect(b.selected()).toEqual(["card"]);
});

it("drags a sibling straight after stepping in", async () => {
  b.click(b.els.label, { metaKey: true });
  b.fire(b.els.icon, "pointerdown", { clientX: 0, clientY: 0 });
  b.fire(b.els.icon, "pointermove", { clientX: 40, clientY: 0 });
  await new Promise((done) => requestAnimationFrame(done));
  expect(b.editor.get().moving?.keys).toEqual(["icon"]);
  b.fire(b.els.icon, "pointerup", { clientX: 40, clientY: 0 });
  const x = (id: string) => b.editor.get().doc.elements.find((l) => l.id === id)!.x;
  expect(b.selected()).toEqual(["icon"]);
  expect(x("icon")).toBeGreaterThan(0);
  expect([x("card"), x("row"), x("label")]).toEqual([0, 0, 0]);
});

it("outlines the sibling a click would pick, which is what ⌥ measures to", () => {
  b.click(b.els.label, { metaKey: true });
  b.fire(b.els.icon, "pointerover");
  expect(b.editor.get().hovered).toBe("icon");
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt" }));
  expect(b.editor.get().hovered).toBe("icon");
  window.dispatchEvent(new KeyboardEvent("keyup", { key: "Alt" }));
});

it("reads ⌘ off each pointer move, and writes nothing on one that changes nothing", () => {
  b.fire(b.els.label, "pointerover");
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Meta" }));
  window.dispatchEvent(new Event("blur"));
  expect(b.editor.get().hovered).toBe("card");
  b.fire(b.els.label, "pointermove", { metaKey: true });
  expect(b.editor.get().hovered).toBe("label");
  const before = b.editor.get();
  b.fire(b.els.label, "pointermove", { metaKey: true });
  expect(b.editor.get()).toBe(before);
  b.fire(b.els.label, "pointermove");
  expect(b.editor.get().hovered).toBe("card");
});

it("⌥ with an arrow moves the selected layer around the focused one, up to the top-level frame", () => {
  const nudge = () => b.els.label.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true, cancelable: true }));
  const xs = () => ["screen", "card", "label"].map((id) => b.editor.get().doc.elements.find((l) => l.id === id)!.x);
  b.click(b.els.label);
  nudge();
  expect(xs()).toEqual([0, 1, 0]);
  b.escape();
  expect(b.selected()).toEqual(["screen"]);
  nudge();
  expect(xs()).toEqual([1, 1, 0]);
});

it("a right-click picks what a click picks on the board, and a row picks itself", () => {
  const { api } = b.editor;
  const menu = (id: string, onBoard = true) => (expect(api.pickForMenu(id, onBoard)).toBe(true), b.selected());
  expect(menu("label")).toEqual(["card"]);
  // Inside a group, the group.
  expect(menu("dot")).toEqual(["group"]);
  expect(menu("label", false)).toEqual(["label"]);
  // Beside a nested selection, the layer beside it.
  expect(menu("icon")).toEqual(["icon"]);
  expect(menu("count")).toEqual(["badge"]);
  api.select(["title", "card"]);
  expect(menu("label")).toEqual(["title", "card"]);
  expect(menu("screen")).toEqual(["screen"]);
});

it("keeps keys on the canvas when the focused layer is hidden or deleted", () => {
  const focus = (el: HTMLElement) => ((el.tabIndex = -1), el.focus());
  b.board.tabIndex = 0;
  b.click(b.els.title);
  focus(b.els.title);
  b.els.title.dispatchEvent(new KeyboardEvent("keydown", { key: "h", code: "KeyH", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
  expect(b.editor.get().doc.elements.find((l) => l.id === "title")!.style.visibility).toBe("hidden");
  expect(document.activeElement).toBe(b.board);
  // A row stays on screen when its layer hides, and goes when it is deleted.
  focus(b.rows.title);
  b.editor.api.toggleHidden();
  expect(document.activeElement).toBe(b.rows.title);
  b.editor.api.remove();
  expect(document.activeElement).toBe(b.board);
});
