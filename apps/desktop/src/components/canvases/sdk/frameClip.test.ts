import { describe, expect, it } from "vitest";
import { newEffect, newLayer, type Layer } from "../document";
import { clipIsIdle } from "./frameClip";

function tree(frame: Layer, ...layers: Layer[]) {
  const map = new Map<string | null, Layer[]>();
  for (const l of [frame, ...layers]) map.set(l.parent, [...(map.get(l.parent) ?? []), l]);
  return map;
}
function frame(radius = "16px") {
  const f = newLayer("Frame", "page-1", null, 0, 0);
  Object.assign(f.style, { width: "200px", height: "100px", borderRadius: radius });
  return f;
}
function box(parent: Layer, x: number, y: number, w: number, h: number, kind: "Frame" | "Rectangle" = "Rectangle") {
  const b = newLayer(kind, "page-1", parent.id, x, y);
  Object.assign(b.style, { width: w + "px", height: h + "px" });
  return b;
}
const idle = (f: Layer, ...layers: Layer[]) => clipIsIdle(f, tree(f, ...layers), [], false);

describe("clipIsIdle", () => {
  it("drops the clip of an empty frame and of one whose boxes sit clear of every edge and corner", () => {
    const f = frame();
    expect(idle(f)).toBe(true);
    expect(idle(f, box(f, 20, 20, 160, 60))).toBe(true);
  });

  it("keeps it for a box touching an edge, past it, or inside a rounded corner", () => {
    const f = frame();
    expect(idle(f, box(f, 0, 20, 50, 50))).toBe(false);
    expect(idle(f, box(f, 150, 20, 60, 50))).toBe(false);
    // Clear of the straight edges, but its corner pokes past the 16px arc.
    expect(idle(f, box(f, 2, 2, 50, 50))).toBe(false);
    // Inside the arc: (6, 6) is 14.1px from its centre at (16, 16), within 16 less the 1px margin.
    expect(idle(f, box(f, 6, 6, 50, 50))).toBe(true);
    // Square corners only need the edge margin.
    const square = frame("0px");
    expect(idle(square, box(square, 1, 1, 198, 98))).toBe(true);
  });

  it("reads each corner's own radius, as Figma import writes them", () => {
    // A card rounded on top only: the shorthand says 0, the top corners say 24.
    const card = frame("0px");
    Object.assign(card.style, { borderTopLeftRadius: "24px", borderTopRightRadius: "24px", borderBottomRightRadius: "0px", borderBottomLeftRadius: "0px" });
    expect(idle(card, box(card, 2, 2, 50, 50))).toBe(false);
    expect(idle(card, box(card, 8, 8, 50, 50))).toBe(true);
    card.style.borderTopLeftRadius = "24px 12px";
    expect(idle(card, box(card, 8, 8, 50, 50))).toBe(false);
    // A child's own corners only round it inward.
    const child = box(card, 30, 30, 40, 40);
    child.style.borderTopLeftRadius = "8px";
    card.style.borderTopLeftRadius = "24px";
    expect(idle(card, child)).toBe(true);
  });

  it("counts what a box paints past itself", () => {
    const f = frame();
    const shadowed = box(f, 20, 20, 160, 60);
    shadowed.effects.push({ ...newEffect("Shadow"), fields: { x: "0px", y: "4px", blur: "8px", spread: "0px", color: "#0004" } });
    expect(idle(f, shadowed)).toBe(true);
    shadowed.effects[1].fields.blur = "30px";
    expect(idle(f, shadowed)).toBe(false);
    const outlined = box(f, 20, 20, 160, 60);
    outlined.effects.push({ ...newEffect("Outline"), fields: { color: "#000", width: "2px", style: "solid", offset: "20px" } });
    expect(idle(f, outlined)).toBe(false);
    const blurred = box(f, 20, 20, 160, 60);
    blurred.effects.push({ ...newEffect("Filter"), fields: { type: "blur", amount: "4px" } });
    expect(idle(f, blurred)).toBe(false);
  });

  it("reads the frame's border into the box its children must fit", () => {
    const f = frame("0px");
    f.effects.push({ ...newEffect("Border"), fields: { color: "#000", width: "10px", style: "solid", sides: "All" } });
    expect(idle(f, box(f, 5, 5, 170, 60))).toBe(true);
    expect(idle(f, box(f, 5, 5, 176, 60))).toBe(false);
  });

  it("keeps it for anything whose ink only layout knows, and for rotated boxes", () => {
    const f = frame();
    for (const kind of ["Text", "Vector", "Video", "React"] as const) {
      const l = newLayer(kind, "page-1", f.id, 40, 30);
      Object.assign(l.style, { width: "20px", height: "20px" });
      expect(idle(f, l)).toBe(false);
    }
    const turned = box(f, 40, 30, 20, 20);
    turned.style.rotate = "45deg";
    expect(idle(f, turned)).toBe(false);
    const unknown = box(f, 40, 30, 20, 20);
    unknown.style.transform = "scale(4)";
    expect(idle(f, unknown)).toBe(false);
  });

  it("walks an unclipped child's subtree and stops at a clipping one", () => {
    const f = frame();
    const open = box(f, 20, 20, 100, 60, "Frame");
    open.style.overflow = "visible";
    const far = box(open, 90, 10, 40, 20);
    expect(idle(f, open, far)).toBe(true);
    far.x = 150;
    expect(idle(f, open, far)).toBe(false);
    open.style.overflow = "hidden";
    const text = newLayer("Text", "page-1", open.id, 300, 0);
    expect(idle(f, open, far, text)).toBe(true);
  });

  it("only applies to block frames with a fixed size, outside auto layout", () => {
    const f = frame();
    expect(clipIsIdle(f, tree(f), [], true)).toBe(false);
    expect(idle({ ...f, style: { ...f.style, display: "flex" } })).toBe(false);
    expect(idle({ ...f, style: { ...f.style, height: "fit-content" } })).toBe(false);
    expect(idle({ ...f, style: { ...f.style, overflow: "visible" } })).toBe(false);
    expect(idle({ ...f, style: { ...f.style, borderRadius: "10%" } })).toBe(false);
  });
});
