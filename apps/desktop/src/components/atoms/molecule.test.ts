import { describe, expect, it } from "vitest";

import { molecule } from "./molecule";

/// A canvas that records what was drawn, rounded so equal frames compare equal.
function recorder() {
  const calls: string[] = [];
  const ctx = {
    canvas: { width: 48, height: 48 },
    set fillStyle(value: string) { calls.push(`fill ${value}`); },
    beginPath() {},
    moveTo() {},
    arc(x: number, y: number, r: number) { calls.push(`${x.toFixed(3)},${y.toFixed(3)},${r.toFixed(3)}`); },
    fill() { calls.push("fill()"); },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, frame: () => calls.splice(0).join(";") };
}

describe("molecule", () => {
  // A presence change while Carbon is paused is painted with no time passing.
  // Snapped, that frame already shows the new presence where it settles;
  // otherwise it was the old state, pixel for pixel, until Carbon was focused.
  it("snaps a held frame to the new presence, turn left where it stood", () => {
    const { ctx, frame } = recorder();
    const paint = molecule("carbon", 7, "idle", 24);
    for (let i = 0; i < 30; i++) paint(ctx, "idle", 1 / 60, false);
    frame();
    paint(ctx, "idle", 1 / 60, false);
    const before = frame();
    paint(ctx, "blocked", 1 / 60, false, true);
    const snapped = frame();
    expect(snapped).not.toBe(before);
    // Blocked does not spin, so running on to its end changes nothing more.
    for (let i = 0; i < 180; i++) paint(ctx, "blocked", 1 / 60, false);
    frame();
    paint(ctx, "blocked", 1 / 60, false);
    expect(frame()).toBe(snapped);
  });

  it("advances nothing in a snapped frame, however long the step", () => {
    const { ctx, frame } = recorder();
    const paint = molecule("carbon", 7, "idle", 24);
    for (let i = 0; i < 30; i++) paint(ctx, "idle", 1 / 60, false);
    frame();
    paint(ctx, "idle", 1 / 60, false, true);
    const first = frame();
    paint(ctx, "idle", 5, false, true);
    expect(frame()).toBe(first);
  });
});
