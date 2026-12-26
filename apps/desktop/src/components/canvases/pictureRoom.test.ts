import { describe, expect, it } from "vitest";
import { boxShape, edgesOf, inverse, moved, multiply, transformed, type Matrix } from "./drawnShapes";
import { boxShapes, effortOf, filtered, lineBand, pictureFrame, through } from "./pictureRoom";

const plain = {
  boxShadow: "none", outlineStyle: "none", outlineColor: "rgb(0, 0, 255)", outlineWidth: "0px", outlineOffset: "0px",
  borderTopWidth: "0px", borderRightWidth: "0px", borderBottomWidth: "0px", borderLeftWidth: "0px",
  borderTopColor: "rgb(0, 0, 0)", borderRightColor: "rgb(0, 0, 0)", borderBottomColor: "rgb(0, 0, 0)", borderLeftColor: "rgb(0, 0, 0)",
  borderTopLeftRadius: "0px", borderTopRightRadius: "0px", borderBottomRightRadius: "0px", borderBottomLeftRadius: "0px",
};
const box = (width: number, height: number) => ({ left: 0, top: 0, right: width, bottom: height });
const outline = (width: number, offset: number) => ({ outlineStyle: "solid", outlineWidth: width + "px", outlineOffset: offset + "px" });
const reach = (width: number, height: number, css: Partial<typeof plain>) => Object.values(edgesOf(boxShapes({ ...plain, ...css }, box(width, height), true)));

describe("boxShapes", () => {
  it("keeps corners of different sizes inside their own box", () => {
    expect(reach(60, 60, { ...outline(2, -2), borderTopLeftRadius: "60px" })).toEqual([0, 0, 60, 60]);
    expect(reach(100, 40, { ...outline(2, 0), borderTopLeftRadius: "24px", borderTopRightRadius: "24px" })).toEqual([-2, -2, 102, 42]);
  });

  it("counts an inner shadow as paint, and one that shows nothing as none", () => {
    const shapes = (boxShadow: string) => boxShapes({ ...plain, boxShadow }, box(40, 40), false).length;
    expect(shapes("rgb(0, 0, 0) 4px 0px 0px 0px inset")).toBe(1);
    expect(shapes("rgb(0, 0, 0) 0px 0px 6px 0px inset")).toBe(1);
    expect(shapes("rgba(0, 0, 0, 0) 4px 0px 0px 0px inset")).toBe(0);
    expect(shapes("rgb(0, 0, 0) 0px 0px 0px 0px inset")).toBe(0);
  });

  it("moves an inside outline deeper than the middle outward, as Chromium does", () => {
    expect(reach(60, 4, outline(3, -3))).toEqual([0, -1, 60, 5]);
    expect(reach(60, 10, outline(3, -3))).toEqual([0, 0, 60, 10]);
  });
});

describe("filtered", () => {
  const edges = (filter: string) => Object.values(edgesOf(filtered([boxShape(box(80, 60))], filter)));
  it("gives a drop-shadow twice its blur, which is the deviation itself", () => {
    expect(edges("drop-shadow(rgb(0, 0, 0) 0px 0px 20px)")).toEqual([-40, -40, 120, 100]);
    expect(edges("drop-shadow(rgb(0, 0, 0) 10px -5px 0px)")).toEqual([0, -5, 90, 60]);
    expect(edges("drop-shadow(rgba(0, 0, 0, 0) 0px 0px 20px)")).toEqual([0, 0, 80, 60]);
    expect(edges("blur(4px) brightness(1.2)")).toEqual([-8, -8, 88, 68]);
  });

  it("keeps a shadow apart from its layer, since a frame may hide only one", () => {
    expect(filtered([boxShape(box(80, 60))], "drop-shadow(rgb(0, 0, 0) 0px 90px 0px)")).toHaveLength(2);
  });
});

describe("pictureFrame", () => {
  // Chromium draws a layer at 20.5 from 21.
  const layout = { x: 10, y: 20.5, width: 90, height: 1 }, own = { left: 10, top: 21, right: 100, bottom: 22 };
  const none = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }, flat = { left: 0, top: 0, right: 0, bottom: 0 };

  it("starts from the layout where nothing is outside, as it always has", () => {
    expect(pictureFrame(layout, own, none, none, false)).toEqual({ ...layout, room: flat, spare: 0 });
    // Text that lies between the two edges changes nothing.
    expect(pictureFrame(layout, own, none, { ...own, top: 20.5 }, false)).toEqual({ ...layout, room: flat, spare: 0 });
  });

  it("starts from the drawn pixels where a stroke lies on the edge, or half of it is lost", () => {
    expect(pictureFrame(layout, own, none, none, true)).toMatchObject({ x: 10, y: 21, width: 90, height: 1, room: flat });
  });

  it("adds room on the sides that need it, for text between the edges too", () => {
    const drawn = { left: 10, top: 21, right: 106, bottom: 22 };
    expect(pictureFrame(layout, own, drawn, none, false)).toMatchObject({ y: 21, room: { ...flat, right: 6 } });
    expect(pictureFrame(layout, own, drawn, { ...own, top: 20.5 }, false)).toMatchObject({ y: 21, room: { ...flat, right: 6, top: 0.5 } });
  });
});

it("places a text's lines where Chromium draws them", () => {
  expect(lineBand("underline", "solid", 1.6, 14)).toEqual({ top: 0, bottom: 2 });
  expect(lineBand("underline", "solid", 6, 54)).toEqual({ top: 0, bottom: 9 });
  expect(lineBand("overline", "solid", 2.8, 25)).toEqual({ top: -27, bottom: -25 });
  expect(lineBand("underline", "double", 6, 54).bottom).toBe(16);
  expect(lineBand("underline", "wavy", 6, 54).bottom).toBeGreaterThanOrEqual(20);
});

it("counts no more of what a turned round frame clips than its circle shows", () => {
  // A circle of 120 turned by 45°, whose square would reach 25px further than it does.
  const at = Math.SQRT1_2, back = multiply(multiply([1, 0, 0, 1, 60, 60], [at, at, -at, at, 0, 0] as Matrix), [1, 0, 0, 1, -60, -60]);
  const square = box(120, 120), rounded = boxShape(square, [[60, 60], [60, 60], [60, 60], [60, 60]]);
  const hole = { back, into: inverse(back), box: square, most: edgesOf([transformed(rounded, back)]) };
  const landed = (shape: typeof rounded) => Object.values(edgesOf([transformed(through(shape, hole)!, back)])).map((n) => Math.round(n) + 0);
  expect(landed(boxShape(square))).toEqual([0, 0, 120, 120]);
  // One that sticks out on one side is cut on that side alone.
  expect(landed(boxShape({ left: 60, top: 60, right: 120, bottom: 120 }))).toEqual([18, 60, 102, 120]);
  // A small shape in the middle stays as it is, and one outside is gone.
  const small = moved(boxShape(box(20, 20)), 50, 50);
  expect(through(small, hole)).toBe(small);
  expect(through(moved(small, 200, 0), hole)).toBeNull();
});

it("gives equal pages an equal share of the effort, and a page alone the most", () => {
  expect(effortOf(1)).toEqual({ lines: 500, pixels: 60e6 });
  expect(effortOf(5)).toEqual(effortOf(1));
  for (const pages of [40, 256]) {
    expect(effortOf(pages).lines).toBeGreaterThan(0);
    expect(effortOf(pages).lines * pages).toBeLessThanOrEqual(4000);
    expect(effortOf(pages).pixels * pages).toBeLessThanOrEqual(300e6);
  }
});
