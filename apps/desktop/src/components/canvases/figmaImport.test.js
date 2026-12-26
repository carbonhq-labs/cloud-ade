import { expect, it } from "vitest";
import { importFigma } from "./figmaImport.js";

it("keeps editable text inside its imported auto-layout frame", () => {
  const box = { x: 100, y: 200, width: 90, height: 32 };
  const node = {
    type: "FRAME",
    name: "Button",
    layoutMode: "HORIZONTAL",
    absoluteBoundingBox: box,
    children: [
      {
        type: "TEXT",
        name: "Label",
        characters: "Continue",
        absoluteBoundingBox: { ...box, x: 108, y: 204 },
        fills: [
          {
            type: "SOLID",
            color: { r: 1, g: 0, b: 0 },
            boundVariables: { color: { id: "accent" } },
          },
        ],
      },
    ],
  };
  const { layers, tokens } = importFigma(
    { node, variables: { accent: { name: "Accent" } } },
    { page: "p" },
  );
  expect(layers[0]).toMatchObject({
    kind: "Frame",
    x: 0,
    y: 0,
    style: { display: "flex", flexDirection: "row" },
  });
  expect(layers[1]).toMatchObject({
    kind: "Text",
    parent: layers[0].id,
    text: "Continue",
    x: 8,
    y: 4,
  });
  expect(layers[1].effects[0].fields.color).toBe("@" + tokens[0].id);
  expect(tokens[0]).toMatchObject({ kind: "Color", name: "Accent", value: "#ff0000ff" });
});

it("writes vector geometry that the saved canvas can reopen", async () => {
  const { execute } = await import("./documentCommands.js");
  const { readDocument } = await import("./model.js");
  const node = {
    type: "VECTOR",
    name: "Triangle",
    absoluteBoundingBox: { x: 20, y: 30, width: 8, height: 8 },
    fillGeometry: [{ path: "M0 0h8v8z", windingRule: "EVENODD" }],
  };
  const command = JSON.stringify({ group: "import-figma", args: { page: "page-1" } });
  const result = JSON.parse(
    execute('{"version":1,"elements":[]}', command, JSON.stringify({ node })),
  );
  const [layer] = readDocument(result.content).elements;
  expect(layer).toMatchObject({
    id: result.data.root,
    kind: "Vector",
    path: { width: 8, height: 8, fillRule: "evenodd" },
  });
});

it("keeps embedded image fills, blur and shadows when a variable cannot be read", () => {
  const image = "data:image/png;base64,aGVsbG8=";
  const node = {
    type: "RECTANGLE",
    name: "Cover",
    absoluteBoundingBox: { x: 0, y: 0, width: 40, height: 60 },
    fills: [{ type: "IMAGE", imageRef: "cover", scaleMode: "FIT" }],
    cornerRadius: 8,
    boundVariables: { topLeftRadius: { id: "unavailable" } },
    effects: [
      { type: "LAYER_BLUR", radius: 2 },
      {
        type: "DROP_SHADOW",
        offset: { x: 1, y: 2 },
        color: { r: 0, g: 0, b: 0, a: 0.5 },
        radius: 4,
      },
    ],
  };
  const result = importFigma({ node, images: { cover: image } }, { page: "page-1" });
  expect(result.layers[0].effects).toMatchObject([
    { kind: "Fill", fields: { type: "Image", image, fit: "contain" } },
    { kind: "Filter", fields: { type: "blur", amount: "2px" } },
    { kind: "Shadow", fields: { color: "#00000080", blur: "4px" } },
  ]);
  expect(result.layers[0].style.borderRadius).toBe("8px");
  expect(result.warnings).toContain("Unavailable variables use their resolved values");
});

it("keeps a stroke-only icon as one painted vector outline", () => {
  const node = {
    name: "Slash",
    type: "VECTOR",
    absoluteBoundingBox: { x: 0, y: 0, width: 12, height: 12 },
    fillGeometry: [],
    strokeGeometry: [{ path: "M0 0L12 10L10 12Z", windingRule: "NONZERO" }],
    strokes: [{ type: "SOLID", color: { r: 1, g: 0, b: 0 } }],
    strokeWeight: 2,
  };
  const [layer] = importFigma({ node }, { page: "p" }).layers;
  expect(layer.kind).toBe("Vector");
  expect(layer.path.d).toContain("12");
  expect(layer.effects.map((e) => e.kind)).toEqual(["Fill"]);
  expect(layer.effects[0].fields.color).toBe("#ff0000ff");
});

