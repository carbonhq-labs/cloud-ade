import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { arrangePages, canvasContent, newEffect, newLayer, pageEntries, readDocument, type Document, type Layer } from "./document";
import { crossesLock, draftLock } from "./draftLock";
import { mergeDraft, mergeEdits, same } from "./draftMerge";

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

  it("orders what both sides did between ends that stayed alike", () => {
    const rows = doc(["a", "b", "c", "d", "e", "f"].map((id) => layer(id)));
    const at = (d: Document, i: number, id: string) => ({ ...d, elements: [...d.elements.slice(0, i), layer(id), ...d.elements.slice(i)] });
    expect(ids(merge(rows, at(rows, 3, "draft"), at(rows, 3, "saved")))).toEqual(["a", "b", "c", "draft", "saved", "d", "e", "f"]);
    expect(ids(merge(rows, at(rows, 0, "draft"), at(rows, 6, "saved")))).toEqual(["draft", "a", "b", "c", "d", "e", "f", "saved"]);
    expect(ids(merge(rows, at(without(rows, "c"), 2, "draft"), without(rows, "b")))).toEqual(["a", "draft", "d", "e", "f"]);
    const swapped = { ...rows, elements: ["a", "d", "c", "b", "e", "f"].map((id) => layer(id)) };
    expect(ids(merge(rows, swapped, at(rows, 5, "saved")))).toEqual(["a", "d", "c", "b", "e", "saved", "f"]);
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

  it("keeps an addition to a list the other side emptied or never had", () => {
    const [old, added] = [newEffect("Fill"), newEffect("Shadow")];
    const start = edit(base, "home", { effects: [old] });
    const [emptied, more] = [edit(start, "home", { effects: [] }), edit(start, "home", { effects: [old, added] })];
    for (const out of [merge(start, emptied, more), merge(start, more, emptied)]) expect(get(out, "home").effects).toEqual([added]);
    const [first, second] = ["one", "two"].map((id) => ({ id, points: [[0, 0]] as [number, number][] }));
    const pen = (strokes?: (typeof first)[]) => ({ ...base, pages: [{ ...page("p1"), strokes }] });
    expect(merge(pen([first]), pen([]), pen([first, second])).pages[0].strokes).toEqual([second]);
    expect(merge(pen([first]), pen(), pen([first, second])).pages[0].strokes).toEqual([second]);
    expect(merge(pen(), pen([first]), pen([second])).pages[0].strokes!.map((s) => s.id).sort()).toEqual(["one", "two"]);
    expect(merge(pen([first]), pen([]), pen([first])).pages[0].strokes).toEqual([]);
  });

  it("keeps both replies to one comment, in time order", () => {
    const say = (text: string, minute: number) => ({ text, author: "user", timestamp: `2026-12-25T10:0${minute}:00.000Z` });
    const thread = (...replies: ReturnType<typeof say>[]) => ({ ...base, pages: [{ ...page("p1"), comments: [{ id: "c", x: 0, y: 0, text: "Hi", replies }] }] });
    const [a, mine, theirs] = [say("a", 1), say("mine", 2), say("theirs", 3)];
    for (const [draft, saved] of [[theirs, mine], [mine, theirs]])
      expect(merge(thread(a), thread(a, draft), thread(a, saved)).pages[0].comments![0].replies).toEqual([a, mine, theirs]);
    expect(merge(thread(a, a), thread(a, a, mine), thread(a, a)).pages[0].comments![0].replies).toEqual([a, a, mine]);
    expect(mergeEdits(thread(a), thread(a, mine), thread(a, theirs))!.pages[0].comments![0].replies).toHaveLength(3);
  });

  it("deletes a divider whose place only moved, and gives the other side none it never had", () => {
    const start = doc([], { pages: [page("p1"), page("p2")], dividers: [{ id: "d", index: 1 }] });
    const above = { ...start, pages: [page("p0"), ...start.pages], dividers: [{ id: "d", index: 2 }] };
    expect(merge(start, { ...start, dividers: [] }, above).dividers).toEqual([]);
    expect(merge(start, above, { ...start, dividers: [] }).dividers).toEqual([]);
    // An edit made on the board, beside a draft that added the divider, put onto the file.
    const saved = doc([], { pages: start.pages });
    expect(merge(start, above, saved)).toEqual({ ...saved, pages: above.pages });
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

  it("is never all that is left: the last saved page and a draft's divider stay", () => {
    const start = doc([], { pages: [page("p1")] });
    const board = { ...start, pages: [page("p1"), page("drafted")], dividers: [{ id: "d", index: 1 }] };
    const held = draftLock(start, board);
    expect(crossesLock(held, board, { ...board, pages: [page("drafted")], dividers: [{ id: "d", index: 0 }] })).toBe(true);
    expect(crossesLock(held, board, { ...board, dividers: [] })).toBe(true);
    expect(crossesLock(held, board, { ...board, pages: [page("new"), ...board.pages], dividers: [{ id: "d", index: 2 }] })).toBe(false);
  });

  it("holds both frames a layer moved between, and one whose children it reordered", () => {
    expect([...draftLock(base, edit(base, "total", { parent: "home" })).roots].sort()).toEqual(["cart", "home"]);
    const two = add(base, layer("tax", "cart"));
    expect([...draftLock(two, { ...two, elements: [two.elements[0], two.elements[1], two.elements[2], two.elements[4], two.elements[3]] }).roots]).toEqual(["cart"]);
    expect(draftLock(base, JSON.parse(JSON.stringify(base))).roots.size).toBe(0);
  });
});

describe("an edit made on the board beside a draft", () => {
  /** Mulberry32, so a failure can be run again from its seed. */
  const random = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  /** One edit, chosen once and then made on any document that holds what it names. */
  const anEdit = (d: Document, next: () => number, tag: string): ((d: Document) => Document) => {
    const one = <T,>(list: T[]) => list[Math.floor(next() * list.length)];
    const [l, p, frames] = [one(d.elements), one(d.pages), d.elements.filter((e) => e.kind === "Frame")];
    const n = Math.floor(next() * 100);
    switch (Math.floor(next() * 10)) {
      case 0: return (x) => (l ? edit(x, l.id, { x: n }) : x);
      case 1: return (x) => (l ? edit(x, l.id, { effects: [...get(x, l.id).effects, { ...newEffect("Fill"), id: tag }] }) : x);
      case 2: return (x) => (l ? edit(x, l.id, { effects: [] }) : x);
      case 3: return (x) => {
        const gone = new Set([l?.id]);
        for (const e of x.elements) if (e.parent && gone.has(e.parent)) gone.add(e.id);
        return without(x, ...([...gone].filter(Boolean) as string[]));
      };
      case 4: {
        const parent = frames.length && next() < 0.7 ? one(frames) : null;
        return (x) => add(x, layer(tag, parent?.id ?? null, { page: parent?.page ?? p.id, x: n }));
      }
      case 5: return (x) => ({ ...x, pages: x.pages.map((q) => (q.id === p.id ? { ...q, comments: [...(q.comments ?? []), { id: tag, x: n, y: 0, text: tag }] } : q)) });
      case 6: return (x) => ({ ...x, pages: [page(tag), ...x.pages], dividers: x.dividers?.map((v) => ({ ...v, index: v.index + 1 })) });
      case 7: return (x) => {
        const entries = pageEntries(x).filter((e) => e.id !== p.id);
        return entries.some((e) => "page" in e) ? { ...arrangePages(x, entries), elements: x.elements.filter((e) => e.page !== p.id) } : x;
      };
      case 8: return (x) => arrangePages(x, [...pageEntries(x), { id: tag, kind: "divider" as const }]);
      default: {
        const gone = one(d.dividers ?? [])?.id;
        return (x) => arrangePages(x, pageEntries(x).filter((e) => e.id !== gone));
      }
    }
  };

  it("reaches the file as if there were no draft, whatever the two change", () => {
    const start = doc([layer("a"), layer("a1", "a"), layer("a2", "a"), layer("b"), layer("b1", "b"), layer("c", null, { page: "p2" }), layer("c1", "c", { page: "p2" })],
      { pages: [page("p1"), page("p2")], dividers: [{ id: "d", index: 1 }] });
    // Each one's place in the file is the merge's to choose; what it says is not.
    const said = (d: Document) => {
      const rows = <T extends { id: string }>(list: T[] = []) => Object.fromEntries(list.map((row) => [row.id, row]));
      return { layers: rows(d.elements), pages: rows(d.pages), dividers: (d.dividers ?? []).map((v) => v.id).sort(), tokens: d.tokens };
    };
    let made = 0;
    for (let seed = 1; seed <= 1500; seed++) {
      const next = random(seed);
      let drafted = start;
      for (let i = 0; i < 3; i++) drafted = anEdit(drafted, next, "draft" + i)(drafted);
      let [saved, board] = [start, drafted];
      for (let i = 0; i < 4; i++) {
        const change = anEdit(board, next, "mine" + i);
        const after = change(board);
        // What only the draft holds is refused, and names nothing the file could change.
        if (same(after, board) || crossesLock(draftLock(saved, board), board, after)) continue;
        const file = mergeDraft(board, after, saved);
        expect(said(file), `seed ${seed}, edit ${i}`).toEqual(said(change(saved)));
        expect(() => readDocument(JSON.stringify(file)), `seed ${seed}, edit ${i}`).not.toThrow();
        [saved, board] = [file, after];
        made++;
      }
    }
    expect(made).toBeGreaterThan(1500);
  });
});

it("merges in the bundle the server runs", () => {
  const bundle = readFileSync(new URL("../../../src-tauri/src/canvas_agent.generated.js", import.meta.url), "utf8");
  const agent = runInNewContext(bundle + "\nCanvasAgent", { crypto, TextEncoder });
  const base = doc([layer("home"), layer("cart")]);
  const [draft, saved] = [edit(base, "home", { x: 5 }), edit(base, "cart", { x: 9 })];
  const { content } = JSON.parse(agent.merge(...[base, draft, saved].map((d) => canvasContent(d))));
  expect(content).toBe(canvasContent(readDocument(canvasContent(mergeDraft(base, draft, saved)))));
  expect(readDocument(content).elements.map((l) => l.x)).toEqual([5, 9]);
});
