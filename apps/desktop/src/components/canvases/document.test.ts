import { describe, expect, it } from "vitest";
import { importTokens, normalizeToken } from "./importTokens";
import { commentThreadText, duplicateLayer, layerAppearance, newEffect, newLayer, readDocument, removeToken, type Token } from "./document";

describe("project canvas documents", () => {
  const legacy = '{"version":1,"elements":[]}';
  it("opens existing empty canvases on their first page", () => {
    const doc = readDocument(legacy);
    expect(doc.pages).toHaveLength(1);
    expect(readDocument(JSON.stringify(doc))).toEqual(doc);
  });
  it("refuses a partial CLI read written over the file, even with its version put back", () => {
    const { pages, tokens } = readDocument(legacy);
    const layers = [newLayer("Frame", pages[0].id, null, 0, 0)];
    expect(readDocument(JSON.stringify({ version: 1, pages, tokens, elements: layers })).elements).toHaveLength(1);
    for (const part of [{ page: pages[0], layers, tokens }, { pages, layers, tokens }])
      expect(() => readDocument(JSON.stringify({ version: 1, ...part }))).toThrow("Unsupported canvas format");
  });
  it("round trips page markup and rejects a stroke with malformed coordinates", () => {
    const doc = readDocument(legacy);
    doc.pages[0].strokes = [{ id: "stroke", points: [[-4.5, 22], [17, 30]] }];
    doc.pages[0].comments = [{ id: "pin", x: 17, y: 30, text: "Round this corner" }];
    expect(readDocument(JSON.stringify(doc)).pages[0].comments?.[0]).toEqual({
      ...doc.pages[0].comments[0], author: null, timestamp: null, replies: [], status: "open",
    });
    doc.pages[0].strokes[0].points[1][0] = NaN;
    expect(() => readDocument(JSON.stringify(doc))).toThrow();
  });
  it("rejects unsupported versions and cyclic layer trees", () => {
    const doc = readDocument(legacy);
    const frame = newLayer("Frame", doc.pages[0].id, null, 0, 0);
    frame.parent = frame.id;
    expect(() => readDocument(JSON.stringify({ ...doc, elements: [frame] }))).toThrow(/hierarchy/);
    expect(() => readDocument('{"version":2,"elements":[]}')).toThrow(/format/);
  });
  it("updates bound paint on multiple layers and detaches to the latest value on deletion", () => {
    const doc = readDocument(legacy);
    const token: Token = { id: "ink", kind: "Color", name: "Brand", value: "#123abc" };
    doc.tokens = [token];
    doc.pages[0].background = "@ink";
    doc.elements = ["Frame", "Text"].map((_, i) =>
      newLayer(i ? "Text" : "Frame", doc.pages[0].id, null, 0, 0),
    );
    doc.elements.forEach((l) => {
      l.effects[0].fields.color = "@ink";
    });
    token.value = "#abcdef";
    doc.elements.forEach((l) => {
      const { background, color } = layerAppearance(l, doc.tokens);
      expect(l.kind === "Text" ? color : background).toContain("#abcdef");
    });
    const detached = removeToken(doc, token);
    expect(detached.pages[0].background).toBe("#abcdef");
    expect(detached.elements.map((l) => l.effects[0].fields.color)).toEqual(["#abcdef", "#abcdef"]);
  });
  it("composes independent outlines, borders, shadows, text stroke and ordered filters", () => {
    const layer = newLayer("Text", "page-1", null, 0, 0);
    layer.effects.push(
      ...(
        [
          "Outline",
          "Border",
          "Shadow",
          "Inner shadow",
          "Text stroke",
          "Filter",
          "Backdrop filter",
          "Filter",
        ] as const
      ).map(newEffect),
    );
    layer.effects.at(-1)!.fields = { type: "invert", amount: "50%" };
    const style = layerAppearance(layer, []);
    expect(style.filter).toBe("blur(4px) invert(50%)");
    expect(style.backdropFilter).toBe("blur(4px)");
    expect(style.boxShadow).toContain(", inset ");
    expect(style.outline).toBe("1px solid #222222");
    expect(style.borderRight).toBe("1px solid #222222");
    expect(style.WebkitTextStroke).toBe("1px #222222");
    layer.effects.at(-1)!.enabled = false;
    expect(layerAppearance(layer, []).filter).toBe("blur(4px)");
  });
  it("reads typed front matter, references, interleaved YAML and CSS variables", () => {
    const source = [
      "---",
      "colors:",
      "  primary: '#112233'",
      "  link: '{colors.primary}'",
      "rounded: {card: 8}",
      "typography:",
      "  heading:",
      "    fontSize: 2rem",
      "    fontFamily: Geist",
      "---",
      "```yaml",
      "spacing: {gutter: 16px}",
      "```",
      "```css",
      ":root { --color-accent: #123abc; }",
      "```",
    ].join("\n");
    expect(importTokens(source).map((t) => [t.name, t.kind, t.value])).toEqual([
      ["primary", "Color", "#112233"],
      ["link", "Color", "#112233"],
      ["card", "Radius", "8px"],
      ["heading.fontSize", "Font size", "2rem"],
      ["heading.fontFamily", "Font family", "Geist"],
      ["gutter", "Spacing", "16px"],
      ["color-accent", "Color", "#123abc"],
    ]);
  });
  it("uses the top enabled border for each side", () => {
    const layer = newLayer("Frame", "page-1", null, 0, 0);
    const top = newEffect("Border");
    top.fields.sides = "Top";
    top.fields.width = "4px";
    layer.effects = [top, newEffect("Border")];
    expect(layerAppearance(layer, []).borderTop).toBe("4px solid #222222");
    expect(layerAppearance(layer, []).borderBottom).toBe("1px solid #222222");
    top.enabled = false;
    expect(layerAppearance(layer, []).borderTop).toBe("1px solid #222222");
  });
  it("accepts embedded raster fills and restricts styles to canvas properties and local values", () => {
    const layer = newLayer("Frame", "page-1", null, 0, 0);
    const canvas = () => JSON.stringify({ ...readDocument(legacy), elements: [layer] });
    layer.effects[0].fields.image = "data:image/png;base64,AAAA";
    expect(() => readDocument(canvas())).not.toThrow();
    layer.style.position = "fixed";
    expect(() => readDocument(canvas())).toThrow();
    delete layer.style.position;
    layer.effects[0].fields.image = "https://example.com/image.png";
    expect(() => readDocument(canvas())).toThrow();
    delete layer.effects[0].fields.image;
    layer.effects[0].fields.color = "var(--primary)";
    expect(() => readDocument(canvas())).toThrow();
  });
  it("imports self-contained values and resolves whole-token aliases", () => {
    const tokens = importTokens(
      "--color-ink: #334455; --color-title: var(--color-ink); --radius-sm: calc(var(--radius) - 4px);",
    );
    expect(tokens.map((t) => t.value)).toEqual(["#334455", "#334455"]);
    expect(["0.5", "50", "50%"].map((v) => normalizeToken("Opacity", v))).toEqual(["50%", "50%", "50%"]);
  });
});