it("keeps hug sizing and resolves typography alias arrays", () => {
  const box = { x: 0, y: 0, width: 40, height: 20 };
  const label = {
    type: "TEXT",
    name: "Label",
    characters: "Hi",
    absoluteBoundingBox: box,
    layoutSizingHorizontal: "HUG",
    style: { fontSize: 14, letterSpacing: 1 },
    boundVariables: { fontSize: [{ id: "size" }], letterSpacing: [{ id: "space" }] },
  };
  const node = {
    name: "Button",
    type: "FRAME",
    layoutMode: "HORIZONTAL",
    primaryAxisSizingMode: "AUTO",
    absoluteBoundingBox: box,
    children: [label],
  };
  const { layers, tokens } = importFigma(
    { node, variables: { size: { name: "Size" }, space: { name: "Tracking" } } },
    { page: "p" },
  );
  expect(layers.map((l) => l.style.width)).toEqual(["fit-content", "max-content"]);
  expect(layers[1].style.fontSize).toBe("@" + tokens[0].id);
  expect(layers[1].style.letterSpacing).toBe("@" + tokens[1].id);
  node.children.push({
    ...label,
    name: "Badge",
    absoluteBoundingBox: { ...box, x: 29, y: 3 },
    layoutPositioning: "ABSOLUTE",
  });
  const mixed = importFigma({ node }, { page: "p" });
  expect(mixed.layers[0].style).toMatchObject({ display: "block", width: "40px" });
  expect(mixed.layers[2]).toMatchObject({ x: 29, y: 3 });
  expect(mixed.warnings).toContain(
    "Frames with absolutely positioned children use fixed positions",
  );
});

const red = [{ type: "SOLID", color: { r: 1, g: 0, b: 0 } }];
const at = (x, y, width, height, more) => ({
  type: "RECTANGLE",
  name: "Child",
  absoluteBoundingBox: { x, y, width, height },
  ...more,
});
const stroked = (strokeAlign, strokeWeight, more) => ({
  type: "FRAME",
  name: "Card",
  absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 },
  strokes: red,
  strokeAlign,
  strokeWeight,
  children: [at(10, 10, 20, 20)],
  ...more,
});
const sides = (top, right, bottom, left) => ({ individualStrokeWeights: { top, right, bottom, left } });
/** What an import draws of the frame: its strokes, its auto layout's padding and its children's places. */
function drawn(node) {
  const { layers, warnings } = importFigma({ node }, { page: "p" });
  const [frame, ...children] = layers;
  return {
    strokes: frame.effects.map(({ kind, fields: f }) =>
      [kind, f.sides, f.width, kind === "Outline" && f.offset].filter(Boolean).join(" ")),
    size: [frame.style.width, frame.style.height],
    padding: frame.style.display === "flex" ? frame.style.padding : null,
    children: children.map((l) => [l.x, l.y]),
    warnings,
  };
}
const exportCut = "PNG and PDF exports of the imported frame cut off the part of its stroke outside it";

it("keeps a child where Figma has it, whichever side of the edge the stroke is on", () => {
  expect(drawn(stroked("INSIDE", 6))).toMatchObject({ strokes: ["Border 6px"], children: [[4, 4]], warnings: [] });
  expect(drawn(stroked("CENTER", 6))).toMatchObject({ strokes: ["Outline 6px -3px"], children: [[10, 10]], warnings: [exportCut] });
  expect(drawn(stroked("OUTSIDE", 6))).toMatchObject({ strokes: ["Outline 6px 0px"], children: [[10, 10]], warnings: [exportCut] });
  // A border is rounded to whole device pixels, which would move the child.
  expect(drawn(stroked("INSIDE", 1.5))).toMatchObject({ strokes: ["Outline 1.5px -1.5px"], children: [[10, 10]] });
  // A border would make this frame 2px high.
  const line = { absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 1 }, children: [] };
  expect(drawn(stroked("INSIDE", 1, line)).strokes).toEqual(["Outline 1px -1px"]);
});

it("draws only the sides a frame strokes", () => {
  expect(drawn(stroked("INSIDE", 6, sides(0, 0, 6, 0)))).toMatchObject({ strokes: ["Border Bottom 6px"], children: [[10, 10]] });
  expect(drawn(stroked("INSIDE", 6, sides(1, 2, 3, 4)))).toMatchObject({
    strokes: ["Border Top 1px", "Border Right 2px", "Border Bottom 3px", "Border Left 4px"],
    children: [[6, 9]],
  });
  expect(drawn(stroked("OUTSIDE", 6, sides(0, 0, 0, 6)))).toMatchObject({
    strokes: ["Border Left 6px"],
    children: [[4, 10]],
    warnings: ["Center and outside strokes that differ by side are drawn inside the layer"],
  });
});

