import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { newLayer, readDocument, type Layer } from "./document";
import { isNormalizedPath, normalizePath } from "./vectorPath";

const bundle = readFileSync(new URL("../../../src-tauri/src/canvas_agent.generated.js", import.meta.url), "utf8");

/** The bundle agents run, counting the numbers it formats and the values it tests. */
function counted() {
  const calls = { toFixed: 0, test: 0 };
  const agent = runInNewContext(
    `for (const [proto, name] of [[Number.prototype, "toFixed"], [RegExp.prototype, "test"]]) {
      const original = proto[name];
      proto[name] = function (...args) { calls[name]++; return original.apply(this, args); };
    }
    ${bundle}\nCanvasAgent`,
    { crypto, TextEncoder, calls },
  );
  return (raw: string, group: string, args: object) => {
    calls.toFixed = calls.test = 0;
    const output = JSON.parse(agent.run(raw, JSON.stringify({ group, args }), ""));
    return { ...output, calls: { ...calls } };
  };
}

function vector(id: string, d = "M0 0 C1.5 2 3 4.25 100 80 L100 0 Z M5 5 L-0.5 60") {
  const layer = newLayer("Vector", "page-1", "frame", 0, 0);
  Object.assign(layer, { id, path: { d, width: 100, height: 80, fillRule: "nonzero" } });
  Object.assign(layer.style, { width: "100px", height: "80px" });
  return layer;
}

function canvas(count = 3, damage: (layer: Layer, all: Layer[]) => void = () => {}) {
  const elements = [{ ...newLayer("Frame", "page-1", null, 0, 0), id: "frame" }];
  for (let i = 0; i < count; i++) elements.push(vector("v" + i, `M0 ${i} L10 10 L20 0.125 Z`));
  damage(elements[2], elements);
  return JSON.stringify({ version: 1, elements });
}

const rename = { op: "rename", id: "v0", name: "Renamed" };

it("rebuilds no saved path when an edit leaves the paths alone", () => {
  const { content, calls } = counted()(canvas(50), "layer", rename);
  expect(readDocument(content).elements[1].name).toBe("Renamed");
  expect(calls.toFixed).toBe(0);
});

it("checks an untouched layer once, on reading, and never again after the edit", () => {
  const run = counted();
  const afterReading = (count: number) =>
    run(canvas(count), "layer", rename).calls.test - run(canvas(count), "read", {}).calls.test;
  expect(afterReading(60)).toBe(afterReading(3));
});

it.each<[string, (layer: Layer, all: Layer[]) => void]>([
  ["a path that is no path", (l) => void (l.path!.d = "hello")],
  ["a path cut short", (l) => void (l.path!.d = "M0 0 C1 2 3")],
  ["a path in another form", (l) => void (l.path!.d = "m0,0 10,10")],
  ["a path with a stray space", (l) => void (l.path!.d += " ")],
  ["a path as an array", (l) => void (l.path!.d = ["M0 0"] as never)],
  ["a path past the size limit", (l) => void (l.path!.d = "M0 0" + " L0 0".repeat(100001))],
  ["a path of another size", (l) => void (l.path!.width = 7)],
  ["no path", (l) => void delete l.path],
  ["a repeated id", (l, all) => void (all[3].id = l.id)],
  ["an unknown parent", (l) => void (l.parent = "gone")],
  ["a parent that is no frame", (l) => void (l.parent = "v2")],
  ["an unknown page", (l) => void (l.page = "gone")],
  ["a style that loads a file", (l) => void (l.style.fontFamily = "url(https://example.com/x)")],
  ["a remote image", (l) => void (l.effects[0].fields.image = "https://example.com/x.png")],
  ["a position that is text", (l) => void (l.x = "1" as never)],
  ["a layer that is nothing", (_, all) => void (all[2] = null as never)],
])("refuses to edit one layer of a file whose other layer has %s", (_, damage) => {
  const run = counted();
  expect(() => run(canvas(), "layer", rename)).not.toThrow();
  expect(() => run(canvas(3, damage), "layer", rename)).toThrow();
});

it.each([
  ["layer", { op: "style", id: "v0", property: "fontFamily", value: "url(https://example.com/x)" }],
  ["layer", { op: "move", id: "v0", x: null, y: 0 }],
  ["layer", { op: "parent", id: "v0", parent: "gone" }],
  ["layer", { op: "parent", id: "v0", parent: "v1" }],
  ["layer", { op: "parent", id: "v0" }],
  ["layer", { op: "parent", id: "frame", parent: "frame" }],
  ["layer", { op: "add", kind: "Frame", page: "gone", parent: null }],
  ["effect", { op: "add-stop", layer: "v0", id: "fill", color: "var(--x)", at: "0%" }],
  ["page", { op: "paint", id: "page-1", background: "url(https://example.com/x)" }],
  ["stroke", { op: "add", page: "page-1", points: "[]" }],
])("refuses a %s edit that would write %j", (group, args) => {
  const raw = canvas(3, (_, all) => void (all[1].effects[0].id = "fill"));
  expect(() => counted()(raw, group as string, args as object)).toThrow(/^(?!Unknown)/);
});

it("knows a saved path without rebuilding it, and agrees with rebuilding it", () => {
  const same = (d: string) => {
    try {
      return normalizePath(d) === d;
    } catch {
      return false;
    }
  };
  const agrees = (d: string) => {
    try {
      return isNormalizedPath(d) === same(d);
    } catch {
      return !same(d);
    }
  };
  const numbers = ["0", "-0", "7", "-12.5", "0.001", "1.10", "01", "1.2345", "999999999999.999", "1234567890123456", "1e+21", "1e3", ".5", "5.", "+1", ""];
  for (const a of numbers)
    for (const b of numbers)
      for (const d of [`M${a} ${b}`, `M0 0 L${a} ${b} Z`, `M0 0 C1 2 ${a} ${b} 3 4 Z M${b} ${a}`]) expect(agrees(d), d).toBe(true);
  for (const d of ["", " M0 0", "M0 0 ", "M0 0 Z Z", "M0 0 Z L1 1", "M0 0  L1 1", "M0 0L1 1", "M0 0 1 1", "M0 0 L1,1", "L0 0", "Z", "M0 0 l1 1", "M0 0 Q1 1 2 2", "M0 0 C1 2 3 4 5", "M0 0\n", "M0 0 Z M1 1 Z"])
    expect(agrees(d), d).toBe(true);
  expect(isNormalizedPath("M0 0" + " L0 0".repeat(99999))).toBe(true);
});
