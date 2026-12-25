import { describe, expect, it } from "vitest";
import { newEffect, newLayer, type Effect, type Layer } from "../document";
import { clipNeed, idleClipSlack, slackAttribute } from "./frameClip";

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
const effect = (kind: Effect["kind"], fields: Record<string, string>): Effect => ({ ...newEffect(kind), fields: { ...newEffect(kind).fields, ...fields } });
const slack = (f: Layer, ...layers: Layer[]) => idleClipSlack(f, tree(f, ...layers), [], false);
const idle = (f: Layer, ...layers: Layer[]) => slack(f, ...layers) > 0;

describe("idleClipSlack", () => {
  it("drops the clip of an empty frame and of one whose boxes sit clear of every edge and corner", () => {
    const f = frame();
    expect(idle(f)).toBe(true);
    expect(idle(f, box(f, 20, 20, 160, 60))).toBe(true);
  });

  it("measures the room left round the boxes, as a power of two up to 64", () => {
    const f = frame();
    expect(slack(f, box(f, 20, 20, 160, 60))).toBe(16);
    expect(slack(f, box(f, 5, 30, 100, 40))).toBe(4);
    expect(slack(f)).toBe(64);
    expect(slackAttribute(16)).toBe("1 2 4 8 16");
    expect(slackAttribute(0)).toBeUndefined();
  });

  it("keeps it for a box touching an edge, past it, or inside a rounded corner", () => {
    const f = frame();
    expect(idle(f, box(f, 0, 20, 50, 50))).toBe(false);
    expect(idle(f, box(f, 150, 20, 60, 50))).toBe(false);
    // Clear of the straight edges, but its corner pokes past the 16px arc.
    expect(idle(f, box(f, 2, 2, 50, 50))).toBe(false);
    // (6, 6) is 14.1px from the arc's centre at (16, 16), so 1.9px inside the arc: 1.3 once a
    // device pixel's diagonal is allowed for.
    expect(slack(f, box(f, 6, 6, 50, 50))).toBe(1);
    // (5.5, 5.5) is 1.15px inside the arc: a whole page pixel, but under one diagonal.
    expect(idle(f, box(f, 5.5, 5.5, 50, 50))).toBe(false);
    const square = frame("0px");
    expect(idle(square, box(square, 1, 1, 198, 98))).toBe(true);
  });

  it("reads each corner's own radius, as Figma import writes them", () => {
    // A card rounded on top only: the shorthand says 0, the top corners say 24.
    const card = frame("0px");
    Object.assign(card.style, { borderTopLeftRadius: "24px", borderTopRightRadius: "24px", borderBottomRightRadius: "0px", borderBottomLeftRadius: "0px" });
    expect(idle(card, box(card, 2, 2, 50, 50))).toBe(false);
    expect(idle(card, box(card, 9, 9, 50, 50))).toBe(true);
    card.style.borderTopLeftRadius = "24px 12px";
    expect(idle(card, box(card, 9, 9, 50, 50))).toBe(false);
    // A child's own corners only round it inward.
    const child = box(card, 30, 30, 40, 40);
    child.style.borderTopLeftRadius = "8px";
    card.style.borderTopLeftRadius = "24px";
    expect(idle(card, child)).toBe(true);
  });

  it("keeps it for a frame whose own border, outline, inset shadow or image the clip also cuts", () => {
    const own = [
      effect("Border", { color: "#123", width: "1px", style: "solid", sides: "All" }),
      effect("Outline", { color: "#123", width: "1px", style: "solid", offset: "0px" }),
      effect("Inner shadow", { x: "0px", y: "2px", blur: "4px", spread: "0px", color: "#0006" }),
      effect("Fill", { type: "Image", image: "data:image/png;base64,AAAA", fit: "cover" }),
    ];
    for (const e of own) {
      const f = frame();
      f.effects.push(e);
      expect(idle(f, box(f, 20, 20, 100, 50))).toBe(false);
      e.enabled = false;
      expect(idle(f, box(f, 20, 20, 100, 50))).toBe(true);
    }
    // A gradient fill and an outer shadow are not cut by the frame's own clip.
    const f = frame();
    f.effects.push(effect("Shadow", { x: "0px", y: "4px", blur: "12px", spread: "0px", color: "#0004" }));
    f.effects[0].fields = { ...f.effects[0].fields, type: "Linear", end: "#000000" };
    expect(idle(f, box(f, 20, 20, 100, 50))).toBe(true);
  });

  it("counts what a box paints past itself", () => {
    const f = frame();
    const shadowed = box(f, 20, 20, 160, 60);
    shadowed.effects.push(effect("Shadow", { x: "0px", y: "4px", blur: "8px", spread: "0px", color: "#0004" }));
    expect(idle(f, shadowed)).toBe(true);
    shadowed.effects[1].fields.blur = "30px";
    expect(idle(f, shadowed)).toBe(false);
    const outlined = box(f, 20, 20, 160, 60);
    outlined.effects.push(effect("Outline", { color: "#000", width: "2px", style: "solid", offset: "20px" }));
    expect(idle(f, outlined)).toBe(false);
    const blurred = box(f, 20, 20, 160, 60);
    blurred.effects.push(effect("Filter", { type: "blur", amount: "4px" }));
    expect(idle(f, blurred)).toBe(false);
  });

  it("places a grandchild inside each side's own border", () => {
    const f = frame("0px");
    const open = box(f, 1, 10, 100, 60, "Frame");
    open.style.overflow = "visible";
    // A bottom border moves nothing sideways: x = 1 - 3 = -2, past the edge.
    open.effects.push(effect("Border", { color: "#000", width: "5px", style: "solid", sides: "Bottom" }));
    const kid = box(open, -3, 10, 20, 20);
    expect(idle(f, open, kid)).toBe(false);
    // A left border does: x = 1 + 5 - 3 = 3.
    open.effects[1].fields.sides = "Left";
    expect(idle(f, open, kid)).toBe(true);
    // The first border naming a side wins, as the board draws it: x = 1 + 1 - 3 = -1.
    open.effects.splice(1, 0, effect("Border", { color: "#000", width: "1px", style: "solid", sides: "Left" }));
    expect(idle(f, open, kid)).toBe(false);
    // A border styled none draws no width, whatever its width says.
    open.effects[1].fields = { ...open.effects[1].fields, style: "none", width: "9px" };
    expect(idle(f, open, kid)).toBe(false);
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
    expect(idleClipSlack(f, tree(f), [], true)).toBe(0);
    expect(idle({ ...f, style: { ...f.style, display: "flex" } })).toBe(false);
    expect(idle({ ...f, style: { ...f.style, height: "fit-content" } })).toBe(false);
    expect(idle({ ...f, style: { ...f.style, overflow: "visible" } })).toBe(false);
    expect(idle({ ...f, style: { ...f.style, borderRadius: "10%" } })).toBe(false);
  });
});

