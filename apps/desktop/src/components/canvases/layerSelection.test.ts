import { beforeEach, expect, it, vi } from "vitest";
import { newLayer, readDocument, type Document, type Layer } from "./document";
import { pageLayers } from "./pageLayers";
import { editLayers } from "./layerEdit";
import { selectionRoots, wrapLayers, wrapSelection } from "./layerSelection";

// No browser lays anything out here, so each test says what size a layer draws at.
type Drawn = { x: number; y: number; width: number; height: number };
const layout = vi.hoisted(() => ({ runs: 0, draw: (_l: Layer, _doc: Document): Drawn => ({ x: 0, y: 0, width: 0, height: 0 }) }));
vi.mock("./measureExport", () => ({
  measureExport: (doc: Document) => ++layout.runs && new Map(doc.elements.map(l => [l.id, layout.draw(l, doc)])),
}));
const px = (value: string, otherwise: number) => value.endsWith("px") ? parseFloat(value) : otherwise;
beforeEach(() => {
  layout.runs = 0;
  layout.draw = (l) => ({ x: l.x, y: l.y, width: px(l.style.width, 0), height: px(l.style.height, 0) });
});

it("wraps each sibling set in document order and keeps a selected descendant in its original subtree", () => {
  const frame = newLayer("Frame", "p", null, 30, 50);
  const inner = newLayer("Text", "p", frame.id, 10, 10);
  const other = newLayer("Frame", "p", null, 500, 40);
  const a = newLayer("Rectangle", "p", other.id, -10, 20);
  const b = newLayer("Rectangle", "p", other.id, 200, 60);
  const doc: Document = { version: 1, pages: [{ id: "p", name: "Page", background: "#fff" }], tokens: [], elements: [frame, inner, other, a, b] };
  const roots = selectionRoots([b, frame, a, inner], pageLayers(doc.elements, "p"));
  const boxes = new Map(roots.map(l => [l.id, { x: l.x, y: l.y, w: parseFloat(l.style.width), h: parseFloat(l.style.height) }]));
  const wrapped = wrapLayers(doc, roots, boxes, "Group");
  const result = readDocument(JSON.stringify(wrapped.doc));
  const [top, nested] = wrapped.ids;
  expect(result.elements.find(l => l.id === top)).toMatchObject({ group: true, parent: null, x: 30, y: 50, effects: [] });
  expect(result.elements.find(l => l.id === nested)).toMatchObject({ parent: other.id, x: -10, y: 20, style: { width: "330px", height: "120px" } });
  expect(result.elements.filter(l => l.parent === nested).map(l => [l.id, l.x, l.y])).toEqual([[a.id, 0, 0], [b.id, 210, 40]]);
  expect(result.elements.find(l => l.id === inner.id)).toEqual(inner);
});

it("resizes each selected vector's path without touching unselected layers", () => {
  const a = newLayer("Vector", "p", null, 0, 0);
  const b = newLayer("Vector", "p", null, 30, 20);
  const c = newLayer("Rectangle", "p", null, 60, 40);
  const doc: Document = { version: 1, pages: [], tokens: [], elements: [a, b, c] };
  const result = editLayers(doc, new Set([a.id, b.id]), l => ({ ...l, style: { ...l.style, width: "50px" } }));
  expect(result.elements.slice(0, 2).map(l => l.path!.width)).toEqual([50, 50]);
  expect(result.elements[2]).toBe(c);
});

it.each(["Group", "Frame"] as const)("preserves inherited text styles through a new %s", kind => {
  const frame = newLayer("Frame", "p", null, 20, 20);
  frame.style.fontSize = "32px";
  const text = newLayer("Text", "p", frame.id, 0, 0);
  text.style.fontSize = "inherit";
  const doc: Document = { version: 1, pages: [], tokens: [], elements: [frame, text] };
  const boxes = new Map([[text.id, { x: 0, y: 0, w: 120, h: 44 }]]);
  const wrapped = wrapLayers(doc, [text], boxes, kind);
  const wrapper = wrapped.doc.elements.find(l => l.id === wrapped.ids[0])!;
  expect(wrapper.style.fontSize).toBeUndefined();
  expect(wrapper.style.fontFamily).toBeUndefined();
  expect(wrapped.doc.elements.find(l => l.id === text.id)?.style.fontSize).toBe("inherit");
});

const board = {} as HTMLElement;
const documentWith = (...elements: Layer[]): Document => ({ version: 1, pages: [], tokens: [], elements });
const wrap = (doc: Document, layers: Layer[], kind: "Group" | "Frame" = "Group") => {
  const { doc: next, ids } = wrapSelection(doc, "p", layers.map(l => l.id), board, kind);
  return { wrapper: next.elements.find(l => l.id === ids[0])!, find: (l: Layer) => next.elements.find(x => x.id === l.id)! };
};
const sized = (kind: Layer["kind"], parent: Layer | null, x: number, width: string, height: string) => {
  const l = newLayer(kind, "p", parent?.id ?? null, x, 0);
  Object.assign(l.style, { width, height });
  return l;
};

it("keeps a layer hugging where it draws the same in the wrapper", () => {
  const hugs = sized("Frame", null, 0, "fit-content", "fit-content"), beside = sized("Rectangle", null, 100, "20px", "20px");
  layout.draw = l => ({ x: l.x, y: l.y, width: px(l.style.width, 60), height: px(l.style.height, 40) });
  const { wrapper, find } = wrap(documentWith(hugs, beside), [hugs, beside]);
  expect(find(hugs).style).toEqual(hugs.style);
  expect(wrapper.style).toMatchObject({ width: "120px", height: "40px" });
});

