import { describe, expect, it } from "vitest";
import { newEffect, newLayer, readDocument, type Document } from "./document";
import { copyLayers, MAX_DEPTH, MAX_LAYERS, pasteLayers, readLayers, type Clip, type PasteTarget } from "./layerClipboard";

const PNG = "data:image/png;base64,iVBORw0KGgo=";

function canvas(): Document {
  const doc = readDocument('{"version":1,"elements":[]}');
  doc.tokens = [{ id: "ink", kind: "Color", name: "Ink", value: "#112233" }];
  const card = newLayer("Frame", doc.pages[0].id, null, 100, 50);
  card.name = "Card";
  const label = newLayer("Text", card.page, card.id, 10, 20);
  label.name = "Label";
  const fill = newEffect("Fill");
  fill.fields.color = "@ink";
  fill.stops = [{ id: "s1", at: "0%", color: "@ink" }];
  const image = newEffect("Fill");
  image.fields = { ...image.fields, type: "Image", image: PNG };
  label.effects = [fill, image];
  label.style.borderRadius = "@missing";
  doc.elements = [card, label];
  return doc;
}
const placed = (doc: Document) => (id: string) => {
  const l = doc.elements.find((x) => x.id === id)!;
  return { x: l.x, y: l.y, width: 100, height: 50 };
};
const page = (doc: Document) => doc.pages[0].id;
const paste = (doc: Document, clip: Clip, target: PasteTarget) => {
  const { layers, ids } = pasteLayers(clip, doc.tokens, target);
  return { doc: { ...doc, elements: [...doc.elements, ...layers] }, ids };
};