describe("clipNeed", () => {
  it("asks for one device pixel of room, in page pixels rounded up to a power of two", () => {
    expect(clipNeed(2)).toBeUndefined();
    expect(clipNeed(1)).toBeUndefined();
    expect(clipNeed(0.74)).toBe("2");
    expect(clipNeed(0.5)).toBe("2");
    expect(clipNeed(0.42)).toBe("4");
    // Zoom 0.1 at 2x: a device pixel is 5 page pixels.
    expect(clipNeed(0.2)).toBe("8");
    expect(clipNeed(1 / 64)).toBe("64");
    expect(clipNeed(0.01)).toBe("all");
    expect(clipNeed(0)).toBe("all");
  });

  it("leaves a frame unclipped only where a device pixel fits in its room", () => {
    for (const scale of [2, 1, 0.6, 0.3, 0.2, 0.1, 0.05, 0.02, 0.01]) {
      const need = clipNeed(scale);
      for (const room of [1, 2, 4, 8, 16, 32, 64]) {
        const kept = need === "all" || (need !== undefined && !slackAttribute(room)!.split(" ").includes(need));
        if (!kept) expect(room).toBeGreaterThanOrEqual(1 / scale);
      }
    }
  });
});

it("reads a child's rotate of none as no turn", () => {
  const f = frame(), child = box(f, 20, 20, 160, 60);
  const plain = slack(f, child);
  expect(plain).toBeGreaterThan(0);
  expect(slack(f, { ...child, style: { ...child.style, rotate: "none" } })).toBe(plain);
});
