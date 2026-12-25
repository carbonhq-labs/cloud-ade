import { describe, expect, it } from "vitest";
import { newEffect, newLayer, readDocument, type Document, type Layer } from "./document";
import { crossesLock, draftLock } from "./draftLock";
import { mergeDraft, mergeEdits } from "./draftMerge";

const layer = (id: string, parent: string | null = null, extra: Partial<Layer> = {}): Layer => ({
  ...newLayer(extra.kind ?? "Frame", extra.page ?? "p1", parent, 0, 0), effects: [], id, name: id, ...extra,
});
const page = (id: string) => ({ id, name: id, background: "#fff" });
const doc = (elements: Layer[], extra: Partial<Document> = {}): Document => ({ version: 1, pages: [page("p1")], tokens: [], elements, ...extra });
/** Everything a merge gives back must still load, or the draft could never be saved. */
const merge = (base: Document, draft: Document, saved: Document) => {
  const out = mergeDraft(base, draft, saved);
  expect(() => readDocument(JSON.stringify(out))).not.toThrow();
  return out;
};
const ids = (d: Document) => d.elements.map((l) => l.id);
const get = (d: Document, id: string) => d.elements.find((l) => l.id === id)!;
const edit = (d: Document, id: string, patch: Partial<Layer>): Document => ({ ...d, elements: d.elements.map((l) => (l.id === id ? { ...l, ...patch } : l)) });
const without = (d: Document, ...gone: string[]): Document => ({ ...d, elements: d.elements.filter((l) => !gone.includes(l.id)) });
const add = (d: Document, ...layers: Layer[]): Document => ({ ...d, elements: [...d.elements, ...layers] });