it("writes down only the size that would change", () => {
  const text = sized("Text", null, 0, "fit-content", "fit-content"), beside = sized("Rectangle", null, 100, "20px", "20px");
  // The page gives a text no room to spread out, and the wrapper does.
  layout.draw = l => ({ x: l.x, y: l.y, width: px(l.style.width, l.parent ? 90 : 43), height: px(l.style.height, l.parent && l.style.width === "fit-content" ? 20 : 40) });
  const { find } = wrap(documentWith(text, beside), [text, beside]);
  expect(find(text).style).toEqual({ ...text.style, width: "43px" });
});

it("lets a percentage of nothing hug where pixels would stretch what is inside", () => {
  const parent = sized("Frame", null, 0, "200px", "fit-content"), column = sized("Frame", parent, 0, "100px", "100%");
  const half = sized("Rectangle", column, 0, "40px", "50%"), beside = sized("Rectangle", parent, 120, "20px", "20px");
  layout.draw = (l, doc) => {
    const height = doc.elements.find(x => x.id === column.id)!.style.height;
    return { x: l.x, y: l.y, width: px(l.style.width, 0), height: l.id === half.id ? (height.endsWith("px") ? 20 : 0)
      : l.id === column.id ? px(height, height === "100%" && l.parent !== parent.id ? 60 : 40) : px(l.style.height, 40) };
  };
  const { find } = wrap(documentWith(parent, column, half, beside), [column, beside]);
  expect(find(column).style.height).toBe("fit-content");
  expect(find(half).style.height).toBe("50%");
});

it.each([["flex", /in this auto layout/], ["block", /fixed sizes/]])("refuses a wrap in a %s parent that nothing keeps in place, and changes nothing", (display, message) => {
  const parent = sized("Frame", null, 0, "200px", "100px"), a = sized("Text", parent, 0, "fit-content", "20px"), b = sized("Rectangle", parent, 50, "20px", "20px");
  parent.style.display = display;
  layout.draw = (l, doc) => ({ x: l.x, y: l.y, width: l.id === a.id && doc.elements.length > 3 ? 70 : px(l.style.width, 40), height: px(l.style.height, 20) });
  const doc = documentWith(parent, a, b), before = structuredClone(doc);
  expect(() => wrap(doc, [a, b])).toThrow(message);
  expect(doc).toEqual(before);
});

it("refuses a wrap that taking the layers back out would not undo", () => {
  const grid = sized("Frame", null, 0, "fit-content", "100px"), a = sized("Text", grid, 0, "50%", "20px"), b = sized("Rectangle", grid, 50, "20px", "20px");
  grid.style.display = "grid";
  // The grid is as wide as its text's words, unless the text has a width of its own.
  layout.draw = (l, doc) => {
    const text = doc.elements.find(x => x.id === a.id)!, narrow = text.parent === grid.id && text.style.width !== "50%";
    return { x: l.x, y: l.y, width: l.id === grid.id ? (narrow ? 60 : 80) : px(l.style.width, l.parent === grid.id ? 40 : 35), height: px(l.style.height, 20) };
  };
  expect(() => wrap(documentWith(grid, a, b), [a, b])).toThrow(/in this auto layout/);
});

it.each(["Group", "Frame"] as const)("neither clips nor isolates what a %s holds", kind => {
  const a = sized("Rectangle", null, 0, "20px", "20px"), b = sized("Rectangle", null, 50, "20px", "20px");
  expect(wrap(documentWith(a, b), [a, b], kind).wrapper.style).toMatchObject({ overflow: "visible", rotate: "0deg" });
  b.style.mixBlendMode = "multiply";
  expect(wrap(documentWith(a, b), [a, b], kind).wrapper.style.rotate).toBe("none");
  // One wrapper inside another lets the blend out of both.
  const blended = sized("Frame", null, 0, "50px", "50px");
  blended.style.rotate = "none";
  expect(wrap(documentWith(a, blended), [a, blended], kind).wrapper.style.rotate).toBe("none");
});

it("writes down a width that only the auto layout held", () => {
  const column = sized("Frame", null, 0, "240px", "100px"), a = sized("Text", column, 0, "auto", "20px"), b = sized("Rectangle", column, 0, "20px", "20px");
  Object.assign(column.style, { display: "flex", flexDirection: "column", alignItems: "stretch" });
  // Its words fill the line today, so hugging would draw the same.
  layout.draw = l => ({ x: l.x, y: l.y, width: px(l.style.width, 240), height: px(l.style.height, 20) });
  expect(wrap(documentWith(column, a, b), [a, b]).find(a).style.width).toBe("240px");
  column.style.alignItems = "center";
  expect(wrap(documentWith(column, a, b), [a, b]).find(a).style.width).toBe("auto");
});

it("writes every size that differs after one look", () => {
  const parent = sized("Frame", null, 0, "200px", "100px"), a = sized("Rectangle", parent, 0, "50%", "50%"), b = sized("Text", parent, 0, "25%", "fit-content");
  layout.draw = l => {
    const held = l.parent === parent.id || !l.parent, share = l.id === a.id ? (held ? 100 : 60) : held ? 50 : 30;
    // A text is taller where it is narrower, so its height comes right with its width.
    return { x: l.x, y: l.y, width: px(l.style.width, share), height: px(l.style.height, l.id === b.id && l.style.width.endsWith("px") ? 50 : held ? 50 : 30) };
  };
  const { find } = wrap(documentWith(parent, a, b), [a, b]);
  expect([find(a).style.width, find(a).style.height]).toEqual(["100px", "50px"]);
  expect([find(b).style.width, find(b).style.height]).toEqual(["50px", "fit-content"]);
  expect(layout.runs).toBe(3);
});
