import { expect, it } from "vitest";
import { newEffect, newLayer, type Document, type Layer } from "../document";
import { childrenOf } from "./doc";
import { frameSources, previewContent } from "./framePreview";

const root = newLayer("Frame", "p", null, 0, 0);
const inner = newLayer("Frame", "p", root.id, 30, 40);
const text = newLayer("Text", "p", inner.id, 2, 4);
const box = newLayer("Rectangle", "p", inner.id, 7, 9);
const second = newLayer("Frame", "p", null, 500, 0);
const leaf = newLayer("Rectangle", "p", second.id, 7, 9);
const doc: Document = { version: 1, pages: [], elements: [root, inner, text, box, second, leaf], tokens: [] };
const sources = (elements: Layer[], before?: ReturnType<typeof frameSources>) =>
  frameSources(childrenOf({ ...doc, elements }, "p"), doc.tokens, before);

it("invalidates only changed roots on replacement, sibling reorder, reparent and undo", () => {
  const initial = sources(doc.elements);
  for (const changed of [
    [root, inner, box, text],
    [root, inner, { ...text, text: "Edited" }, box],
    [root, { ...inner, style: { ...inner.style, scale: "-1 1", rotate: "90deg", overflow: "visible" } }, text, box],
    [root, inner, { ...text, parent: root.id }, box],
    [root, inner, box],
  ]) {
    const next = sources([...changed, second, leaf], initial);
    expect(next.frames.get(root.id)).not.toBe(initial.frames.get(root.id));
    expect(next.frames.get(second.id)).toBe(initial.frames.get(second.id));
    expect(previewContent(next, root)).not.toEqual(previewContent(initial, root));
    const undo = sources(doc.elements, next);
    expect(undo.frames.get(root.id)).not.toBe(next.frames.get(root.id));
    expect(previewContent(undo, root)).toEqual(previewContent(initial, root));
  }
});

it("shares copies without sharing an edited copy or freezing a token", () => {
  const copy = { ...root, id: "copy", x: 800, name: "Other" };
  const kid = { ...box, parent: root.id, style: { ...box.style, rotate: "@angle" } };
  const a = sources([root, kid, copy, { ...kid, id: "copy-kid", parent: copy.id }, second, leaf]);
  expect(previewContent(a, root)).toEqual(previewContent(a, copy));
  const b = frameSources(a.tree, [{ id: "angle", name: "Angle", kind: "Spacing", value: "30deg" }], a);
  expect(b.frames.get(root.id)).not.toBe(a.frames.get(root.id));
  expect(previewContent(a, root)).not.toEqual(previewContent(b, root));
  expect(b.frames.get(second.id)).toBe(a.frames.get(second.id));
});

it("invalidates previews when a token used only by styled text changes", () => {
  const styled = { ...text, runs: [{ start: 0, end: 1, style: { color: "@ink" } }] };
  const before = sources([root, inner, styled]);
  const after = frameSources(before.tree, [{ id: "ink", name: "Ink", kind: "Color", value: "#f00" }], before);
  expect(after.frames.get(root.id)).not.toBe(before.frames.get(root.id));
});

it("keeps dynamic media, blending, external backdrops and unconstrained frames live", () => {
  const blur = newEffect("Backdrop filter");
  const content = (l: Layer, outer = root) => previewContent(sources([outer, inner, l]), outer);
  for (const kind of ["Video", "React"] as const) expect(content({ ...box, kind })).toBeNull();
  for (const image of ["data:image/gif;base64,AAAA", "data:image/webp;base64,AAAA", "data:image/png;base64," + btoa("\x89PNG\r\n\x1a\n\0\0\0\0acTLxxxx")]) {
    expect(content({ ...box, effects: [{ ...newEffect("Fill"), fields: { type: "Image", image } }] })).toBeNull();
  }
  expect(content({ ...box, style: { ...box.style, width: "45vw" } })).toBeNull();
  expect(content({ ...box, effects: [{ ...blur, fields: { type: "blur", amount: "12px" } }] })).not.toBeNull();
  expect(content({ ...box, style: { ...box.style, mixBlendMode: "multiply" } })).toBeNull();
  expect(content({ ...box, effects: [blur] }, { ...root, effects: [] })).toBeNull();
  expect(content({ ...box, effects: [blur] }, { ...root, style: { ...root.style, borderRadius: "8px" } })).toBeNull();
  for (const [key, value] of [["overflow", "visible"], ["width", "fit-content"], ["padding", "400px"]]) {
    expect(sources([{ ...root, style: { ...root.style, [key]: value } }, inner]).frames.size).toBe(0);
  }
  expect(sources([{ ...root, effects: [newEffect("Shadow")] }, inner]).frames.size).toBe(0);
});

it("does not serialize unrelated tokens or disabled image data during a gesture", () => {
  const payload = "x".repeat(100_000);
  const fill = { ...newEffect("Fill"), enabled: false, fields: { type: "Image", image: payload } };
  const kid = { ...box, parent: root.id, effects: [fill] };
  const index = sources([root, kid]);
  const tokens = [{ id: "unused", name: "Unused", kind: "Color" as const, value: payload }];
  const key = previewContent({ ...index, tokens }, root, true);
  expect(key).toBeTruthy();
  expect(key!.length).toBeLessThan(4096);
});