it("validates vector geometry, dimensions and hierarchy", () => {
  const vector = newLayer("Vector", "page-1", null, 0, 0);
  vector.path!.d = "M0 0 L1 1";
  const read = (...elements: unknown[]) => readDocument(JSON.stringify({ version: 1, elements }));
  expect(read(vector).elements[0]).toEqual(vector);
  expect(() => read({ ...vector, path: { ...vector.path, d: "m0 0" } })).toThrow();
  expect(() => read({ ...vector, kind: "Rectangle" })).toThrow();
  expect(() => read({ ...vector, style: { ...vector.style, width: "1em" } })).toThrow();
  expect(() => read(vector, newLayer("Rectangle", "page-1", vector.id, 0, 0))).toThrow(/hierarchy/);
});

it("duplicates a row in sibling order and maps its nested paints independently", () => {
  const doc = readDocument('{"version":1,"elements":[]}');
  const row = newLayer("Frame", doc.pages[0].id, null, 12, 8);
  const label = newLayer("Text", row.page, row.id, 0, 4);
  const fill = newEffect("Fill");
  fill.stops = [{ id: "stop", at: "50%", color: "@ink" }];
  label.effects = [fill];
  const next = newLayer("Frame", row.page, null, 0, 0);
  doc.elements = [label, row, next];
  const { elements, copies } = duplicateLayer(doc, { id: row.id, count: 2, offset: "-3,4" });
  expect(elements.filter(l => !l.parent).map(l => l.id)).toEqual([row.id, copies[0].id, copies[1].id, next.id]);
  for (const [i, copy] of copies.entries()) {
    expect(elements.find(l => l.id === copy.id)).toMatchObject({ x: 12 - 3 * (i + 1), y: 8 + 4 * (i + 1) });
    const cloned = elements.find(l => l.id === copy.idMap[label.id])!;
    expect(cloned.parent).toBe(copy.id);
    expect(cloned.effects[0].id).toBe(copy.effectIds[label.id][fill.id]);
    expect(cloned.effects[0].id).not.toBe(fill.id);
    expect(cloned.effects[0].stops?.[0]).toEqual({ ...fill.stops[0], id: copy.stopIds[label.id][fill.id].stop });
    expect(cloned.effects[0].fields).not.toBe(fill.fields);
  }
  expect(doc.elements).toEqual([label, row, next]);
});