describe("layer clipboard", () => {
  it("pastes copies with new ids, keeping children, effects, images and tokens", () => {
    const doc = canvas();
    const clip = readLayers(copyLayers(doc, [doc.elements[0].id], placed(doc)));
    const { doc: next, ids } = paste(doc, clip, { page: page(doc), parent: null, origin: { x: 0, y: 0 } });
    expect(next.elements).toHaveLength(4);
    const copy = next.elements.find((l) => l.id === ids[0])!;
    expect(copy).toMatchObject({ name: "Card", parent: null, x: 100, y: 50, page: page(doc) });
    const label = next.elements.find((l) => l.parent === copy.id)!;
    const original = doc.elements[1];
    expect(label.id).not.toBe(original.id);
    expect(label.effects.map((e) => e.id)).not.toEqual(original.effects.map((e) => e.id));
    expect(label.effects[0].fields.color).toBe("@ink");
    expect(label.effects[0].stops![0]).toMatchObject({ color: "@ink" });
    expect(label.effects[0].stops![0].id).not.toBe("s1");
    expect(label.effects[1].fields.image).toBe(PNG);
    expect(next.tokens).toEqual(doc.tokens);
    expect(() => readDocument(JSON.stringify(next))).not.toThrow();
  });

  it("binds a token the target lacks to one of the same kind and name, else writes its value in", () => {
    const doc = canvas();
    const raw = copyLayers(doc, [doc.elements[0].id], placed(doc));
    const target = readDocument('{"version":1,"elements":[]}');
    const detached = paste(target, readLayers(raw), { page: page(target), parent: null, origin: { x: 0, y: 0 } }).doc;
    const label = detached.elements.find((l) => l.parent)!;
    expect(label.effects[0].fields.color).toBe("#112233");
    expect(label.effects[0].stops![0].color).toBe("#112233");
    expect(label.style.borderRadius).toBe("@missing");
    expect(detached.tokens).toEqual([]);

    target.tokens = [{ id: "brand-ink", kind: "Color", name: "Ink", value: "#000" }];
    const bound = paste(target, readLayers(raw), { page: page(target), parent: null, origin: { x: 0, y: 0 } }).doc;
    expect(bound.elements.find((l) => l.parent)!.effects[0].fields.color).toBe("@brand-ink");
  });

  it("copies a nested layer where it sits on the page, and pastes it into a frame's coordinates", () => {
    const doc = canvas();
    const [card, label] = doc.elements;
    const clip = readLayers(copyLayers(doc, [label.id], (id) => (id === label.id ? { x: 110, y: 70, width: 100, height: 50 } : placed(doc)(id))));
    expect(clip.elements).toHaveLength(1);
    expect(clip.elements[0]).toMatchObject({ parent: null, x: 110, y: 70 });
    const { doc: next, ids } = paste(doc, clip, {
      page: page(doc), parent: card.id, origin: { x: 100, y: 50 }, area: { left: 100, top: 50, right: 475, bottom: 350 },
    });
    expect(next.elements.find((l) => l.id === ids[0])).toMatchObject({ parent: card.id, x: 10, y: 20 });
  });

  it("centres layers in the area when none of them would show", () => {
    const doc = canvas();
    const clip = readLayers(copyLayers(doc, [doc.elements[0].id], placed(doc)));
    const area = { left: 1000, top: 1000, right: 2000, bottom: 1600 };
    const { doc: next, ids } = paste(doc, clip, { page: page(doc), parent: null, origin: { x: 0, y: 0 }, area });
    // The frame is 375 × 300, and positions land on whole pixels.
    expect(next.elements.find((l) => l.id === ids[0])).toMatchObject({ x: 1313, y: 1150 });
  });

  it("keeps a layer in place when only its turned box reaches the area", () => {
    const doc = canvas();
    const bar = newLayer("Rectangle", page(doc), null, 0, 200);
    bar.style = { ...bar.style, width: "400px", height: "20px", rotate: "90deg" };
    doc.elements = [bar];
    const clip = readLayers(copyLayers(doc, [bar.id], () => ({ x: 0, y: 200, width: 400, height: 20 })));
    // Upright, it spans 190–210 across and 10–410 down.
    const at = (area: PasteTarget["area"]) => pasteLayers(clip, [], { page: page(doc), parent: null, origin: { x: 0, y: 0 }, area }).layers[0];
    expect(at({ left: 150, top: 0, right: 250, bottom: 100 })).toMatchObject({ x: 0, y: 200 });
    expect(at({ left: 0, top: 150, right: 100, bottom: 250 })).toMatchObject({ x: -150, y: 190 });
  });

  it("keeps a copied frame and its child together when both are selected", () => {
    const doc = canvas();
    const clip = readLayers(copyLayers(doc, doc.elements.map((l) => l.id), placed(doc)));
    expect(clip.elements.filter((l) => l.parent === null)).toHaveLength(1);
    expect(clip.elements).toHaveLength(2);
  });

  it("refuses clipboard text that is not layers or would not pass as a canvas file", () => {
    const doc = canvas();
    const raw = JSON.parse(copyLayers(doc, [doc.elements[0].id], placed(doc)));
    const bad = (mutate: (clip: typeof raw) => void) => {
      const clip = structuredClone(raw);
      mutate(clip);
      return () => readLayers(JSON.stringify(clip));
    };
    expect(() => readLayers("not json")).toThrow();
    expect(() => readLayers(JSON.stringify({ ...raw, carbon: undefined }))).toThrow();
    expect(bad((c) => (c.elements[0].style.width = "url(https://example.com/x)"))).toThrow();
    expect(bad((c) => (c.elements[1].effects[1].fields.image = "https://example.com/x.png"))).toThrow();
    expect(bad((c) => (c.elements[1].parent = c.elements[1].id))).toThrow();
    expect(bad((c) => (c.elements[0].kind = "Script"))).toThrow();
    expect(bad((c) => (c.elements[1].parent = "elsewhere"))).toThrow();
    expect(bad((c) => (c.elements = []))).toThrow();
  });

  it("writes in the size a parent gave a layer once it leaves that parent", () => {
    const doc = canvas();
    const [card, label] = doc.elements;
    label.style = { ...label.style, width: "100%", height: "auto" };
    const clip = readLayers(copyLayers(doc, [label.id], () => ({ x: 0, y: 0, width: 145, height: 33 })));
    const styled = (parent: string | null, flow = false) =>
      pasteLayers(clip, doc.tokens, { page: page(doc), parent, flow, origin: { x: 0, y: 0 } }).layers[0].style;
    expect(styled(null)).toMatchObject({ width: "145px", height: "33px" });
    expect(styled("another frame")).toMatchObject({ width: "145px", height: "33px" });
    expect(styled("another grid", true)).toMatchObject({ width: "100%", height: "auto" });
    expect(styled(card.id)).toMatchObject({ width: "100%", height: "auto" });
  });

  it("refuses more layers, or deeper ones, than a canvas can draw, without walking them for long", () => {
    const nested = (depth: number) => {
      const doc = canvas();
      const frames = Array.from({ length: depth }, () => newLayer("Frame", page(doc), null, 0, 0));
      frames.forEach((l, i) => (l.parent = frames[i - 1]?.id ?? null));
      const clip = { carbon: "layers", version: 1, pages: [{ id: page(doc), name: "x", background: "#000" }], tokens: [], elements: frames };
      return JSON.stringify(clip);
    };
    expect(readLayers(nested(MAX_DEPTH)).elements).toHaveLength(MAX_DEPTH);
    expect(() => readLayers(nested(MAX_DEPTH + 1))).toThrow(/nested/);
    const started = performance.now();
    expect(() => readLayers(nested(MAX_LAYERS))).toThrow(/nested/);
    expect(() => readLayers(nested(MAX_LAYERS + 1))).toThrow(/too many/);
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it("refuses a token whose value would leave a canvas that cannot be read again", () => {
    const doc = canvas();
    const stroke = newEffect("Stroke");
    stroke.fields.color = "@ink";
    doc.elements[1].effects.push(stroke);
    doc.tokens[0].value = "";
    const clip = readLayers(copyLayers(doc, [doc.elements[0].id], placed(doc)));
    expect(() => pasteLayers(clip, [], { page: "p", parent: null, origin: { x: 0, y: 0 } })).toThrow();
  });

  it("keeps several layers in order and names them by their copies", () => {
    const doc = canvas();
    const note = newLayer("Rectangle", page(doc), null, 5, 6);
    note.name = "Note";
    doc.elements.push(note);
    const clip = readLayers(copyLayers(doc, [note.id, doc.elements[0].id], placed(doc)));
    const { doc: next, ids } = paste(doc, clip, { page: page(doc), parent: null, origin: { x: 0, y: 0 } });
    expect(ids.map((id) => next.elements.find((l) => l.id === id)!.name)).toEqual(["Card", "Note"]);
    expect(next.elements).toHaveLength(6);
  });

  it("drops keys the editor does not know", () => {
    const doc = canvas();
    const raw = JSON.parse(copyLayers(doc, [doc.elements[0].id], placed(doc)));
    raw.elements[0].onclick = "alert(1)";
    raw.elements[1].effects[0].extra = true;
    raw.elements[1].runs = [{ start: 0, end: 1, style: { fontWeight: "700" }, note: "x" }];
    raw.elements[1].effects[0].stops[0].note = "x";
    raw.tokens[0].note = "x";
    const clip = readLayers(JSON.stringify(raw));
    expect(clip.elements[0]).not.toHaveProperty("onclick");
    expect(clip.elements[1].effects[0]).not.toHaveProperty("extra");
    expect(clip.elements[1].runs).toEqual([{ start: 0, end: 1, style: { fontWeight: "700" } }]);
    expect(clip.elements[1].effects[0].stops![0]).not.toHaveProperty("note");
    expect(clip.tokens[0]).not.toHaveProperty("note");
  });
});