describe("merging a draft with a canvas that changed under it", () => {
  const base = doc([layer("home"), layer("title", "home", { kind: "Text" }), layer("cart"), layer("total", "cart", { kind: "Text" })]);

  it("keeps edits to different frames, and new layers from both", () => {
    const draft = add(edit(base, "title", { text: "Hello" }), layer("badge", "home"));
    const saved = add(edit(base, "total", { text: "$9" }), layer("note"));
    const out = merge(base, draft, saved);
    expect(get(out, "title").text).toBe("Hello");
    expect(get(out, "total").text).toBe("$9");
    expect(ids(out).sort()).toEqual(["badge", "cart", "home", "note", "title", "total"]);
    expect(get(out, "total")).toBe(get(saved, "total"));
  });

  it("gives back the saved objects where the draft changed nothing", () => {
    const saved = edit(base, "total", { x: 5 });
    const out = merge(base, JSON.parse(JSON.stringify(base)), saved);
    expect(out).toEqual(saved);
    out.elements.forEach((l, i) => expect(l).toBe(saved.elements[i]));
  });

  it("keeps both sides of one layer, and the draft's where they changed the same value", () => {
    const start = edit(base, "title", { style: { opacity: "10%", width: "10px" }, x: 1, y: 1 });
    const draft = edit(start, "title", { style: { opacity: "20%", width: "10px" }, x: 7, name: "drafted" });
    const saved = edit(start, "title", { style: { opacity: "30%", width: "20px" }, y: 9, name: "saved" });
    expect(get(merge(start, draft, saved), "title")).toMatchObject({ x: 7, y: 9, name: "drafted", style: { opacity: "20%", width: "20px" } });
  });

  it("merges effects by id", () => {
    const [fill, shadow, border] = [newEffect("Fill"), newEffect("Shadow"), newEffect("Border")];
    const start = edit(base, "home", { effects: [fill] });
    const draft = edit(start, "home", { effects: [{ ...fill, enabled: false }, shadow] });
    const saved = edit(start, "home", { effects: [border, fill] });
    expect(get(merge(start, draft, saved), "home").effects.map((e) => [e.id, e.enabled])).toEqual([[border.id, true], [fill.id, false], [shadow.id, true]]);
  });

  it("takes text with its runs, and a path with its size, from one side", () => {
    const start = doc([
      layer("t", null, { kind: "Text", text: "one", runs: [{ start: 0, end: 3, style: { color: "#111" } }] }),
      layer("v", null, { kind: "Vector", path: { d: "M0 0 L9 9", width: 9, height: 9, fillRule: "nonzero" }, style: { width: "9px", height: "9px" } }),
    ]);
    const draft = edit(edit(start, "t", { text: "a longer line", runs: undefined }), "v", { style: { width: "9px", height: "9px", opacity: "50%" } });
    const saved = edit(edit(start, "t", { runs: [{ start: 1, end: 3, style: { color: "#222" } }] }), "v",
      { path: { d: "M0 0 L20 20", width: 20, height: 20, fillRule: "nonzero" }, style: { width: "20px", height: "20px" } });
    const out = merge(start, draft, saved);
    expect(get(out, "t")).toMatchObject({ text: "a longer line" });
    expect(get(out, "t").runs).toBeUndefined();
    expect(get(out, "v")).toMatchObject({ path: { width: 20 }, style: { width: "20px", height: "20px", opacity: "50%" } });
  });

  it("deletes what one side deleted, but never what the other changed, nor the frames around it", () => {
    const deep = add(base, layer("row", "cart"), layer("price", "row", { kind: "Text" }));
    expect(ids(merge(deep, without(deep, "home", "title"), edit(deep, "total", { x: 3 })))).toEqual(["cart", "total", "row", "price"]);
    const kept = merge(deep, edit(deep, "price", { text: "$1" }), without(deep, "cart", "total", "row", "price"));
    expect(ids(kept).sort()).toEqual(["cart", "home", "price", "row", "title"]);
    expect(get(kept, "price").text).toBe("$1");
  });

  it("keeps a layer the other side put in a frame this one deleted", () => {
    const out = merge(base, add(base, layer("badge", "cart")), without(base, "cart", "total"));
    expect(ids(out).sort()).toEqual(["badge", "cart", "home", "title"]);
  });

  it("moves a layer with the position that belongs to its new frame", () => {
    const saved = edit(base, "title", { parent: "cart", x: 40, y: 50 });
    expect(get(merge(base, edit(base, "title", { x: 3, text: "Hi" }), saved), "title")).toMatchObject({ parent: "cart", x: 40, y: 50, text: "Hi" });
  });

  it("never puts two frames inside each other", () => {
    const out = merge(base, edit(base, "home", { parent: "cart" }), edit(base, "cart", { parent: "home" }));
    expect([get(out, "home").parent, get(out, "cart").parent]).toEqual(["cart", null]);
  });

  it("keeps a frame's children on its page", () => {
    const start = { ...base, pages: [page("p1"), page("p2")] };
    const moved = { ...start, elements: start.elements.map((l) => (["home", "title"].includes(l.id) ? { ...l, page: "p2" } : l)) };
    expect(get(merge(start, moved, add(start, layer("new", "home"))), "new").page).toBe("p2");
  });

  it("orders each frame's children on their own", () => {
    const start = doc([layer("a"), layer("a1", "a"), layer("a2", "a"), layer("b"), layer("b1", "b"), layer("b2", "b")]);
    const swap = (d: Document, x: string, y: string) => ({ ...d, elements: d.elements.map((l) => (l.id === x ? get(d, y) : l.id === y ? get(d, x) : l)) });
    const out = merge(start, swap(start, "a1", "a2"), swap(start, "b1", "b2"));
    const inside = (parent: string) => out.elements.filter((l) => l.parent === parent).map((l) => l.id);
    expect([inside("a"), inside("b")]).toEqual([["a2", "a1"], ["b2", "b1"]]);
  });

  it("keeps pages, dividers and tokens from both, and a deleted page something was put on", () => {
    const start = doc([], { pages: [page("p1"), page("p2"), page("p3")], dividers: [{ id: "d", index: 1 }] });
    const draft = { ...start, pages: [...start.pages, page("drafted")], tokens: [{ id: "ink", kind: "Color" as const, name: "Ink", value: "#111" }] };
    const saved = add({ ...start, pages: [page("p2"), page("p1"), page("p3")], dividers: [{ id: "d", index: 2 }] }, layer("x", null, { page: "p3" }));
    const out = merge(start, { ...draft, pages: draft.pages.filter((p) => p.id !== "p3") }, saved);
    expect(out.pages.map((p) => p.id).sort()).toEqual(["drafted", "p1", "p2", "p3"]);
    expect(out.pages.map((p) => p.id).filter((id) => id !== "drafted")).toEqual(["p2", "p1", "p3"]);
    expect(out.tokens).toEqual(draft.tokens);
    // Still between p1 and p3, one further on for the page the draft added.
    expect(out.dividers).toEqual([{ id: "d", index: 3 }]);
    expect(merge(doc([], { pages: [page("p1"), page("p2")] }), doc([], { pages: [page("p1")] }), doc([], { pages: [page("p2")] })).pages).toHaveLength(1);
  });

  it("keeps the value of a token the other side deleted", () => {
    const ink = { id: "ink", kind: "Opacity" as const, name: "Ink", value: "40%" };
    const start = { ...base, tokens: [ink] };
    const out = merge(start, { ...start, tokens: [] }, edit(start, "total", { style: { opacity: "@ink" } }));
    expect(get(out, "total").style.opacity).toBe("40%");
    expect(get(out, "home")).toBe(get(start, "home"));
  });

  it("puts two people's edits together only where neither loses a value", () => {
    const mine = add(edit(base, "title", { text: "Mine" }), layer("m"));
    expect(ids(mergeEdits(base, mine, add(edit(base, "total", { x: 4 }), layer("t")))!)).toHaveLength(6);
    expect(mergeEdits(base, mine, edit(base, "title", { text: "Theirs" }))).toBeNull();
  });
});

