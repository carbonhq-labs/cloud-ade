import { expect, it } from "vitest";
import { newLayer, type Document } from "../document";
import { childrenOf, update, withPositions } from "./doc";
import { drawsAlike } from "./layerMemo";

const frame = newLayer("Frame", "p", null, 100, 50);
const inner = newLayer("Frame", "p", frame.id, 20, 10);
const leaf = newLayer("Rectangle", "p", inner.id, 5, 5);
const loose = newLayer("Rectangle", "p", null, 400, 300);
const doc: Document = { version: 1, pages: [], tokens: [], elements: [frame, inner, leaf, loose] };
const props = (d: Document, id: string) => ({ layer: d.elements.find((l) => l.id === id)!, doc: d, childMap: childrenOf(d, "p"), editing: null });

it("skips every layer a drop left alone", () => {
  const moved = withPositions(doc, { [loose.id]: { x: 420, y: 310 } });
  expect(drawsAlike(props(doc, frame.id), props(moved, frame.id))).toBe(true);
  expect(drawsAlike(props(doc, loose.id), props(moved, loose.id))).toBe(false);
});

it("draws a layer again when anything under it changed, however deep", () => {
  const recolored = update(doc, leaf.id, (l) => ({ ...l, style: { ...l.style, background: "red" } }));
  expect(drawsAlike(props(doc, frame.id), props(recolored, frame.id))).toBe(false);
  expect(drawsAlike(props(doc, inner.id), props(recolored, inner.id))).toBe(false);
  expect(drawsAlike(props(doc, loose.id), props(recolored, loose.id))).toBe(true);
});

it("draws a layer again when a child is added or its parent starts laying it out", () => {
  const added: Document = { ...doc, elements: [...doc.elements, newLayer("Rectangle", "p", frame.id, 0, 0)] };
  expect(drawsAlike(props(doc, frame.id), props(added, frame.id))).toBe(false);
  const flowing = update(doc, frame.id, (l) => ({ ...l, style: { ...l.style, display: "flex" } }));
  expect(drawsAlike(props(doc, inner.id), props(flowing, inner.id))).toBe(false);
});

it("draws every layer again when the tokens or the layer being edited change", () => {
  expect(drawsAlike(props(doc, loose.id), props({ ...doc, tokens: [] }, loose.id))).toBe(false);
  expect(drawsAlike(props(doc, loose.id), { ...props(doc, loose.id), editing: leaf.id })).toBe(false);
});
