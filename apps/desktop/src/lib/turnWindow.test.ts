import { describe, expect, it } from "vitest";

import { FIRST_MOUNT, MOUNT_CAP, MOUNT_STEP, anchoredScrollTop, around, firstMount, holdSpan, newest, resolveSpan, stepNewer, stepOlder } from "./turnWindow";

describe("firstMount", () => {
  it("starts FIRST_MOUNT turns from the end", () => {
    expect(firstMount(61)).toBe(61 - FIRST_MOUNT);
  });

  it("starts at the beginning of a short session", () => {
    expect(firstMount(3)).toBe(0);
    expect(firstMount(0)).toBe(0);
  });
});

describe("newest", () => {
  it("ends at the live end", () => {
    expect(newest(61)).toEqual({ start: 61 - FIRST_MOUNT, end: 61 });
  });
});

describe("stepOlder", () => {
  it("steps up by MOUNT_STEP and stops at zero", () => {
    expect(stepOlder({ start: 53, end: 61 }, false).start).toBe(53 - MOUNT_STEP);
    expect(stepOlder({ start: 5, end: 61 }, false).start).toBe(0);
  });

  it("unmounts the newest turns past the cap", () => {
    let span = newest(583);
    while (span.start > 0) span = stepOlder(span, false);
    expect(span).toEqual({ start: 0, end: MOUNT_CAP });
  });

  it("keeps the live end while following it", () => {
    let span = newest(583);
    for (let i = 0; i < 10; i++) span = stepOlder(span, true);
    expect(span.end).toBe(583);
  });
});

describe("stepNewer", () => {
  it("limits the correction when a rail jump skipped unmeasured history", () => {
    const span = around(2, 120);
    expect(stepNewer(span, 120, false)).toEqual({ start: 1, end: MOUNT_CAP + 1 });
    expect(stepNewer(span, 120, true)).toEqual({ start: MOUNT_STEP, end: MOUNT_CAP + MOUNT_STEP });
  });

  it("rejoins the live end and never mounts more than the cap", () => {
    let span = { start: 0, end: MOUNT_CAP };
    while (span.end < 583) {
      span = stepNewer(span, 583);
      expect(span.end - span.start).toBeLessThanOrEqual(MOUNT_CAP);
    }
    expect(span).toEqual({ start: 583 - MOUNT_CAP, end: 583 });
  });
});

describe("around", () => {
  it("holds the turn near the top with room below", () => {
    expect(around(100, 583)).toEqual({ start: 98, end: 98 + MOUNT_CAP });
    expect(around(1, 583)).toEqual({ start: 0, end: MOUNT_CAP });
    expect(around(580, 583)).toEqual({ start: 578, end: 583 });
  });
});

describe("holdSpan and resolveSpan", () => {
  const keys = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => ({ key: `t${from + i}` }));

  it("keeps a window on the same turns when an older page lands above", () => {
    const turns = keys(50, 100);
    const held = holdSpan({ start: 10, end: 30 }, turns)!;
    const grown = [...keys(0, 50), ...turns];
    expect(resolveSpan(held, grown)).toEqual({ start: 60, end: 80 });
  });

  it("follows the live end as turns are appended", () => {
    const turns = keys(0, 20);
    const held = holdSpan(newest(turns.length), turns)!;
    expect(held.end).toBeNull();
    expect(resolveSpan(held, keys(0, 23))).toEqual({ start: 20 - FIRST_MOUNT, end: 23 });
  });

  it("stays put when cut off from the live end", () => {
    const turns = keys(0, 100);
    const held = holdSpan({ start: 40, end: 60 }, turns)!;
    expect(resolveSpan(held, keys(0, 105))).toEqual({ start: 40, end: 60 });
  });

  it("falls back to the newest turns when its start is gone", () => {
    expect(resolveSpan({ start: "gone", end: null }, keys(0, 30))).toEqual(newest(30));
  });

  it("holds nothing past the last turn", () => {
    expect(holdSpan({ start: 5, end: 5 }, keys(0, 5))).toBeNull();
  });
});

describe("anchoredScrollTop", () => {
  it("does not apply the browser's correction twice when a reply below shrinks", () => {
    expect(anchoredScrollTop(-7400, -6542, -6542, 858)).toBe(-6542);
    expect(anchoredScrollTop(-7270, -6542, -6542, 858)).toBe(-6412);
  });

  it("preserves a concurrent scroll when the browser did not clamp it", () => {
    expect(anchoredScrollTop(-7400, -6000, -6542, 858)).toBe(-5142);
    expect(anchoredScrollTop(-6300, -6400, -7400, -858)).toBe(-7258);
  });
});