describe("what a draft holds", () => {
  const base = doc([layer("home"), layer("title", "home"), layer("cart"), layer("total", "cart")], {
    pages: [page("p1"), page("p2")], tokens: [{ id: "ink", kind: "Color", name: "Ink", value: "#111" }],
  });
  const draft = { ...edit(base, "title", { x: 9 }), pages: [...base.pages, page("p3")] };
  const lock = draftLock(base, draft);

  it("is the frame it changed, whole, and the page it added", () => {
    expect([...lock.roots]).toEqual(["home"]);
    expect([...lock.added]).toEqual(["p3"]);
    expect(lock.tokens.size).toBe(0);
    for (const held of [
      edit(draft, "home", { x: 1 }), edit(draft, "title", { x: 1 }), without(draft, "title"), without(draft, "home", "title"),
      add(draft, layer("new", "home")), edit(draft, "total", { parent: "home" }), add(draft, layer("new", null, { page: "p3" })),
      { ...draft, pages: base.pages },
    ]) expect(crossesLock(lock, draft, held)).toBe(true);
  });

  it("leaves every other frame, page and token free", () => {
    for (const free of [
      edit(draft, "total", { x: 1 }), without(draft, "cart", "total"), add(draft, layer("new")), add(draft, layer("new", null, { page: "p2" })),
      { ...draft, tokens: [] }, { ...draft, pages: draft.pages.filter((p) => p.id !== "p2") },
      { ...draft, elements: [...draft.elements.slice(2), ...draft.elements.slice(0, 2)] },
    ]) expect(crossesLock(lock, draft, free)).toBe(false);
  });

  it("holds both frames a layer moved between, and one whose children it reordered", () => {
    expect([...draftLock(base, edit(base, "total", { parent: "home" })).roots].sort()).toEqual(["cart", "home"]);
    const two = add(base, layer("tax", "cart"));
    expect([...draftLock(two, { ...two, elements: [two.elements[0], two.elements[1], two.elements[2], two.elements[4], two.elements[3]] }).roots]).toEqual(["cart"]);
    expect(draftLock(base, JSON.parse(JSON.stringify(base))).roots.size).toBe(0);
  });
});
