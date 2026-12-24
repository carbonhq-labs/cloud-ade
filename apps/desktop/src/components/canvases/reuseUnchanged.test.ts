import { expect, it } from "vitest";
import { reuseUnchanged } from "./reuseUnchanged";

const again = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

it("answers the original when nothing differs, whatever the key order or undefined fields", () => {
  const before = { id: "a", shape: undefined, style: { width: "1px", height: "2px" } };
  expect(reuseUnchanged<object>(before, { style: { height: "2px", width: "1px" }, id: "a" })).toBe(before);
});

it("keeps rows on their ids through an insert, a removal and a reorder", () => {
  const [a, b, c, d] = ["a", "b", "c", "d"].map((id) => ({ id, style: { color: id } }));
  const next = reuseUnchanged([a, b, c], again([c, d, a]));
  expect(next.map((row) => row.id)).toEqual(["c", "d", "a"]);
  expect(next[0]).toBe(c);
  expect(next[2]).toBe(a);
  expect(next[1]).toEqual(d);
});

it("changes only what differs and leaves the original alone", () => {
  const before = { x: 1, runs: [{ start: 0, end: 2 }, { start: 3, end: 4 }], gone: true };
  const was = again(before);
  const next = reuseUnchanged<object>(before, { x: 2, runs: [{ start: 0, end: 2 }, { start: 3, end: 5 }] }) as typeof before;
  expect(next).toEqual({ x: 2, runs: [{ start: 0, end: 2 }, { start: 3, end: 5 }] });
  expect(next.runs[0]).toBe(before.runs[0]);
  expect(before).toEqual(was);
});