it("takes off the border of every stroked frame around a layer", () => {
  const inner = { ...stroked("INSIDE", 3), absoluteBoundingBox: { x: 20, y: 20, width: 60, height: 60 }, children: [
    { type: "GROUP", name: "Group", absoluteBoundingBox: { x: 30, y: 32, width: 20, height: 20 }, children: [at(30, 32, 20, 20)] },
  ] };
  expect(drawn(stroked("INSIDE", 6, { children: [inner] })).children).toEqual([[14, 14], [7, 9], [0, 0]]);
});

it("warns where a stroke can't look as it does in Figma", () => {
  const covering = [at(0, 0, 100, 40)];
  const under = "Center strokes on clipped frames are drawn under the layers that reach them";
  expect(drawn(stroked("CENTER", 6, { clipsContent: true, children: covering })).warnings).toContain(under);
  expect(drawn(stroked("CENTER", 6, { children: covering })).warnings).not.toContain(under);
  expect(drawn(stroked("INSIDE", 6, { strokeDashes: [4, 4] })).warnings).toEqual(["Dashed strokes are drawn solid"]);
  const vector = at(10, 10, 8, 8, { type: "ELLIPSE", fillGeometry: [{ path: "M0 0h8v8z" }], strokes: red, strokeAlign: "OUTSIDE" });
  expect(drawn(stroked("INSIDE", 6, { children: [vector] })).warnings).toEqual([
    "Inside and outside strokes on vectors and text are drawn centered",
  ]);
});

/** A row hugging two 20px squares 10px apart, laid out by Figma with `room` around its padding. */
function row(strokeAlign, strokeWeight, { pad = 12, room = 0, ...more } = {}) {
  const [t, r, b, l] = [0, 1, 2, 3].map((i) => pad + (Array.isArray(room) ? room[i] : room));
  return stroked(strokeAlign, strokeWeight, {
    layoutMode: "HORIZONTAL",
    layoutSizingHorizontal: "HUG",
    layoutSizingVertical: "HUG",
    itemSpacing: 10,
    ...Object.fromEntries(["Top", "Right", "Bottom", "Left"].map((side) => ["padding" + side, pad])),
    absoluteBoundingBox: { x: 0, y: 0, width: l + 50 + r, height: t + 20 + b },
    children: [at(l, t, 20, 20), at(l + 30, t, 20, 20)],
    ...more,
  });
}
const hug = ["fit-content", "fit-content"];

it("keeps an auto layout's spacing whether or not its stroke takes room", () => {
  const included = { strokesIncludedInLayout: true };
  expect(drawn(row("INSIDE", 5))).toMatchObject({ strokes: ["Border 5px"], size: hug, padding: "7px 7px 7px 7px" });
  expect(drawn(row("INSIDE", 5, { ...included, room: 5 }))).toMatchObject({ strokes: ["Border 5px"], size: hug, padding: "12px 12px 12px 12px" });
  for (const align of ["CENTER", "OUTSIDE"])
    expect(drawn(row(align, 5, included))).toMatchObject({ size: hug, padding: "12px 12px 12px 12px" });
  // A stroke Carbon can't draw still takes its room.
  const gradient = { strokes: [{ type: "GRADIENT_LINEAR", gradientStops: [] }] };
  expect(drawn(row("INSIDE", 5, { ...included, ...gradient, room: 5 }))).toMatchObject({ strokes: [], padding: "17px 17px 17px 17px" });
});

it("keeps an auto layout whose padding is smaller than its stroke", () => {
  expect(drawn(row("INSIDE", 5, { pad: 0 }))).toMatchObject({ strokes: ["Outline 5px -5px"], size: hug, padding: "0px 0px 0px 0px", warnings: [] });
  const divider = drawn(row("INSIDE", 5, { pad: 0, ...sides(0, 0, 5, 0) }));
  expect(divider).toMatchObject({ strokes: ["Border Bottom 5px"], size: ["fit-content", "20px"], padding: "0px 0px 0px 0px" });
  expect(divider.warnings).toEqual(["Hugging frames that cannot hold their strokes use measured dimensions"]);
  // A centred child moves by the difference between the two sides.
  const centred = row("INSIDE", 5, {
    pad: 0,
    ...sides(0, 0, 5, 0),
    layoutSizingVertical: "FIXED",
    counterAxisAlignItems: "CENTER",
    absoluteBoundingBox: { x: 0, y: 0, width: 50, height: 60 },
    children: [at(0, 20, 20, 20), at(30, 20, 20, 20)],
  });
  expect(drawn(centred)).toMatchObject({ size: ["fit-content", "60px"], padding: "5px 0px 0px 0px", warnings: [] });
});

