// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { newLayer, type Document } from "../document";
import { canvasEditor } from "./primitive";

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });

it("leaves a component that is deleted, so undo does not bring it back entered", () => {
  const card = { ...newLayer("React", "p", null, 0, 0), name: "Card" };
  const doc: Document = { version: 1, pages: [{ id: "p", name: "Page", background: "#fff" }], tokens: [], elements: [card] };
  const shown: Document[] = [doc];
  const editor = canvasEditor({ id: "board", document: doc, onDocumentChange: (next: Document) => void shown.push(next) });
  editor.api.select([card.id]);
  editor.api.edit(card.id);
  editor.api.remove();
  expect(shown.at(-1)!.elements).toEqual([]);
  expect(editor.get().editing).toBeNull();
  editor.setOptions({ id: "board", document: doc });
  expect(editor.get().doc.elements).toEqual([card]);
  expect(editor.get().editing).toBeNull();
  editor.destroy();
});
