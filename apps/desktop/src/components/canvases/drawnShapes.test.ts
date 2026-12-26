import { describe, expect, it } from "vitest";
import { boxShape, clipped, edgesOf, grown, hull, inverse, moved, multiply, pathShape, transformed, type Matrix, type Shape } from "./drawnShapes";

const square = { left: 0, top: 0, right: 40, bottom: 40 };
const flat: Matrix = [1, 0, 0, 1, 0, 0];
const turn = (degrees: number, x: number, y: number): Matrix => {
  const cos = Math.cos((degrees * Math.PI) / 180), sin = Math.sin((degrees * Math.PI) / 180);
  return multiply(multiply([1, 0, 0, 1, x, y], [cos, sin, -sin, cos, 0, 0]), [1, 0, 0, 1, -x, -y]);
};
const edges = (...shapes: Shape[]) => Object.values(edgesOf(shapes)).map((n) => Math.round(n * 1000) / 1000 + 0);
const stroke = (width: number, more = {}) => ({ width, cap: "butt", join: "miter", dash: "", ...more });

describe("boxes", () => {
  it("counts a turned circle as a circle and a turned square to its corners", () => {
    const round = boxShape(square, [[20, 20], [20, 20], [20, 20], [20, 20]]);
    expect(edges(transformed(round, turn(45, 20, 20)))).toEqual([0, 0, 40, 40]);
    expect(edges(transformed(boxShape(square), turn(45, 20, 20)))).toEqual([-8.284, -8.284, 48.284, 48.284]);
  });

  it("rounds each corner by itself, however large", () => {
    const leaf = boxShape(square, [[40, 40], [0, 0], [10, 10], [0, 0]]);
    expect(edges(leaf)).toEqual([0, 0, 40, 40]);
    // Turned, the round corner reaches as far as its arc and the sharp ones to their tips.
    const [left, top, right, bottom] = edges(transformed(leaf, turn(45, 20, 20)));
    expect(top).toBeCloseTo(20 + 20 * Math.SQRT2 - 40, 1);
    expect([left, right]).toEqual([-8.284, 48.284]);
    expect(bottom).toBeCloseTo(20 + 20 * Math.SQRT2 - 10 * (Math.SQRT2 - 1), 1);
  });

  it("gives a shadow the room Figma does: radius and spread, less or more by its offset", () => {
    // Figma's own file: 100×100, offset 3 4, radius 7, spread 6, whose render bounds reach 10 9 16 17 past it.
    const shadow = grown(moved(boxShape({ left: -6, top: -6, right: 106, bottom: 106 }), 3, 4), 7);
    expect(edges(shadow)).toEqual([-10, -9, 116, 117]);
  });

  it("keeps a blur's reach the same whichever way it is turned", () => {
    expect(edges(transformed(grown([boxShape(square)[0]], 8), turn(30, 0, 0)))).toEqual([-8, -8, 8, 8]);
  });
});

it("undoes a turn", () => {
  const at = multiply(turn(30, 20, 20), [-1, 0, 0, 1, 7, 3]);
  expect(edges(transformed(transformed(boxShape(square), at), inverse(at)))).toEqual([0, 0, 40, 40]);
});

describe("clipped", () => {
  it("drops what is outside, keeps what is inside, and cuts the rest", () => {
    const box = boxShape(square);
    expect(clipped(box, square)).toBe(box);
    expect(clipped(box, { left: 40, top: 0, right: 80, bottom: 40 })).toBeNull();
    expect(edges(clipped(box, { left: 10, top: -5, right: 30, bottom: 25 })!)).toEqual([10, 0, 30, 25]);
  });

  it("cuts a turned box where the two really meet", () => {
    const diamond = transformed(boxShape(square), turn(45, 20, 20));
    // Its top corner is cut off, so it is no wider than it was there.
    expect(edges(clipped(diamond, { left: -100, top: -100, right: 100, bottom: 0 })!)).toEqual([11.716, -8.284, 28.284, 0]);
  });
});

it("outlines points", () => {
  expect(edges(hull([[0, 0], [10, 0], [5, 5], [0, 10], [10, 10]]))).toEqual([0, 0, 10, 10]);
  expect(edges(transformed(hull([[5, 0], [0, 10], [10, 10], [5, 6]]), turn(180, 5, 5)))).toEqual([0, 0, 10, 10]);
  expect(hull([[0, 0], [10, 0], [5, 5], [0, 10], [10, 10]])).not.toContainEqual(expect.objectContaining({ x: 5, y: 5 }));
});

describe("pathShape", () => {
  it("reaches to the tip of a mitre, and no further than a bevel past the limit", () => {
    const triangle = "M0 40 L20 0 L40 40 Z";
    const tip = 3 * Math.sqrt(5);
    expect(edgesOf([pathShape(triangle, flat, stroke(6))]).top).toBeCloseTo(-tip);
    expect(edgesOf([pathShape(triangle, flat, stroke(6, { join: "round" }))]).top).toBeCloseTo(-3);
    expect(edgesOf([pathShape(triangle, flat, stroke(6, { join: "bevel" }))]).top).toBeCloseTo(-3 / Math.sqrt(5));
    expect(edgesOf([pathShape("M0 40 L4 0 L8 40", flat, stroke(6))]).top).toBeGreaterThan(-1);
  });

  it("adds a cap only where a path is open", () => {
    expect(edges(pathShape("M0 0 L90 0", flat, stroke(10)))).toEqual([0, -5, 90, 5]);
    expect(edges(pathShape("M0 0 L90 0", flat, stroke(10, { cap: "square" })))).toEqual([-5, -5, 95, 5]);
    expect(edges(pathShape("M0 0 L90 0", flat, stroke(10, { cap: "round" })))).toEqual([-5, -5, 95, 5]);
    expect(edges(pathShape("M5 5 L5 5", flat, stroke(10)))).toEqual([Infinity, Infinity, -Infinity, -Infinity]);
    expect(edges(pathShape("M5 5 L5 5", flat, stroke(10, { cap: "round" })))).toEqual([0, 0, 10, 10]);
  });

  it("follows a curve to its furthest point, also when turned", () => {
    // A circle of 40 with a stroke of 4 is a circle of 44 from every side.
    const circle = "M40 20 C40 31.046 31.046 40 20 40 C8.954 40 0 31.046 0 20 C0 8.954 8.954 0 20 0 C31.046 0 40 8.954 40 20 Z";
    for (const angle of [0, 30, 45]) {
      const at = turn(angle, 20, 20);
      for (const [i, edge] of Object.values(edgesOf([transformed(pathShape(circle, at, stroke(4)), at)])).entries())
        expect(edge).toBeCloseTo(i < 2 ? -2 : 42, 1);
    }
  });

  it("finds nothing in a fill along a line", () => {
    expect(pathShape("M0 0 L39 19", flat)).toEqual([]);
    expect(edges(pathShape("M0 0 L39 19 L0 19", flat))).toEqual([0, 0, 39, 19]);
  });
});
