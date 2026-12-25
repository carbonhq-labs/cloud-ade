import { expect, it } from "vitest";
import { newLayer, type Document, type Layer } from "../document";
import { shareBox, spread, withShared } from "./sharedResize";
import { spreadable } from "./primitive";

const make = (id: string, x: number, y: number, w: number, h: number, more: Partial<Layer> = {}, style: Record<string, string> = {}): Layer => {
  const l = newLayer("Rectangle", "p", null, x, y);
  return { ...l, id, name: id, ...more, style: { ...l.style, width: w + "px", height: h + "px", ...style } };
};
const documentWith = (...elements: Layer[]): Document => ({ version: 1, pages: [{ id: "p", name: "Page", background: "#fff" }], elements, tokens: [] });
/** Unrotated layers on the page, as the board would measure them. */
const look = (l: Layer, width = parseFloat(l.style.width), height = parseFloat(l.style.height)) =>
  [l.id, { rect: { left: l.x, top: l.y, right: l.x + width, bottom: l.y + height }, width, height }] as const;
const placed = (doc: Document) => doc.elements.map((l) => [l.x, l.y, l.style.width, l.style.height]);

it("scales every layer inside the shared box, and touching layers still touch", () => {
  const doc = documentWith(make("a", 10, 10, 33, 20), make("b", 43, 10, 34, 40));
  const shared = shareBox(new Map(doc.elements.map((l) => look(l))))!;
  expect(shared.box).toEqual({ x: 10, y: 10, width: 67, height: 40 });
  const next = withShared(doc, shared, { x: 10, y: 10, width: 100, height: 80 }, false);
  expect(placed(next)).toEqual([[10, 10, "49px", "40px"], [59, 10, "51px", "80px"]]);
  const [a, b] = next.elements;
  expect(a.x + parseFloat(a.style.width)).toBe(b.x);
});

it("keeps the opposite edge where it was when the box grows up and left", () => {
  const doc = documentWith(make("a", 0, 0, 40, 40), make("b", 60, 60, 40, 40));
  const shared = shareBox(new Map(doc.elements.map((l) => look(l))))!;
  expect(placed(withShared(doc, shared, { x: -100, y: -100, width: 200, height: 200 }, false))).toEqual([[-100, -100, "80px", "80px"], [20, 20, "80px", "80px"]]);
});

it("leaves the side a drag never touched alone, down to a text's own height and a half pixel", () => {
  const text = make("t", 0, 0.5, 50, 0, { kind: "Text" }, { height: "fit-content" });
  const doc = documentWith(text, make("b", 60, 10.5, 40, 40));
  const shared = shareBox(new Map([look(text, 50, 18), look(doc.elements[1])]))!;
  expect(placed(withShared(doc, shared, { ...shared.box, width: 200 }, false))).toEqual([[0, 0.5, "100px", "fit-content"], [120, 10.5, "80px", "40px"]]);
});

it("resizes a layer inside a turned frame in its own directions", () => {
  const frame = make("f", 0, 0, 100, 100, { kind: "Frame" }, { rotate: "90deg" });
  const child = make("c", 0, 0, 20, 10, { parent: "f" });
  const doc = documentWith(frame, child, make("o", 200, 0, 20, 20));
  // Turned with its frame, the child stands 10 wide and 20 tall in the frame's top right corner.
  const shared = shareBox(new Map([["c", { rect: { left: 90, top: 0, right: 100, bottom: 20 }, width: 20, height: 10 }], look(doc.elements[2])]))!;
  const [, c] = withShared(doc, shared, { ...shared.box, width: shared.box.width * 2 }, false).elements;
  // Twice as wide on the page is twice its own height, and it still starts at the box's left edge.
  expect([c.style.width, c.style.height]).toEqual(["20px", "20px"]);
  expect([c.x, c.y]).toEqual([0, -10]);
});

it("holds a locked ratio exactly, and takes the new one when the drag was freed from it", () => {
  const doc = documentWith(make("a", 0, 0, 30, 20, { lockedRatio: 1.5 }), make("b", 30, 0, 30, 20));
  const shared = shareBox(new Map(doc.elements.map((l) => look(l))))!;
  const kept = withShared(doc, shared, { x: 0, y: 0, width: 65, height: 65 / 3 }, true).elements[0];
  expect(parseFloat(kept.style.width) / parseFloat(kept.style.height)).toBeCloseTo(1.5, 6);
  expect(kept.lockedRatio).toBe(1.5);
  expect(withShared(doc, shared, { x: 0, y: 0, width: 120, height: 20 }, false).elements[0].lockedRatio).toBe(3);
});

