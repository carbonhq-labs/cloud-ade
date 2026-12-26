import { describe, expect, it } from "vitest";
import { previewResolution, previewToShow } from "./previewResolution";

const frame = { width: 1000, height: 625, zoom: 0.2, dpr: 1 };

describe("previewResolution", () => {
  it("sizes a cold request from the displayed frame in device pixels", () => {
    expect(previewResolution(frame)).toEqual({ width: 256, height: 160, edge: 256 });
    expect(previewResolution({ ...frame, zoom: 0.1 })).toEqual({ width: 128, height: 80, edge: 128 });
    expect(previewResolution({ ...frame, width: 500, height: 312.5 })).toEqual({ width: 128, height: 80, edge: 128 });
    expect(previewResolution({ ...frame, dpr: 1.5 })).toEqual({ width: 384, height: 240, edge: 384 });
  });

  it("promotes at the size limit and waits for room before stepping down", () => {
    let previousEdge: number | undefined;
    const edges = [0.256, 0.257, 0.255, 0.257, 0.225, 0.224, 0.225, 0.255, 0.257].map((zoom) => {
      previousEdge = previewResolution({ ...frame, zoom, previousEdge })?.edge;
      return previousEdge;
    });
    expect(edges).toEqual([256, 384, 384, 384, 384, 256, 256, 256, 384]);
  });

  it("handles display changes without a camera move and skips intermediate sizes", () => {
    const original = previewResolution(frame);
    const dense = previewResolution({ ...frame, dpr: 3, previousEdge: original?.edge });
    expect(dense).toEqual({ width: 768, height: 480, edge: 768 });
    expect(previewResolution({ ...frame, previousEdge: dense?.edge })).toEqual(original);
  });

  it("uses the long side for tall frames and keeps both dimensions bounded and positive", () => {
    expect(previewResolution({ ...frame, width: 375, height: 4000 })).toEqual({ width: 96, height: 1024, edge: 1024 });
    expect(previewResolution({ ...frame, width: 375, height: 24000 })).toEqual({ width: 32, height: 2048, edge: 2048 });
    expect(previewResolution({ ...frame, width: 1, height: 100000 })).toEqual({ width: 1, height: 2048, edge: 2048 });
    expect(previewResolution({ ...frame, width: 24000, height: 375 })).toEqual({ width: 2048, height: 32, edge: 2048 });
  });

  it("returns to live layers for close work without flickering at the cutoff", () => {
    const size = previewResolution({ ...frame, zoom: 0.44 });
    expect(previewResolution({ ...frame, zoom: 0.49, previousEdge: size?.edge })).toEqual(size);
    expect(previewResolution({ ...frame, zoom: 0.5, previousEdge: size?.edge })).toBeNull();
    expect(previewResolution({ ...frame, zoom: 0.49 })).toBeNull();
    expect(previewResolution({ ...frame, zoom: 0.45 })).toBeNull();
    expect(size?.edge).toBe(512);
    expect(previewResolution({ ...frame, zoom: 1, previousEdge: 512 })).toBeNull();
  });

  it("leaves an unmeasured frame live", () => {
    for (const field of ["width", "height", "zoom", "dpr"]) {
      for (const value of [0, -1, NaN, Infinity]) {
        expect(previewResolution({ ...frame, [field]: value })).toBeNull();
      }
    }
  });
});

describe("previewToShow", () => {
  const target = { key: "card", revision: "a", width: 512, height: 320 };
  const small = { ...target, width: 256, height: 160, image: "small" };
  const sharp = { ...target, image: "sharp" };

  it("falls back to live layers on a cold miss and keeps a warm image until the upgrade is ready", () => {
    expect(previewToShow(target, null, null)).toBeNull();
    expect(previewToShow(small, null, small)).toBe(small);
    expect(previewToShow(target, small, null)).toBe(small);
    expect(previewToShow(target, small, sharp)).toBe(sharp);
    expect(previewToShow(target, sharp, small)).toBe(sharp);
  });

  it("ignores an upgrade that finishes after moving back to the original display", () => {
    const dense = previewResolution({ ...frame, dpr: 2, previousEdge: small.width });
    const original = previewResolution({ ...frame, previousEdge: dense?.edge });
    const back = original && { ...target, ...original };
    expect(previewToShow(back, small, sharp)).toBe(small);
    expect(previewToShow(back, sharp, null)).toBe(sharp);
    expect(previewToShow(back, sharp, small)).toBe(small);
  });

  it("rejects stale dimensions, edits, frame changes and completions after returning to live layers", () => {
    expect(previewToShow(target, small, { ...sharp, width: 768 })).toBe(small);
    expect(previewToShow(target, small, { ...sharp, height: 384 })).toBe(small);
    expect(previewToShow({ ...target, revision: "b" }, small, sharp)).toBeNull();
    expect(previewToShow({ ...target, key: "other" }, small, sharp)).toBeNull();
    expect(previewToShow(null, small, sharp)).toBeNull();
  });
});