it("preserves vector, media, and React content when copying across pages", () => {
  const doc = readDocument('{"version":1,"elements":[]}');
  const [page] = doc.pages;
  doc.pages.push({ ...page, id: "second" });
  const frame = newLayer("Frame", page.id, null, 0, 0);
  const parent = newLayer("Frame", "second", null, 4, 5);
  const children = (["React", "Vector", "Video"] as const).map(kind =>
    newLayer(kind, page.id, frame.id, 6, 7));
  children[0].css = "main { color: red }";
  children[2].video = "data:video/mp4;base64,AAAA";
  doc.elements = [frame, ...children, parent];
  const { elements, copies: [copy] } = duplicateLayer(doc, { id: frame.id, parent: parent.id, x: 8, y: 9 });
  expect(elements.find(l => l.id === copy.id)).toMatchObject({ parent: parent.id, page: "second", x: 8, y: 9 });
  for (const child of children) {
    const cloned = elements.find(l => l.id === copy.idMap[child.id])!;
    expect(cloned).toEqual({ ...child, page: "second", id: cloned.id, parent: copy.id,
      effects: child.effects.map(effect => ({ ...effect, id: copy.effectIds[child.id][effect.id] })) });
  }
});

it("sends the root message and each attributed reply in order", () => {
  const text = commentThreadText({ id: "pin", x: 0, y: 0, text: "Align this",
    replies: [{ author: "session-1", timestamp: "2026-11-29T12:00:00Z", text: "Aligned" }],
  });
  expect(text).toBe("Thread pin (open)\n\nUnknown author\nAlign this\n\nsession-1 · 2026-11-29T12:00:00Z\nAligned");
});

