import { expect, test } from "vitest";

import { asideFor, layerAt, pictured, pinchTurn, toBoard, toPage, type AskLayer } from "./canvasAsk";

const at = { x: 100, y: 50, zoom: 2 };
const layers: AskLayer[] = [
  { id: "frame", tag: "div", name: "Card", rect: [0, 0, 100, 80], seen: [0, 0, 100, 80] },
  { id: "title", tag: "text", name: "Hello", rect: [60, 10, 90, 20], seen: [60, 10, 40, 20] },
];
const found = (x: number, y: number) => {
  const hit = layerAt(layers, toBoard({ x, y }, at), at);
  return hit?.target.kind === "element" ? hit.target.selector : null;
};

test("the layer painted last wins, and only where its frame lets it show", () => {
  expect(found(70, 20)).toBe("title");
  expect(found(20, 20)).toBe("frame");
  expect(found(120, 20)).toBeNull();
});

test("the outline is the whole layer, in the board's pixels", () => {
  expect(layerAt(layers, { x: 240, y: 90 }, at)?.rect).toEqual({ x: 220, y: 70, width: 180, height: 40 });
});

test("a point keeps its place on the page through a zoom", () => {
  const point = toPage({ x: 300, y: 250 }, at);
  expect(toBoard(point, at)).toMatchObject({ x: 300, y: 250 });
  expect(toBoard(point, { x: 0, y: 0, zoom: 1 })).toMatchObject({ x: 100, y: 100 });
});

test("a picture holds what is on the board, and nothing where nothing is", () => {
  expect(pictured({ x: -20, y: 50, width: 120, height: 5000 }, { width: 800, height: 600 }, at)).toEqual([-50, 0, 50, 275]);
  expect(pictured({ x: 900, y: 0, width: 10, height: 10 }, { width: 800, height: 600 }, at)).toBeNull();
});

test("the bar makes room for the chat as the editor's own does", () => {
  expect(asideFor(1000, 306, 0, 12)).toBe(0);
  expect(asideFor(1000, 306, 48, 12)).toBe(0);
  expect(asideFor(1000, 306, 520, 12)).toBe(197);
  expect((400 - 306) / 2 - asideFor(400, 306, 520, 12)).toBe(12);
});

test("a pinch reaches the editor as the turn that zooms as far", () => {
  const zoomed = (factor: number) => 1 - pinchTurn(factor, 10, 20).deltaY / 200;
  expect(zoomed(1.25)).toBeCloseTo(1.25);
  expect(zoomed(0.8)).toBeCloseTo(0.8);
  expect(pinchTurn(1.25, 10, 20)).toMatchObject({ clientX: 10, clientY: 20, ctrlKey: true });
});
