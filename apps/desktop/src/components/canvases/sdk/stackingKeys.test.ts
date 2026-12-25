// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { newLayer, type Document } from "../document";
import { canvasEditor, stackingKey } from "./primitive";

const keys = { key: "", code: "", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };

it("reads the brackets by character and by place", () => {
  const read = (over: Partial<typeof keys>) => stackingKey({ ...keys, ...over });
  expect(read({ key: "]", code: "BracketRight" })).toBe("forward");
  expect(read({ key: "[", code: "BracketLeft" })).toBe("backward");
  expect(read({ key: "]", code: "BracketRight", metaKey: true })).toBe("front");
  expect(read({ key: "[", code: "BracketLeft", ctrlKey: true })).toBe("back");
  // A French keyboard has ^ and $ there; a German one types ] with ⌥6.
  expect(read({ key: "Dead", code: "BracketLeft" })).toBe("backward");
  expect(read({ key: "$", code: "BracketRight", metaKey: true })).toBe("front");
  expect(read({ key: "]", code: "Digit6", altKey: true })).toBe("forward");
});

it("leaves zoom and the app's own bracket chords alone", () => {
  const read = (over: Partial<typeof keys>) => stackingKey({ ...keys, ...over });
  expect(read({ key: "+", code: "BracketRight", metaKey: true })).toBeUndefined();
  expect(read({ key: "]", code: "BracketRight", metaKey: true, altKey: true })).toBeUndefined();
  expect(read({ key: "}", code: "BracketRight", metaKey: true, shiftKey: true })).toBeUndefined();
  expect(read({ key: "p", code: "KeyP" })).toBeUndefined();
});

function editor() {
  const rect = (id: string) => ({ ...newLayer("Rectangle", "p", null, 0, 0), id, name: id });
  let doc: Document = { version: 1, pages: [{ id: "p", name: "Page", background: "#fff" }], tokens: [], elements: ["a", "b", "c"].map(rect) };
  const edits: Document[] = [];
  const { api } = canvasEditor({ id: "keys", document: doc, onDocumentChange: (next) => void edits.push((doc = next)) });
  return { api, edits, order: () => doc.elements.map((l) => l.id).join("") };
}

it("commits each restack once, and none where nothing moves", () => {
  const { api, edits, order } = editor();
  api.select(["a"]);
  api.reorder("forward");
  expect([order(), edits.length]).toEqual(["bac", 1]);
  api.reorder("front");
  expect([order(), edits.length]).toEqual(["bca", 2]);
  api.reorder("front");
  expect(edits.length).toBe(2);
});

it("hides the selection in one edit, and shows it again", () => {
  const { api, edits } = editor();
  api.select(["a", "b"]);
  api.toggleHidden();
  expect(edits.at(-1)!.elements.map((l) => l.style.visibility)).toEqual(["hidden", "hidden", undefined]);
  api.toggleHidden();
  expect(edits.at(-1)!.elements.some((l) => l.style.visibility)).toBe(false);
  expect(edits.length).toBe(2);
});

it("a right-click picks a layer that is not selected and keeps a selection it lands in", () => {
  const { api } = editor();
  expect(api.pickForMenu("a")).toBe(true);
  expect(api.view().selected).toEqual(["a"]);
  api.select(["b", "c"]);
  api.pickForMenu("c");
  expect(api.view().selected).toEqual(["b", "c"]);
  api.setTool("Pen");
  expect(api.pickForMenu("a")).toBe(false);
  expect(api.view().selected).toEqual(["b", "c"]);
});