it("sizes an auto layout child without placing it, and answers the same document for no change", () => {
  const doc = documentWith(make("f", 0, 0, 200, 50, { kind: "Frame" }, { display: "flex" }), make("c", 7, 9, 20, 20, { parent: "f" }), make("d", 7, 9, 20, 20, { parent: "f" }));
  const at = (left: number) => ({ rect: { left, top: 0, right: left + 20, bottom: 20 }, width: 20, height: 20 });
  const shared = shareBox(new Map([["c", at(0)], ["d", at(20)]]))!;
  expect(placed(withShared(doc, shared, { x: 0, y: 0, width: 80, height: 20 }, false)).slice(1)).toEqual([[7, 9, "40px", "20px"], [7, 9, "40px", "20px"]]);
  expect(withShared(doc, shared, shared.box, false)).toBe(doc);
});

const item = (key: string, left: number, width: number) => ({ key, rect: { left, top: 0, right: left + width, bottom: 10 } });
const moves = (...items: ReturnType<typeof item>[]) => {
  const by = spread(items, "x");
  return by && Object.fromEntries(by);
};

it("spreads layers with equal gaps between the outermost edges, in their order on the page", () => {
  expect(moves(item("c", 90, 10), item("a", 0, 20), item("b", 22, 30))).toEqual({ a: 0, b: 18, c: 0 });
  // Too wide for the space, they overlap by the same amount.
  expect(moves(item("a", 0, 50), item("b", 5, 50), item("c", 50, 50))).toEqual({ a: 0, b: 20, c: 0 });
  // The outermost two stay, though a smaller one sits left of the first one's middle.
  expect(moves(item("wide", 0, 100), item("small", 10, 5), item("end", 200, 10))).toEqual({ wide: 0, small: 137.5, end: 0 });
});

it("spreads nothing where layers overlap too much, and moves nothing the second time", () => {
  expect(moves(item("wide", 0, 100), item("small", 10, 10), item("other", 30, 10))).toBeUndefined();
  expect(moves(item("a", 0, 100), item("b", 10, 100), item("c", 20, 5), item("d", 60, 5))).toBeUndefined();
  // Whatever the layers, what comes back stays inside and is spread already.
  let seed = 7;
  const random = (to: number) => ((seed = (seed * 48271) % 2147483647), seed % to);
  let spreads = 0;
  for (let run = 0; run < 2000; run++) {
    const items = Array.from({ length: 3 + random(4) }, (_, i) => item("l" + i, random(200), 1 + random(80)));
    const by = moves(...items);
    if (!by) continue;
    spreads++;
    const next = items.map((i) => item(i.key, i.rect.left + by[i.key], i.rect.right - i.rect.left));
    const edges = (list: typeof items) => [Math.min(...list.map((i) => i.rect.left)), Math.max(...list.map((i) => i.rect.right))];
    edges(next).forEach((e, i) => expect(e).toBeCloseTo(edges(items)[i], 6));
    for (const left of Object.values(moves(...next)!)) expect(Math.abs(left)).toBeLessThan(0.001);
  }
  expect(spreads).toBeGreaterThan(200);
});

it("spreads three or more layers of one free frame, and nothing else", () => {
  const doc = documentWith(
    make("free", 0, 0, 9, 9, { kind: "Frame" }), make("flow", 0, 0, 9, 9, { kind: "Frame" }, { display: "flex" }),
    ...["free", "flow"].flatMap((parent) => [1, 2, 3].map((n) => make(parent + n, n, 0, 1, 1, { parent }))), make("page", 0, 0, 9, 9));
  expect(spreadable(doc, ["free1", "free2", "free3"])).toEqual(["free1", "free2", "free3"]);
  expect(spreadable(doc, ["free1", "free2"])).toEqual([]);
  expect(spreadable(doc, ["flow1", "flow2", "flow3"])).toEqual([]);
  expect(spreadable(doc, ["free1", "free2", "page"])).toEqual([]);
  expect(spreadable(doc, ["free", "flow", "page"])).toEqual(["free", "flow", "page"]);
});
