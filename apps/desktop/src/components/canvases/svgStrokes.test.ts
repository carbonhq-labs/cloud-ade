import { describe, expect, it } from "vitest";
import type { Document, Layer } from "./document";
import { strokeStyles } from "./effectOrder";
import { newEffect, newLayer, readDocument } from "./model.js";
import { exportSvg } from "./svgExport.js";
import { importSvg } from "./svgImport.js";

const effect = (kind: "Fill" | "Border" | "Outline" | "Shadow", fields: Record<string, string>, enabled = true) => {
  const made = newEffect(kind);
  return { ...made, enabled, fields: { ...made.fields, ...fields } };
};
const border = (fields: Record<string, string> = {}, enabled = true) => effect("Border", { width: "6px", color: "#d04020", ...fields }, enabled);
const outline = (fields: Record<string, string> = {}, enabled = true) => effect("Outline", { width: "6px", color: "#2040d0", ...fields }, enabled);
const fill = effect("Fill", { color: "#ffe9a8" });
function frame(effects: Layer["effects"], style: Record<string, string> = {}, kind: Layer["kind"] = "Frame", parent: Layer | null = null, x = 0, y = 0) {
  const layer = newLayer(kind, "page-1", parent?.id ?? null, x, y);
  Object.assign(layer.style, { width: "90px", height: "60px" }, style);
  layer.effects = effects;
  return layer;
}
const saved = (...elements: Layer[]): Document => readDocument(JSON.stringify({ version: 1, elements, tokens: [{ id: "ink", name: "Ink", kind: "Color", value: "#7a1fd0" }] }));
const svg = (...elements: Layer[]) => exportSvg(saved(...elements), elements[0].id);
const viewBox = (markup: string) => /viewBox="([^"]+)"/.exec(markup)![1];