it("falls back to fixed positions where no border or outline can keep the auto layout", () => {
  const fixed = { size: ["50px", "20px"], padding: null, warnings: ["Auto layout frames that cannot hold their strokes use fixed positions"] };
  expect(drawn(row("INSIDE", 5, { pad: 0, ...sides(5, 0, 0, 0) }))).toMatchObject({ ...fixed, children: [[0, -5], [30, -5]] });
  // Clipping puts the stroke over the children, which only a border does.
  expect(drawn(row("INSIDE", 5, { pad: 0, clipsContent: true }))).toMatchObject({ ...fixed, strokes: ["Border 5px"], children: [[-5, -5], [25, -5]] });
});

it("reads off the children how an older file counted its strokes", () => {
  const included = { strokesIncludedInLayout: true };
  expect(drawn(row("CENTER", 6, { ...included, room: 3 })).padding).toBe("15px 15px 15px 15px");
  expect(drawn(row("OUTSIDE", 6, { ...included, room: 6 })).padding).toBe("18px 18px 18px 18px");
  // Centred children sit in the same place either way, so the hugging size tells.
  const centred = { primaryAxisAlignItems: "CENTER", counterAxisAlignItems: "CENTER" };
  expect(drawn(row("CENTER", 6, { ...included, ...centred, room: 3 })).padding).toBe("15px 15px 15px 15px");
  // Room made for a child's own outside stroke is spacing no padding or gap can say.
  const child = { strokes: red, strokeWeight: 4, strokeAlign: "OUTSIDE" };
  const spread = row("INSIDE", 1, { ...included, strokes: [], children: [at(16, 16, 20, 20, child), at(50, 12, 20, 20)] });
  expect(drawn(spread)).toMatchObject({ padding: null, children: [[16, 16], [50, 12]] });
});

it("takes the frame's word on whether its inside stroke counts", () => {
  // 32px and 12px texts on one baseline: neither starts at the padding, and together they are taller than either.
  const baseline = row("INSIDE", 4, {
    counterAxisAlignItems: "BASELINE",
    absoluteBoundingBox: { x: 0, y: 0, width: 134, height: 69 },
    children: [at(12, 12, 60, 38), at(82, 17, 40, 40)],
  });
  expect(drawn(baseline)).toMatchObject({ strokes: ["Border 4px"], size: hug, padding: "8px 8px 8px 8px", warnings: [] });
  // Older auto layout centers the only child of a "space between" frame.
  const single = row("INSIDE", 6, {
    layoutMode: "VERTICAL",
    primaryAxisAlignItems: "SPACE_BETWEEN",
    layoutSizingVertical: "FIXED",
    absoluteBoundingBox: { x: 0, y: 0, width: 44, height: 56 },
    children: [at(12, 18, 20, 20)],
  });
  expect(drawn(single)).toMatchObject({ strokes: ["Border 6px"], padding: "6px 6px 6px 6px", warnings: [] });
  // Counted, and children that would fit the other reading change nothing.
  expect(drawn(row("INSIDE", 5, { strokesIncludedInLayout: true })).padding).toBe("12px 12px 12px 12px");
});

it("keeps a baseline row's auto layout when its center or outside stroke counts", () => {
  const texts = (room) => ({
    strokesIncludedInLayout: true,
    counterAxisAlignItems: "BASELINE",
    absoluteBoundingBox: { x: 0, y: 0, width: 134 + 2 * room, height: 69 + 2 * room },
    children: [at(12 + room, 12 + room, 60, 38), at(82 + room, 17 + room, 40, 40)],
  });
  for (const align of ["CENTER", "OUTSIDE"])
    expect(drawn(row(align, 6, texts(0)))).toMatchObject({ size: hug, padding: "12px 12px 12px 12px", warnings: [exportCut] });
  // An older file's row still tells along its main axis.
  expect(drawn(row("CENTER", 6, texts(3))).padding).toBe("15px 15px 15px 15px");
});

