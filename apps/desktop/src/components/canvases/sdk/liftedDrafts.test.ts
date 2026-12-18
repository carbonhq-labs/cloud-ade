import { describe, expect, it } from "vitest";
import { newLayer, type Document, type Layer } from "../document";
import { keepsStacking, onDevicePixels } from "./liftedDrafts";

describe("onDevicePixels", () => {
  it("moves by whole device pixels at any zoom and density", () => {
    for (const [zoom, dpr] of [[1, 1], [1, 2], [0.33, 1], [0.33, 2], [1.5, 1], [1.5, 2], [2, 2], [0.05, 2]]) {
      for (const d of [0.1, 0.5, 7.3, -12.77, 103.4]) {
        const moved = onDevicePixels(d, zoom, dpr) * zoom * dpr;
        expect(Math.abs(moved - Math.round(moved)), `${d} at ${zoom}x, dpr ${dpr}`).toBeLessThan(1e-9);
        // Never further than half a device pixel from where the pointer put it.
        expect(Math.abs(onDevicePixels(d, zoom, dpr) - d) * zoom * dpr).toBeLessThanOrEqual(0.5 + 1e-9);
      }
    }
  });

  it("keeps an offset already on a device pixel, and any offset with no scale to round to", () => {
    expect(onDevicePixels(4.5, 1, 2)).toBe(4.5);
    expect(onDevicePixels(3.3, 0, 2)).toBe(3.3);
  });
});

describe("keepsStacking", () => {
  const page = (...elements: Layer[]): Document => ({ version: 1, pages: [{ id: "p", name: "Page", background: "#fff" }], tokens: [], elements });
  const frame = newLayer("Frame", "p", null, 0, 0);
  const child = (style: Record<string, string>, parent = frame.id) => {
    const l = newLayer("Rectangle", "p", parent, 10, 10);
    return { ...l, style: { ...l.style, ...style } };
  };
  const withEffect = (l: Layer, kind: string, enabled = true) => ({ ...l, effects: [...l.effects, { id: kind, kind, enabled, fields: {} }] }) as Layer;

  it("holds for a plain subtree", () => {
    expect(keepsStacking(page(frame, child({})), frame.id)).toBe(true);
  });

  it("fails for a blend mode or a z-index anywhere below the layer", () => {
    expect(keepsStacking(page(frame, child({ mixBlendMode: "multiply" })), frame.id)).toBe(false);
    expect(keepsStacking(page(frame, child({ zIndex: "2" })), frame.id)).toBe(false);
    const inner = child({});
    expect(keepsStacking(page(frame, inner, child({ mixBlendMode: "screen" }, inner.id)), frame.id)).toBe(false);
  });

  it("ignores the layer's own blend mode and a normal one, and fails for a backdrop filter", () => {
    expect(keepsStacking(page({ ...frame, style: { ...frame.style, mixBlendMode: "multiply" } }, child({ mixBlendMode: "normal", zIndex: "auto" })), frame.id)).toBe(true);
    expect(keepsStacking(page(withEffect(frame, "Backdrop filter")), frame.id)).toBe(false);
    expect(keepsStacking(page(frame, withEffect(child({}), "Backdrop filter", false)), frame.id)).toBe(true);
    expect(keepsStacking(page(frame, child({ backdropFilter: "blur(4px)" })), frame.id)).toBe(false);
    expect(keepsStacking(page(frame, child({ WebkitBackdropFilter: "blur(4px)" })), frame.id)).toBe(false);
    expect(keepsStacking(page(frame, child({ backdropFilter: "none", WebkitBackdropFilter: "" })), frame.id)).toBe(true);
  });

  it("answers for the document asked about, not one asked before", () => {
    const plain = page(frame, child({}));
    expect(keepsStacking(plain, frame.id)).toBe(true);
    expect(keepsStacking(page(frame, child({ mixBlendMode: "multiply" })), frame.id)).toBe(false);
    expect(keepsStacking(plain, frame.id)).toBe(true);
  });
});