describe("borders and outlines in an SVG export", () => {
  it("draws an even border as one stroked shape, inside the layer", () => {
    const markup = svg(frame([fill, border()], { borderRadius: "16px" }));
    expect(markup).toContain('x="3" y="3" width="84" height="54" rx="13" fill="#ffe9a8" fill-opacity="100%" stroke="#d04020" stroke-width="6"');
    expect(viewBox(markup)).toBe("0 0 90 60");
  });
  it("keeps a 1px border off half pixels, which an import would blur", () => {
    const { layers } = importSvg(svg(frame([border({ width: "1px" })])), { page: "page-1" });
    expect(layers.slice(1).map((l) => [l.x, l.y, l.style.width, l.style.height])).toEqual([[0, 0, "90px", "60px"]]);
  });
  it("grows to hold an outline by its offset and width, and not for one inside", () => {
    expect(viewBox(svg(frame([outline()])))).toBe("-6 -6 102 72");
    expect(viewBox(svg(frame([outline({ offset: "4px" })])))).toBe("-10 -10 110 80");
    expect(viewBox(svg(frame([outline({ offset: "-6px" })])))).toBe("0 0 90 60");
    expect(viewBox(svg(frame([outline()], { visibility: "hidden" })))).toBe("0 0 90 60");
  });
  it("grows for a child's stroke unless a frame clips it", () => {
    const group = frame([], { overflow: "visible" }), child = frame([outline()], { width: "40px", height: "40px" }, "Rectangle", group);
    expect(viewBox(svg(group, child))).toBe("-6 -6 96 66");
    group.style.overflow = "hidden";
    expect(viewBox(svg(group, child))).toBe("0 0 90 60");
  });
  it("grows for an outline that closes on itself past a small layer's edge", () => {
    expect(viewBox(svg(frame([outline({ width: "20px", offset: "-30px" })], { width: "10px", height: "60px" })))).toBe("-15 0 40 60");
  });
  it("turns an outline's room with the layer", () => {
    const [x, y, width, height] = viewBox(svg(frame([outline()], { rotate: "90deg" }))).split(" ").map(Number);
    expect([x, y, width, height]).toEqual([9, -21, 72, 102]);
  });
  it("rounds an outline by its distance and leaves a square corner square", () => {
    expect(svg(frame([outline({ offset: "4px" })], { borderRadius: "12px" }))).toContain('rx="19"');
    expect(svg(frame([outline({ offset: "4px" })]))).not.toContain("rx=");
  });
  it("draws one side, with the crescent its rounded corners leave", () => {
    expect(svg(frame([border({ sides: "Top" })]))).toContain('d="M0 0L90 0L90 6L0 6Z" fill="#d04020"');
    expect(svg(frame([border({ sides: "Top" })], { borderRadius: "10px" }))).toContain('d="M0 10A10 10 0 0 1 10 0L80 0A10 10 0 0 1 90 10L90 10A10 4 0 0 0 80 6L10 6A10 4 0 0 0 0 10Z"');
  });
  it("moves children and text in by the border, as on the board", () => {
    const parent = frame([border({ sides: "Left", width: "10px" }), border()]), child = frame([fill], { width: "50%", height: "100%" }, "Rectangle", parent, 2, 3);
    const markup = svg(parent, child);
    expect(markup).toContain('transform="translate(12 9)"');
    // Of the room inside the border: 90 less 10 and 6, 60 less 6 and 6.
    expect(markup).toContain('width="37" height="48"');
    expect(svg(frame([fill, border()], {}, "Text"))).toContain('<text transform="translate(6 6)"');
  });
  it("clips children to the inner corners", () => {
    const parent = frame([border()], { borderRadius: "16px" });
    expect(svg(parent, frame([fill], {}, "Rectangle", parent))).toMatch(/<clipPath id="clip\d+"><rect x="6" y="6" width="78" height="48" rx="10"\/>/);
  });
  it("puts an outline over the layer and under its children", () => {
    const parent = frame([fill, border(), outline()]), child = frame([effect("Fill", { color: "#118855" })], {}, "Rectangle", parent);
    const order = ["#ffe9a8", "#2040d0", "#118855"].map((color) => svg(parent, child).indexOf(color));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });
  it("takes the first border of a side and the last outline, and skips hidden ones", () => {
    const markup = svg(frame([border({ color: "#111111" }, false), border({ color: "#00aa00" }), border(), outline({ color: "#222222" }), outline(), outline({ color: "#333333" }, false)]));
    for (const color of ["#00aa00", "#2040d0"]) expect(markup).toContain(color);
    for (const color of ["#111111", "#d04020", "#222222", "#333333"]) expect(markup).not.toContain(color);
  });
  it("reads tokens, em and thick", () => {
    expect(svg(frame([border({ color: "@ink", width: "0.5em" })]))).toContain('stroke="#7a1fd0" stroke-width="8"');
    expect(viewBox(svg(frame([outline({ width: "thick" })])))).toBe("-5 -5 100 70");
  });
  it("shades a bevel's sides apart, near black too", () => {
    expect(svg(frame([border({ style: "inset" })]))).toMatch(/fill="#ff4e27".*fill="#7c2613"/);
    expect(svg(frame([border({ style: "inset", color: "#000000" })]))).toMatch(/fill="#a8a8a8".*fill="#545454"/);
  });
  it("starts and ends a dashed side with a dash", () => {
    const [, top] = /d="(M0 0[^"]+)" fill="#d04020"/.exec(svg(frame([border({ style: "dashed", sides: "Top" })])))!;
    expect(top.split("Z").slice(0, -1).map((dash) => /M([\d.]+) 0L([\d.]+)/.exec(dash)!.slice(1).map(Number))).toEqual([[0, 12], [19.5, 31.5], [39, 51], [58.5, 70.5], [78, 90]]);
  });
  it("fits a gradient to the box inside the border, on import too", () => {
    const gradient = effect("Fill", { type: "Linear", color: "#ff0000", end: "#0000ff", angle: "90deg" });
    const markup = svg(frame([gradient, border({ width: "10px" })]));
    // The stroked shape spans 5 to 85, and the gradient 10 to 80.
    expect(markup).toMatch(/x1="5" .*x2="85"/);
    expect(markup).toContain('offset="6.25%"');
    expect(importSvg(markup, { page: "page-1" }).layers[1].effects[0].fields).toMatchObject({ startAt: "6.25%", endAt: "93.75%" });
    // Under a see-through border the gradient starts over, which needs a pattern.
    expect(svg(frame([gradient, border({ color: "#d0402080" })]))).toContain("<pattern");
  });
  it("keeps a shadow to the box, with room for its border", () => {
    const markup = svg(frame([fill, border({ width: "40px" }), outline(), effect("Shadow", { x: "0px", y: "4px", blur: "12px" })], { width: "100px", height: "100px" }));
    expect(markup).toContain('filterUnits="userSpaceOnUse" x="-18" y="-14" width="136" height="136"');
    expect(markup).toMatch(/<g filter="[^"]+"><rect[^>]+><\/g><rect[^>]+stroke="#2040d0"/);
    // With nothing but an outline to draw, the shadow has no box to follow.
    expect(svg(frame([outline({ width: "20px" }), effect("Shadow", {})])).split("</defs>")[1]).not.toContain("filter=");
  });
  it("names what it can't show", () => {
    const warnedOn = (style: Record<string, string>, ...effects: Layer["effects"]) => {
      const layer = frame(effects, style), warnings = new Set<string>();
      exportSvg(saved(layer), layer.id, undefined, warnings);
      return [...warnings];
    };
    const warned = (...effects: Layer["effects"]) => warnedOn({}, ...effects);
    expect(warned(border(), outline({ style: "dashed" }))).toEqual([]);
    const small = frame([outline({ offset: "-40px" })]), mac = new Set<string>(), read = { width: 6, style: "solid", color: "#2040d0", rgba: [32, 64, 208, 1] };
    const strokes = { sides: Array(4).fill({ ...read, width: 0 }), outline: { ...read, offset: -40 }, corners: Array(4).fill([0, 0]), webkit: true };
    exportSvg(saved(small), small.id, new Map([[small.id, { x: 0, y: 0, width: 90, height: 60, strokes }]]), mac);
    expect([...mac]).toEqual(["Outlines moved in past the middle are drawn as in a PNG export, which differs from this board"]);
    expect(warned(outline({ style: "auto" }))).toEqual(["Automatic outlines are drawn solid"]);
    const uneven = "Dashes around rounded corners can shift where the sides differ in width";
    expect(warned(border({ style: "dashed", sides: "Top" }), border({ width: "4px" }))).toEqual([]);
    expect(warnedOn({ borderRadius: "16px" }, border({ style: "dashed", sides: "Top" }), border({ width: "4px" }))).toEqual([uneven]);
    expect(warnedOn({ borderRadius: "16px" }, border({ style: "dashed" }))).toEqual([]);
    expect(warned(border(), effect("Shadow", {}))).toEqual(["The shadow of a layer with no fill is drawn from its border alone"]);
    expect(warned(fill, border(), effect("Shadow", {}))).toEqual([]);
    const image = effect("Fill", { type: "Image", image: "data:image/png;base64,AA==", fit: "cover" });
    expect(warned(image, border())).toEqual([]);
    expect(warned(image, border({ style: "double" }))).toEqual(["Image fills stop at the inner edge of a see-through border"]);
  });
  it("writes the same for a layer whose border and outline show nothing", () => {
    const plain = frame([fill], { borderRadius: "10%" }), bare = svg(plain);
    for (const none of [border({}, false), outline({}, false), border({ width: "0px" }), border({ style: "none" }), outline({ style: "hidden" })])
      expect(svg({ ...plain, effects: [fill, none] })).toBe(bare);
  });
  it("writes sound numbers for every style, side and corner, and an import reads them", () => {
    for (const style of strokeStyles) for (const sides of ["All", "Top", "Left"]) for (const width of ["1px", "2px", "5px", "40px"]) for (const borderRadius of ["0px", "3px", "50%", "300px", "4px 30px 0px 12px"]) for (const size of [["1px", "1px"], ["10px", "80px"], ["120px", "80px"]]) {
      const layer = frame([fill, border({ style, sides, width }), outline({ style, width, offset: "-7px" })], { borderRadius, width: size[0], height: size[1] });
      const markup = svg(layer);
      expect(markup, [style, sides, width, borderRadius, size].join()).not.toMatch(/NaN|Infinity|undefined|e-\d/);
      const { layers, dropped } = importSvg(markup, { page: "page-1" });
      expect(dropped).toEqual([]);
      expect(layers.length).toBeGreaterThan(1);
    }
  });
});