describe("text paint", () => {
  const text = (fill: Record<string, string>) => {
    const layer = newLayer("Text", "page-1", null, 0, 0);
    Object.assign(layer.effects[0].fields, fill);
    return layer;
  };
  const clipped = { backgroundClip: "text", WebkitBackgroundClip: "text", color: "transparent" };

  it("paints a single solid fill as the text's colour, with nothing clipped", () => {
    const style = layerAppearance(text({ color: "#123456" }), []);
    expect(style.color).toBe("#123456");
    expect(style.background).toBe("");
    expect(style.backgroundClip).toBeUndefined();
    expect(style.WebkitBackgroundClip).toBeUndefined();
  });

  it("resolves a token, and clips the text to its box as the gradient did", () => {
    const tokens: Token[] = [{ id: "ink", kind: "Color", name: "Ink", value: "#fafafa" }];
    expect(layerAppearance(text({ color: "@ink" }), tokens)).toMatchObject({ color: "#fafafa", overflow: "clip" });
    const hidden = text({ color: "#123456" });
    hidden.style.overflow = "hidden";
    expect(layerAppearance(hidden, []).overflow).toBe("hidden");
  });

  it("clips a see-through fill, whose overlapping glyphs the mask merges and a colour would darken", () => {
    expect(layerAppearance(text({ color: "#123456", opacity: "40%" }), [])).toMatchObject(clipped);
    const unsure = ["inherit", "initial", "unset", "revert", "currentColor", "rgb(from #0008 r g b)", "hsl(from red h s l)"];
    for (const color of ["#12345680", "#1238", "rgb(0 0 0 / 50%)", "rgba(0, 0, 0, 0.5)", "transparent", "color-mix(in srgb, red 50%, blue)", ...unsure])
      expect(layerAppearance(text({ color }), [])).toMatchObject(clipped);
    for (const color of ["#123", "#123f", "#123456ff", "rgb(1 2 3)", "rgba(1, 2, 3, 1)", "hsl(10 50% 50% / 100%)", "rebeccapurple"])
      expect(layerAppearance(text({ color }), []).color).toBe(color);
  });

  it("clips under a stroke, an inner shadow or a border, which painted over the old fill", () => {
    for (const kind of ["Text stroke", "Inner shadow", "Border"] as const) {
      const layer = text({ color: "#123456" });
      layer.effects.push(newEffect(kind));
      expect(layerAppearance(layer, [])).toMatchObject(clipped);
      layer.effects[1].enabled = false;
      expect(layerAppearance(layer, []).color).toBe("#123456");
    }
    const shadowed = text({ color: "#123456" });
    shadowed.effects.push(newEffect("Shadow"), newEffect("Outline"));
    expect(layerAppearance(shadowed, []).color).toBe("#123456");
  });

  it("clips gradients and images to the text", () => {
    for (const type of ["Linear", "Radial", "Conic"]) {
      const style = layerAppearance(text({ type }), []);
      expect(style).toMatchObject(clipped);
      expect(style.background).toMatch(/gradient\(/);
    }
    const image = text({ type: "Image", image: "data:image/png;base64,AAAA" });
    expect(layerAppearance(image, [])).toMatchObject(clipped);
  });

  it("clips two stacked fills, and text with no fill paints nothing", () => {
    const layer = text({});
    layer.effects.push(newEffect("Fill"));
    expect(layerAppearance(layer, [])).toMatchObject(clipped);
    layer.effects = [];
    expect(layerAppearance(layer, [])).toMatchObject({ ...clipped, background: "" });
  });

  it("clips when a run paints its own colour, since the fill also paints beneath it", () => {
    const layer = text({ color: "#123456" });
    layer.text = "Hello world";
    layer.runs = [{ start: 0, end: 5, style: { fontWeight: "700" } }];
    expect(layerAppearance(layer, []).color).toBe("#123456");
    layer.runs = [{ start: 0, end: 5, style: { color: "#ff0000" } }];
    expect(layerAppearance(layer, [])).toMatchObject(clipped);
    layer.runs = [{ start: 0, end: 5, style: { backgroundImage: "linear-gradient(90deg, #f00, #00f)" } }];
    expect(layerAppearance(layer, [])).toMatchObject(clipped);
    layer.runs = [{ start: 0, end: 5, style: { WebkitTextStroke: "1px #000000" } }];
    expect(layerAppearance(layer, [])).toMatchObject(clipped);
  });

  it("clips text with colour glyphs, which the clip drew as silhouettes in the fill colour", () => {
    const layer = text({ color: "#123456" });
    for (const words of ["Hi 😀🎉", "Love ❤️", "©️ emoji", "Flag 🇫🇷", "Key 1️⃣", "⚠️ careful"]) {
      layer.text = words;
      expect(layerAppearance(layer, [])).toMatchObject(clipped);
    }
    layer.text = "Plain words — 12 → 13 · café";
    expect(layerAppearance(layer, []).color).toBe("#123456");
  });

  it("keeps the old paint on request, for a text being edited or measured", () => {
    const layer = text({ color: "#123456" });
    expect(layerAppearance(layer, [], true)).toMatchObject({ ...clipped, background: "linear-gradient(#123456, #123456)", overflow: "visible" });
  });

  it("leaves other layer kinds' fills alone", () => {
    const frame = newLayer("Frame", "page-1", null, 0, 0);
    expect(layerAppearance(frame, [])).toMatchObject({ background: "linear-gradient(#ffffff, #ffffff)" });
    expect(layerAppearance(frame, []).color).toBeUndefined();
  });
});