it("allows texts a fraction wider than their slots, however many there are", () => {
  const texts = (count, more) => row("CENTER", 4, {
    strokesIncludedInLayout: true,
    absoluteBoundingBox: { x: 0, y: 0, width: 24 + count * 30 - 10, height: 44 },
    children: Array.from({ length: count }, (_, i) => at(12 + i * 30, 12, 20.3, 20, { type: "TEXT", ...more?.(i) })),
  });
  for (const count of [2, 3, 12])
    for (const primaryAxisAlignItems of ["MIN", "CENTER", "MAX", "SPACE_BETWEEN"])
      expect(drawn({ ...texts(count), primaryAxisAlignItems })).toMatchObject({ size: hug, padding: "12px 12px 12px 12px" });
  // Room for one child's 1px stroke still shows in a long row.
  const spaced = texts(12, (i) => i === 6 && { strokes: red, strokeWeight: 1, strokeAlign: "OUTSIDE" });
  spaced.absoluteBoundingBox.width += 2;
  spaced.children.forEach(({ absoluteBoundingBox: box }, i) => (box.x += i < 6 ? 0 : i === 6 ? 1 : 2));
  expect(drawn(spaced).padding).toBeNull();
});

/** A "space between" row of 40px squares, `size` wide, placed at these lefts. */
function spreadRow(size, lefts, more) {
  const { style } = importFigma({ node: {
    type: "FRAME", name: "Row", layoutMode: "HORIZONTAL", primaryAxisAlignItems: "SPACE_BETWEEN", itemSpacing: 10,
    layoutSizingHorizontal: "FIXED", layoutSizingVertical: "HUG",
    absoluteBoundingBox: { x: 0, y: 0, width: size, height: 40 },
    children: lefts.map((x) => at(x, 0, 40, 40)),
    ...more,
  } }, { page: "p" }).layers[0];
  return [style.gap, style.justifyContent, style.width];
}

it("gives a \"space between\" frame no minimum from the gap set before Auto", () => {
  const variable = { boundVariables: { itemSpacing: { id: "gap" } } };
  for (const [size, lefts] of [[180, [0, 140]], [85, [0, 45]], [80, [0, 40]], [65, [0, 40]]])
    for (const more of [{}, variable]) expect(spreadRow(size, lefts, more)).toEqual(["0px", "space-between", size + "px"]);
  expect(spreadRow(180, [0, 50], { primaryAxisAlignItems: "MIN" })).toEqual(["10px", "flex-start", "180px"]);
});

it("keeps the gap between the wrapped rows of a \"space between\" frame", () => {
  const wrapped = { layoutWrap: "WRAP", counterAxisSpacing: 6 };
  expect(spreadRow(85, [0, 45], wrapped)[0]).toBe("6px 0px");
  expect(spreadRow(85, [0, 45], { ...wrapped, layoutMode: "VERTICAL" })[0]).toBe("0px 6px");
  expect(spreadRow(85, [0, 45], { ...wrapped, counterAxisSpacing: 0 })[0]).toBe("0px");
});

it("puts the only child of a \"space between\" frame where the file has it", () => {
  expect(spreadRow(180, [0])).toEqual(["0px", "space-between", "180px"]);
  expect(spreadRow(180, [70])).toEqual(["10px", "center", "180px"]);
  expect(spreadRow(20, [0])).toEqual(["0px", "space-between", "20px"]);
});

it("reads the gap of a hugging \"space between\" frame off its children", () => {
  const hugging = { layoutSizingHorizontal: "HUG" };
  expect(spreadRow(80, [0, 40], hugging)).toEqual(["0px", "space-between", "fit-content"]);
  expect(spreadRow(90, [0, 50], hugging)).toEqual(["10px", "space-between", "fit-content"]);
  // Under 1px, the gap still adds up over the row.
  expect(spreadRow(203, [0, 40.75, 81.5, 122.25, 163], { ...hugging, itemSpacing: 0.75 })).toEqual(["0.75px", "space-between", "fit-content"]);
  // Close to the plain gap at each child, and 4px off at the end.
  expect(spreadRow(286, [0, 49.2, 98.4, 147.6, 196.8, 246], { ...hugging, minWidth: 286 })).toEqual(["0px", "space-between", "286px"]);
  // A minimum width, which Carbon doesn't read, leaves room to share.
  expect(spreadRow(200, [0, 160], { ...hugging, minWidth: 200 })).toEqual(["0px", "space-between", "200px"]);
});
