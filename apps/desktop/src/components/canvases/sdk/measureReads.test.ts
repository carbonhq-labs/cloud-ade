// @vitest-environment happy-dom
import { applyAttrs, attrs, bind } from "@ui-sdk/core/renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newLayer, type Document, type Layer } from "../document";
import { canvasEditor, handles } from "./primitive";

// happy-dom lays nothing out, so the board's geometry is modelled here from each layer's inline
// style, and every read the editor makes of it is counted. Canvas units equal screen pixels: zoom 1.

type Box = { x: number; y: number; w: number; h: number };
const reads = { count: 0 };
const boxes = new Map<HTMLElement, Box>();

/** The box a layer shows now: its committed box with the drag drafts on top, as the board's CSS does. */
function shown(el: HTMLElement): Box {
  const base = boxes.get(el)!;
  const v = (name: string, fallback: number) => {
    const raw = el.style.getPropertyValue(name);
    return raw ? parseFloat(raw) : fallback;
  };
  return {
    x: v("--resize-x", base.x) + v("--move-x", 0),
    y: v("--resize-y", base.y) + v("--move-y", 0),
    w: v("--resize-width", base.w),
    h: v("--resize-height", base.h),
  };
}

function counted(el: HTMLElement, read: () => DOMRect, size: () => { w: number; h: number }) {
  el.getBoundingClientRect = () => (reads.count++, read());
  for (const [prop, pick] of [["offsetWidth", "w"], ["offsetHeight", "h"]] as const)
    Object.defineProperty(el, prop, { configurable: true, get: () => (reads.count++, size()[pick]) });
}

const domRect = (b: Box) => ({ x: b.x, y: b.y, left: b.x, top: b.y, width: b.w, height: b.h, right: b.x + b.w, bottom: b.y + b.h, toJSON: () => ({}) }) as DOMRect;

// One observer the test fires by hand: happy-dom's never reports.
let observers: { callback: ResizeObserverCallback; targets: Set<Element> }[] = [];
class FakeResizeObserver {
  entry: { callback: ResizeObserverCallback; targets: Set<Element> };
  constructor(callback: ResizeObserverCallback) {
    this.entry = { callback, targets: new Set() };
    observers.push(this.entry);
  }
  observe(el: Element) { this.entry.targets.add(el); }
  unobserve(el: Element) { this.entry.targets.delete(el); }
  disconnect() { this.entry.targets.clear(); }
}
const report = (els: Element[]) => {
  for (const o of observers) {
    const hit = els.filter((el) => o.targets.has(el));
    if (hit.length) o.callback(hit.map((target) => ({ target }) as ResizeObserverEntry), o as unknown as ResizeObserver);
  }
};

const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
const pointer = (type: string, x: number, y: number, buttons = 1) =>
  new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: type === "pointermove" ? -1 : 0, buttons, pointerId: 1, pointerType: "mouse", isPrimary: true });

type Board = ReturnType<typeof draw>;
let board: Board | undefined;

/**
 * Draws a page of `count` frames in a row, with every frame's name, the selection box with its
 * handles, and the hover outline. `sizesItself` keeps the observer on every frame, as on frames that hug.
 */
function draw(count: number, sizesItself = false) {
  const layers: Layer[] = Array.from({ length: count }, (_, i) => ({ ...newLayer("Frame", "p", null, i * 400, 100), name: `F${i}` }));
  const doc: Document = { version: 1, pages: [{ id: "p", name: "Page", background: "#fff" }], tokens: [], elements: layers };
  const instance = canvasEditor({ id: "board", document: doc });
  const api = instance.api;
  const unbinds: (() => void)[] = [];
  const make = (slot: string, parent: HTMLElement, props: Record<string, unknown> = {}) => {
    const part = instance.part(slot as never, props as never);
    const el = document.createElement("div");
    parent.append(el);
    applyAttrs(el, attrs(part));
    return { el, part };
  };
  const later: { el: HTMLElement; part: unknown }[] = [];
  const root = make("root", document.body);
  const boardPart = make("board", root.el);
  const world = make("world", boardPart.el);
  counted(world.el, () => domRect({ x: 0, y: 0, w: 0, h: 0 }), () => ({ w: 0, h: 0 }));
  const overlays = make("overlays", boardPart.el);
  for (const { el, part } of [root, boardPart, world, overlays]) unbinds.push(bind(part as never, el) as () => void);
  const els = new Map<string, HTMLElement>();
  for (const l of layers) {
    const el = document.createElement("div");
    el.setAttribute("data-layer", l.id);
    boxes.set(el, { x: l.x, y: l.y, w: 375, h: 300 });
    counted(el, () => domRect(shown(el)), () => shown(el));
    world.el.append(el);
    els.set(l.id, el);
    unbinds.push(api.attach(el, l.id, sizesItself));
  }
  const names = new Map<string, HTMLElement>();
  for (const l of layers) {
    const p = make("frameName", overlays.el, { value: l.id });
    names.set(l.id, p.el);
    later.push(p);
  }
  const selection = make("selection", overlays.el);
  later.push(selection);
  for (const h of handles) later.push(make("handle", selection.el, { value: h }));
  const hover = make("hover", overlays.el);
  later.push(hover);
  for (const { el, part } of later) unbinds.push(bind(part as never, el) as () => void);
  // The layers' first size reports, as the observer gives them once they are drawn.
  report([...els.values()]);
  api.relayout();
  return {
    api,
    instance,
    layers,
    els,
    names,
    selection: selection.el,
    destroy() {
      for (const u of unbinds.reverse()) u();
      instance.destroy();
      document.body.replaceChildren();
    },
  };
}

