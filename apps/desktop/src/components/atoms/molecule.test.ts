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

  // Idle -> working moves the pose alone: no fold, no signal. Only the
  // pose's blend can show it in a frame with no time passing.
  it("snaps a pose-only change, idle to working, in one held frame", () => {
    const { ctx, frame } = recorder();
    const paint = molecule("carbon", 7, "idle", 24);
    for (let i = 0; i < 30; i++) paint(ctx, "idle", 1 / 60, false);
    frame();
    paint(ctx, "idle", 1 / 60, false, true);
    const idle = frame();
    paint(ctx, "working", 1 / 60, false, true);
    const working = frame();
    expect(working).not.toBe(idle);
    paint(ctx, "working", 1 / 60, false, true);
    expect(frame()).toBe(working);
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
