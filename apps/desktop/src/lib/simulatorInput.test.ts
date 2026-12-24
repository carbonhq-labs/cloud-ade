import { describe, expect, it } from "vitest";

import { edgeAt, fit, movedOnPanel, strokeOf, toPanel, turned, type Orientation } from "./simulatorInput";

const press = (key: string, held: Partial<Record<"metaKey" | "shiftKey" | "altKey" | "ctrlKey" | "isComposing", boolean>> = {}) =>
  strokeOf({ key, metaKey: false, shiftKey: false, altKey: false, ctrlKey: false, isComposing: false, ...held });

describe("a turned screen", () => {
  it("is touched where the panel has it", () => {
    expect(toPanel({ x: 0, y: 0 }, 4)).toEqual({ x: 0, y: 1 });
    expect(toPanel({ x: 0, y: 0 }, 3)).toEqual({ x: 1, y: 0 });
    expect(toPanel({ x: 0.25, y: 0.75 }, 2)).toEqual({ x: 0.75, y: 0.25 });
    expect(toPanel({ x: 0.25, y: 0.75 }, 1)).toEqual({ x: 0.25, y: 0.75 });
  });

  it("scrolls the way the reader moved", () => {
    const from = { x: 0.5, y: 0.5 }, by = { x: 0.125, y: 0.25 };
    for (const orientation of [1, 2, 3, 4] as Orientation[]) {
      const a = toPanel(from, orientation);
      const b = toPanel({ x: from.x + by.x, y: from.y + by.y }, orientation);
      const moved = movedOnPanel(by, orientation);
      expect([moved.x, moved.y]).toEqual([b.x - a.x, b.y - a.y]);
    }
  });

  it("comes back upright", () => {
    expect([1, 3, 4, 2].map((o) => turned(o as Orientation))).toEqual([3, 4, 1, 1]);
  });
});

describe("keys", () => {
  it("leaves text and Carbon's own chords alone", () => {
    for (const key of ["a", "é", " ", "Shift", "Dead"]) expect(press(key)).toBeNull();
    for (const key of ["n", "w", "k", "v", "Enter"]) expect(press(key, { metaKey: true })).toBeNull();
    expect(press("Tab", { shiftKey: true })).toBeNull();
    expect(press("Enter", { isComposing: true })).toBeNull();
  });

  it("holds the modifiers around the key", () => {
    expect(press("Enter")).toEqual([0x28]);
    expect(press("a", { metaKey: true })).toEqual([0xe3, 0x04]);
    expect(press("Z", { metaKey: true, shiftKey: true })).toEqual([0xe1, 0xe3, 0x1d]);
    expect(press("ArrowLeft", { altKey: true, shiftKey: true })).toEqual([0xe1, 0xe2, 0x50]);
  });
});

it("starts the Home swipe only at the very foot", () => {
  expect(edgeAt({ x: 0.5, y: 0.99 }, 1)).toBe(3);
  expect(edgeAt({ x: 0.5, y: 0.95 }, 1)).toBeUndefined();
});

it("names the edge of the phone that is at the foot when it is turned", () => {
  expect(edgeAt({ x: 0.5, y: 0.99 }, 4)).toBe(4);
  expect(edgeAt({ x: 0.5, y: 0.99 }, 3)).toBe(2);
});

it("fits a screen without blowing it up", () => {
  const phone = { width: 1200, height: 2400 };
  expect(fit(phone, { width: 1000, height: 600 }, 2)).toEqual({ width: 300, height: 600 });
  expect(fit(phone, { width: 5000, height: 5000 }, 2)).toEqual({ width: 600, height: 1200 });
});