/** An overlay's box as written, in canvas units. */
const written = (el: HTMLElement) =>
  el.style.display === "none" ? undefined : { x: parseFloat(el.style.left), y: parseFloat(el.style.top), w: parseFloat(el.style.width), h: parseFloat(el.style.height) };

/** Every name and the selection sit on the box their layer shows. */
function expectInPlace(b: Board, selected?: string) {
  for (const l of b.layers) expect(written(b.names.get(l.id)!), l.name).toEqual(shown(b.els.get(l.id)!));
  if (selected) expect(written(b.selection)).toEqual(shown(b.els.get(selected)!));
}

/** Drags a layer by `steps` moves of 7px across and 3px down, counting the reads each frame makes. */
async function drag(el: HTMLElement, steps: number) {
  const start = { x: 10, y: 10 };
  el.dispatchEvent(pointer("pointerdown", start.x, start.y));
  await frame();
  const perFrame: number[] = [];
  for (let i = 1; i <= steps; i++) {
    reads.count = 0;
    document.dispatchEvent(pointer("pointermove", start.x + i * 7, start.y + i * 3));
    await frame();
    perFrame.push(reads.count);
  }
  return {
    perFrame,
    async drop() {
      document.dispatchEvent(pointer("pointerup", start.x + steps * 7, start.y + steps * 3, 0));
      await frame();
    },
  };
}

beforeEach(() => {
  observers = [];
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
});

afterEach(() => {
  board?.destroy();
  board = undefined;
  boxes.clear();
  vi.unstubAllGlobals();
});

it("measures only the dragged frame on each step, however many names the page draws", async () => {
  board = draw(40);
  const key = board.layers[3].id;
  const run = await drag(board.els.get(key)!, 12);
  const [first, ...rest] = run.perFrame;
  // The first step also reads every other layer once, as snap targets for the whole drag.
  expect(first).toBeLessThanOrEqual(board.layers.length + 16);
  // Then only the dragged frame's box and size, and the world once, shared by its name and the selection.
  expect(Math.max(...rest)).toBe(4);
  expectInPlace(board, key);
  await run.drop();
  board.api.relayout();
  expectInPlace(board, key);
});

it("keeps every name and the selection on its layer through a drag", async () => {
  board = draw(6);
  const key = board.layers[1].id;
  const run = await drag(board.els.get(key)!, 5);
  expect(written(board.names.get(key)!)).toEqual({ x: 435, y: 115, w: 375, h: 300 });
  expectInPlace(board, key);
  await run.drop();
});

it("measures only the resized frame on each step, and again only it when its size is reported", async () => {
  board = draw(40, true);
  const key = board.layers[2].id;
  const el = board.els.get(key)!;
  el.dispatchEvent(pointer("pointerdown", 10, 10));
  document.dispatchEvent(pointer("pointerup", 10, 10, 0));
  await frame();
  const handle = board.selection.querySelector<HTMLElement>('[data-resize-handle="se"]')!;
  handle.dispatchEvent(pointer("pointerdown", 1175, 400));
  await frame();
  const perFrame: number[] = [];
  for (let i = 1; i <= 10; i++) {
    reads.count = 0;
    document.dispatchEvent(pointer("pointermove", 1175 + i * 6, 400 + i * 4));
    await frame();
    // The layer took its new size: the observer reports it, as WebKit does once per frame.
    report([el]);
    perFrame.push(reads.count);
  }
  const [first, ...rest] = perFrame;
  expect(first).toBeLessThanOrEqual(board.layers.length + 24);
  // The draft's pass, then the observer's report and the pass it asks for: the resized frame each time.
  expect(Math.max(...rest)).toBeLessThanOrEqual(10);
  expectInPlace(board, key);
  document.dispatchEvent(pointer("pointerup", 1235, 440, 0));
  await frame();
});

it("measures every name again after the board draws, and none on a pan", async () => {
  board = draw(20);
  reads.count = 0;
  board.api.viewport.setViewport({ x: 30, y: 10, zoom: 1 });
  expect(reads.count).toBe(0);
  board.api.relayout();
  expect(reads.count).toBeGreaterThanOrEqual(20);
  expectInPlace(board);
});

it("measures only the name a size report lands under", async () => {
  board = draw(30, true);
  const key = board.layers[5].id;
  const el = board.els.get(key)!;
  boxes.set(el, { ...boxes.get(el)!, w: 410, h: 320 });
  reads.count = 0;
  report([el]);
  // The report's own size read, then the world and that frame alone.
  expect(reads.count).toBeLessThanOrEqual(6);
  expectInPlace(board);
});
