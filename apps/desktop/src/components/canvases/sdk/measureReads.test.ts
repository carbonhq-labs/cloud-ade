// @vitest-environment happy-dom
import { applyAttrs, attrs, bind } from "@ui-sdk/core/renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newLayer, type Document, type Layer } from "../document";
import { canvasEditor, handles } from "./primitive";
import { MAX_LIFTED } from "./liftedDrafts";

// happy-dom lays nothing out, so the board's geometry is modelled here: each layer's box from its
// inline style and drag drafts, placed on screen by the world's transform. Every read the editor
// makes of it is counted, and the world's own reads apart.

type Box = { x: number; y: number; w: number; h: number };
const reads = { count: 0, world: 0 };
const boxes = new Map<HTMLElement, Box>();
let worldEl: HTMLElement | undefined;
let overlaysEl: HTMLElement | undefined;

/** The world's pan and zoom as its style says now. */
function worldAt(el: HTMLElement) {
  const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/.exec(el.style.transform);
  return m ? { x: +m[1], y: +m[2], z: +m[3] } : { x: 0, y: 0, z: 1 };
}

/** The box a layer shows now, in canvas units: its committed box with the drag drafts on top, as the board's CSS does. */
function shown(el: HTMLElement): Box {
  const base = boxes.get(el)!;
  const v = (name: string, fallback: number) => {
    const raw = el.style.getPropertyValue(name);
    return raw ? parseFloat(raw) : fallback;
  };
  // A drag rides on `translate`; a resize's new corner on `translate` when lifted, else on `left`/`top`.
  const [dx = 0, dy = 0] = el.style.getPropertyValue("translate").split(/\s+/).filter(Boolean).map(parseFloat);
  return {
    x: v("--resize-x", base.x) + dx,
    y: v("--resize-y", base.y) + dy,
    w: v("--resize-width", base.w),
    h: v("--resize-height", base.h),
  };
}

const domRect = (b: Box) => ({ x: b.x, y: b.y, left: b.x, top: b.y, width: b.w, height: b.h, right: b.x + b.w, bottom: b.y + b.h, toJSON: () => ({}) }) as DOMRect;

/** A layer's box on screen. */
function onScreen(el: HTMLElement) {
  const t = worldAt(worldEl!),
    b = shown(el);
  return domRect({ x: t.x + b.x * t.z, y: t.y + b.y * t.z, w: b.w * t.z, h: b.h * t.z });
}

function counted(el: HTMLElement, read: () => DOMRect, size: () => { w: number; h: number }) {
  el.getBoundingClientRect = () => (reads.count++, read());
  for (const [prop, pick] of [["offsetWidth", "w"], ["offsetHeight", "h"]] as const)
    Object.defineProperty(el, prop, { configurable: true, get: () => (reads.count++, size()[pick]) });
}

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
const why = { reason: "imperative" } as never;

type Board = ReturnType<typeof draw>;
let board: Board | undefined;

/**
 * Draws a page of `count` frames in a row: every frame's name, an outline for each of the first
 * three, the selection box with its handles, and the hover outline. `sizesItself` keeps the observer
 * on every frame, as on frames that hug. `worldLast` binds the world after the overlays, so a pan
 * reaches the overlays before the world takes its transform.
 */
function draw(count: number, { sizesItself = false, worldLast = false } = {}) {
  const layers: Layer[] = Array.from({ length: count }, (_, i) => ({ ...newLayer("Frame", "p", null, i * 400, 100), name: `F${i}` }));
  const doc: Document = { version: 1, pages: [{ id: "p", name: "Page", background: "#fff" }], tokens: [], elements: layers };
  const instance = canvasEditor({ id: "board", document: doc });
  const api = instance.api;
  const unbinds = new Map<unknown, () => void>();
  const make = (slot: string, parent: HTMLElement, props: Record<string, unknown> = {}) => {
    const part = instance.part(slot as never, props as never);
    const el = document.createElement("div");
    parent.append(el);
    applyAttrs(el, attrs(part));
    return { el, part };
  };
  const bindAll = (parts: { el: HTMLElement; part: unknown }[]) => {
    for (const { el, part } of parts) unbinds.set(el, bind(part as never, el) as () => void);
  };
  const root = make("root", document.body);
  const boardPart = make("board", root.el);
  const world = make("world", boardPart.el);
  worldEl = world.el;
  counted(world.el, () => {
    reads.world++;
    const t = worldAt(world.el);
    return domRect({ x: t.x, y: t.y, w: 0, h: 0 });
  }, () => ({ w: 0, h: 0 }));
  const overlays = make("overlays", boardPart.el);
  overlaysEl = overlays.el;
  bindAll(worldLast ? [root, boardPart, overlays] : [root, boardPart, world, overlays]);
  const els = new Map<string, HTMLElement>();
  const attach = (l: Layer) => unbinds.set(l.id, api.attach(els.get(l.id)!, l.id, sizesItself));
  for (const l of layers) {
    const el = document.createElement("div");
    el.setAttribute("data-layer", l.id);
    boxes.set(el, { x: l.x, y: l.y, w: 375, h: 300 });
    counted(el, () => onScreen(el), () => shown(el));
    world.el.append(el);
    els.set(l.id, el);
    attach(l);
  }
  const names = new Map<string, HTMLElement>();
  const later: { el: HTMLElement; part: unknown }[] = [];
  const nameFor = (l: Layer) => {
    const p = make("frameName", overlays.el, { value: l.id });
    names.set(l.id, p.el);
    return p;
  };
  for (const l of layers) later.push(nameFor(l));
  const outlines = new Map<string, HTMLElement>();
  for (const l of layers.slice(0, 3)) {
    const p = make("outline", overlays.el, { value: l.id });
    outlines.set(l.id, p.el);
    later.push(p);
  }
  const selection = make("selection", overlays.el);
  later.push(selection);
  for (const h of handles) later.push(make("handle", selection.el, { value: h }));
  const hover = make("hover", overlays.el);
  later.push(hover);
  bindAll(later);
  if (worldLast) bindAll([world]);
  // The layers' first size reports, as the observer gives them once they are drawn.
  report([...els.values()]);
  api.relayout();
  return {
    api,
    instance,
    layers,
    doc,
    els,
    names,
    outlines,
    selection: selection.el,
    hover: hover.el,
    /** Takes a frame and its name off the board, as culling does; `nameOnly` leaves the frame drawn. */
    cull(l: Layer, nameOnly = false) {
      if (!nameOnly) unbinds.get(l.id)!();
      unbinds.get(names.get(l.id))!();
      names.get(l.id)!.remove();
      names.delete(l.id);
    },
    /** Draws a culled frame again: its layer unless it stayed, then its name. */
    redraw(l: Layer, nameOnly = false) {
      if (!nameOnly) attach(l);
      bindAll([nameFor(l)]);
    },
    destroy() {
      for (const u of [...unbinds.values()].reverse()) u();
      instance.destroy();
      document.body.replaceChildren();
    },
  };
}

/** An overlay's box as written, in canvas units. */
const written = (el: HTMLElement) =>
  el.style.display === "none" ? undefined : { x: parseFloat(el.style.left), y: parseFloat(el.style.top), w: parseFloat(el.style.width), h: parseFloat(el.style.height) };

const rounded = (b: Box): Box => ({ x: round(b.x), y: round(b.y), w: round(b.w), h: round(b.h) });
const round = (n: number) => Math.round(n * 100) / 100;
function near(a: Box, b: Box, within: number, what: string) {
  for (const k of ["x", "y", "w", "h"] as const) expect(Math.abs(a[k] - b[k]), `${what} ${k}: ${a[k]} against ${b[k]}`).toBeLessThanOrEqual(within + 1e-9);
}

/** An overlay's box on screen: its box as written, placed by the overlays' own transform. */
function overlayOnScreen(el: HTMLElement) {
  const box = written(el);
  if (!box) return;
  const t = worldAt(overlaysEl!);
  return { x: t.x + box.x * t.z, y: t.y + box.y * t.z, w: box.w * t.z, h: box.h * t.z };
}
const screenBox = (el: HTMLElement) => {
  const r = onScreen(el);
  return { x: r.x, y: r.y, w: r.width, h: r.height };
};

/**
 * Every name, outline, the selection and the hover sit on the box their layer shows, in canvas units
 * and on screen once the overlays' transform places them. Reads through `shown` and the transforms,
 * never the counted element reads.
 */
function expectInPlace(b: Board, step = "") {
  const { selected, hovered, moving, resizing, lasso } = b.instance.get();
  const zoom = worldAt(overlaysEl!).z;
  const at = (what: string, overlay: HTMLElement, key: string | undefined) => {
    const layer = key === undefined ? undefined : b.els.get(key)!;
    // Overlays write their boxes rounded to a hundredth of a pixel.
    expect(written(overlay), `${step} ${what}`).toEqual(layer && rounded(shown(layer)));
    if (layer) near(overlayOnScreen(overlay)!, screenBox(layer), 0.005 * zoom, `${step} ${what} on screen`);
  };
  for (const [key, name] of b.names) at(`name ${key}`, name, key);
  for (const [key, outline] of b.outlines) at(`outline ${key}`, outline, selected.length > 1 ? key : undefined);
  if (selected.length === 1) at("selection", b.selection, selected[0]);
  at("hover", b.hover, hovered && !selected.includes(hovered) && !moving && !resizing && !lasso ? hovered : undefined);
}

const hoverOver = (b: Board, key: string | null) => b.api.setHovered(key);

/** Presses a layer and lets go, which selects it. */
async function pick(b: Board, key: string) {
  b.els.get(key)!.dispatchEvent(pointer("pointerdown", 10, 10));
  document.dispatchEvent(pointer("pointerup", 10, 10, 0));
  await frame();
}

/** Drags a layer by `steps` moves of 7px across and 3px down, counting the reads each frame makes and checking every overlay after each. */
async function drag(b: Board, key: string, steps: number, between?: (step: number) => void) {
  const start = { x: 10, y: 10 };
  b.els.get(key)!.dispatchEvent(pointer("pointerdown", start.x, start.y));
  await frame();
  const perFrame: number[] = [];
  for (let i = 1; i <= steps; i++) {
    between?.(i);
    reads.count = 0;
    document.dispatchEvent(pointer("pointermove", start.x + i * 7, start.y + i * 3));
    await frame();
    perFrame.push(reads.count);
    expectInPlace(b, `step ${i}`);
  }
  return {
    perFrame,
    async drop() {
      document.dispatchEvent(pointer("pointerup", start.x + steps * 7, start.y + steps * 3, 0));
      await frame();
    },
  };
}

/** Drags a selected frame's south-east handle by `steps` moves, checking every overlay after each. */
async function resize(b: Board, steps: number, after?: () => void) {
  const handle = b.selection.querySelector<HTMLElement>('[data-resize-handle="se"]')!;
  handle.dispatchEvent(pointer("pointerdown", 1175, 400));
  await frame();
  const perFrame: number[] = [];
  for (let i = 1; i <= steps; i++) {
    reads.count = 0;
    document.dispatchEvent(pointer("pointermove", 1175 + i * 6, 400 + i * 4));
    await frame();
    after?.();
    perFrame.push(reads.count);
    expectInPlace(b, `step ${i}`);
  }
  document.dispatchEvent(pointer("pointerup", 1175 + steps * 6, 400 + steps * 4, 0));
  await frame();
  return perFrame;
}

beforeEach(() => {
  observers = [];
  reads.count = reads.world = 0;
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
  const run = await drag(board, board.layers[3].id, 12);
  const [first, ...rest] = run.perFrame;
  // The first step also reads every other layer once, as snap targets for the whole drag.
  expect(first).toBeLessThanOrEqual(board.layers.length + 16);
  // Then only the dragged frame's box and size, and the world once, shared by its name and the selection.
  expect(Math.max(...rest)).toBe(4);
  await run.drop();
  board.api.relayout();
  expectInPlace(board, "dropped");
});

it("keeps every overlay on its layer through a zoom and a pan in the middle of a drag", async () => {
  board = draw(6);
  board.api.viewport.setViewport({ x: 30, y: 10, zoom: 2 });
  expectInPlace(board, "zoomed");
  const key = board.layers[1].id;
  const run = await drag(board, key, 6, (step) => {
    if (step === 4) board!.api.viewport.setViewport({ x: -50, y: 40, zoom: 0.5 });
  });
  await run.drop();
});

it("measures only the resized frame on each step, and again only it when its size is reported", async () => {
  board = draw(40, { sizesItself: true });
  const key = board.layers[2].id;
  await pick(board, key);
  // The layer took its new size: the observer reports it, as WebKit does once per frame.
  const [first, ...rest] = await resize(board, 10, () => report([board!.els.get(key)!]));
  expect(first).toBeLessThanOrEqual(board.layers.length + 24);
  // The draft's pass, then the observer's report and the pass it asks for: the resized frame each time.
  expect(Math.max(...rest)).toBeLessThanOrEqual(10);
});

it("keeps a fixed-size frame's name on it through a resize no size report follows", async () => {
  board = draw(6);
  await pick(board, board.layers[2].id);
  await resize(board, 4);
});

it("measures only the name a size report lands under", async () => {
  board = draw(30, { sizesItself: true });
  const el = board.els.get(board.layers[5].id)!;
  boxes.set(el, { ...boxes.get(el)!, w: 410, h: 320 });
  reads.count = 0;
  report([el]);
  // The report's own size read, then the world and that frame alone.
  expect(reads.count).toBeLessThanOrEqual(6);
  expectInPlace(board);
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

it("measures no name when a pick selects a frame", async () => {
  board = draw(20);
  reads.count = 0;
  board.api.selection.choose(board.layers[4].id, why);
  // Nothing: the frame's own name read its box when the board drew, and nothing has moved it since.
  expect(reads.count).toBe(0);
  expectInPlace(board);
});

it("puts a frame's name back on it after an undo, once the board draws", () => {
  board = draw(4);
  const layer = board.layers[2];
  const el = board.els.get(layer.id)!;
  const moved = { ...board.doc, elements: board.doc.elements.map((l) => (l.id === layer.id ? { ...l, x: l.x + 55, y: l.y - 20 } : l)) };
  board.instance.setOptions({ id: "board", document: moved } as never);
  boxes.set(el, { ...boxes.get(el)!, x: layer.x + 55, y: layer.y - 20 });
  board.api.relayout();
  expectInPlace(board, "edited");
  board.instance.setOptions({ id: "board", document: board.doc } as never);
  boxes.set(el, { ...boxes.get(el)!, x: layer.x, y: layer.y });
  board.api.relayout();
  expectInPlace(board, "undone");
});

it("reads the world once per lasso step for the overlays, outlines included", () => {
  board = draw(6);
  const keys = board.layers.slice(0, 3).map((l) => l.id);
  board.api.selection.choose(keys[0], why);
  for (const k of keys.slice(1)) board.api.selection.toggle(k, why);
  board.api.lassoFrom(pointer("pointerdown", 2000, 900), document.body);
  reads.world = 0;
  board.api.followLasso(pointer("pointermove", 2100, 950), false);
  // The lasso's own hit test alone: the outlines kept what they read when the selection grew.
  expect(reads.world).toBe(1);
  expectInPlace(board, "lasso");
  board.api.cancelLasso();
  reads.world = 0;
  board.api.viewport.setViewport({ x: 5, y: 0, zoom: 1 });
  expect(reads.world).toBe(0);
  expectInPlace(board, "panned");
});

it("shows a frame's name at once when the frame is drawn again in the same state", () => {
  board = draw(4);
  const layer = board.layers[1];
  board.api.selection.choose(layer.id, why);
  board.cull(layer);
  // A pan the selection measures for while its layer is off the board.
  board.api.viewport.setViewport({ x: 20, y: 0, zoom: 1 });
  board.redraw(layer);
  expect(written(board.names.get(layer.id)!)).toEqual(shown(board.els.get(layer.id)!));
  // The selection follows at the layer's first size report, which tells the overlays it arrived.
  report([board.els.get(layer.id)!]);
  expectInPlace(board, "reported");
});

it("places a name mounting after a pan the world has not taken yet against the world as it is", () => {
  board = draw(4, { worldLast: true });
  const layer = board.layers[3];
  board.api.selection.choose(board.layers[0].id, why);
  board.cull(layer, true);
  // The selection measures before the world takes the new transform; the name mounts after it has.
  board.api.viewport.setViewport({ x: 40, y: -20, zoom: 2 });
  board.redraw(layer, true);
  expectInPlace(board, "mounted");
});

/** Pans and zooms the board through `steps` camera moves, counting the reads each makes and checking every overlay after each. */
async function moveCamera(b: Board, steps: number) {
  const perStep: number[] = [];
  for (let i = 1; i <= steps; i++) {
    reads.count = reads.world = 0;
    const { x, y, zoom } = b.api.viewport.get();
    // Pans, pinches in and out, and jumps, as the wheel, a trackpad and a fit would.
    if (i % 3 === 0) b.api.viewport.zoomBy(i % 2 ? 1.25 : 0.7, { x: 300 + i * 11, y: 200 - i * 5 });
    else if (i % 5 === 0) b.api.viewport.setViewport({ x: -137.5 * i, y: 41.25 * i, zoom: 0.13 * i });
    else b.api.viewport.setViewport({ x: x - 23.5, y: y + 9.75, zoom });
    await frame();
    perStep.push(reads.count + reads.world);
    expectInPlace(b, `step ${i}`);
  }
  return perStep;
}

it("reads nothing on a pan or zoom step with a selection and a hover, and keeps every overlay on its layer", async () => {
  board = draw(30);
  board.api.selection.choose(board.layers[2].id, why);
  hoverOver(board, board.layers[4].id);
  expectInPlace(board, "picked");
  const perStep = await moveCamera(board, 24);
  expect(perStep).toEqual(perStep.map(() => 0));
});

it("reads nothing on a pan or zoom step with several layers selected and a hover", async () => {
  board = draw(30);
  const keys = board.layers.slice(0, 3).map((l) => l.id);
  board.api.selection.choose(keys[0], why);
  for (const k of keys.slice(1)) board.api.selection.toggle(k, why);
  hoverOver(board, board.layers[7].id);
  expectInPlace(board, "picked");
  const perStep = await moveCamera(board, 24);
  expect(perStep).toEqual(perStep.map(() => 0));
});

it("measures again after a pan once something can have moved a layer", async () => {
  board = draw(12, { sizesItself: true });
  const key = board.layers[3].id;
  board.api.selection.choose(key, why);
  hoverOver(board, board.layers[5].id);
  await moveCamera(board, 6);
  // Another frame hovered: its name read it when the board drew, so the hover reads nothing.
  reads.count = reads.world = 0;
  hoverOver(board, board.layers[6].id);
  expect(reads.count + reads.world).toBe(0);
  expectInPlace(board, "hovered");
  // The selected frame grows and the observer reports it.
  const el = board.els.get(key)!;
  boxes.set(el, { ...boxes.get(el)!, w: 420, h: 333 });
  report([el]);
  expectInPlace(board, "reported");
  await moveCamera(board, 4);
  // An edit that moves the frame, drawn by React.
  const moved = { ...board.doc, elements: board.doc.elements.map((l) => (l.id === key ? { ...l, x: l.x + 31, y: l.y + 17 } : l)) };
  board.instance.setOptions({ id: "board", document: moved } as never);
  boxes.set(el, { ...boxes.get(el)!, x: boxes.get(el)!.x + 31, y: boxes.get(el)!.y + 17 });
  board.api.relayout();
  expectInPlace(board, "edited");
  const perStep = await moveCamera(board, 6);
  expect(perStep).toEqual(perStep.map(() => 0));
});

it("keeps the dragged frame's overlays on it through a pan between drag steps", async () => {
  board = draw(8);
  const key = board.layers[2].id;
  hoverOver(board, board.layers[5].id);
  const run = await drag(board, key, 6, (step) => {
    if (step % 2 === 0) board!.api.viewport.setViewport({ x: step * -40, y: step * 15, zoom: 1 + step / 4 });
  });
  await run.drop();
  board.api.relayout();
  expectInPlace(board, "dropped");
});

it("measures again after the window resizes, which can move a layer sized in vw or vh", async () => {
  board = draw(6);
  const el = board.els.get(board.layers[2].id)!;
  board.api.selection.choose(board.layers[2].id, why);
  hoverOver(board, board.layers[4].id);
  // The window narrows and the layer's vw padding moves it; nothing observes it and nothing reports.
  boxes.set(el, { ...boxes.get(el)!, x: boxes.get(el)!.x + 24 });
  window.dispatchEvent(new Event("resize"));
  board.api.viewport.setViewport({ x: -40, y: 10, zoom: 1.5 });
  await frame();
  expectInPlace(board, "resized");
  // A burst of resizes in one frame measures once.
  let relayouts = 0;
  const off = board.instance.subscribe(() => relayouts++);
  for (let i = 0; i < 5; i++) window.dispatchEvent(new Event("resize"));
  await frame();
  off();
  expect(relayouts).toBe(1);
});

it("measures again when a new document comes in, with no relayout", () => {
  board = draw(6);
  const layer = board.layers[2];
  const el = board.els.get(layer.id)!;
  board.api.selection.choose(layer.id, why);
  hoverOver(board, board.layers[4].id);
  const moved = { ...board.doc, elements: board.doc.elements.map((l) => (l.id === layer.id ? { ...l, x: l.x + 30 } : l)) };
  boxes.set(el, { ...boxes.get(el)!, x: layer.x + 30 });
  board.instance.setOptions({ id: "board", document: moved } as never);
  board.api.viewport.setViewport({ x: 12, y: 0, zoom: 1 });
  expectInPlace(board, "new document");
});

it("reads a layer no overlay expected when asked for it, against the world as it is", () => {
  board = draw(8, { sizesItself: true });
  // A size report starts a new pass with only that frame's name in it.
  report([board.els.get(board.layers[0].id)!]);
  board.api.viewport.setViewport({ x: -60, y: 25, zoom: 1.75 });
  reads.count = reads.world = 0;
  const el = board.els.get(board.layers[5].id)!;
  const f = board.api.frameAt(board.instance.get(), board.layers[5].id);
  expect(f && { x: f.left, y: f.top, w: f.width, h: f.height }).toEqual(shown(el));
  // The world, then that layer's box and size.
  expect(reads.world).toBe(1);
  expect(reads.count).toBe(4);
});

it("reads every layer the overlays want behind one read of the world, before any of them writes", () => {
  board = draw(10);
  const keys = board.layers.slice(0, 3).map((l) => l.id);
  board.api.selection.choose(keys[0], why);
  for (const k of keys.slice(1)) board.api.selection.toggle(k, why);
  hoverOver(board, board.layers[6].id);
  reads.world = 0;
  board.api.relayout();
  // Ten names, three outlines and the hover: one look at the world for all of them.
  expect(reads.world).toBe(1);
  expectInPlace(board, "relayout");
});

it("measures again when something inside the world scrolls, once a frame", async () => {
  board = draw(6);
  const key = board.layers[2].id;
  const el = board.els.get(key)!;
  board.api.selection.choose(key, why);
  hoverOver(board, board.layers[4].id);
  board.api.edit(key);
  // The caret scrolls a clipped frame and its children move; nothing reports a size.
  boxes.set(el, { ...boxes.get(el)!, y: boxes.get(el)!.y - 30 });
  el.dispatchEvent(new Event("scroll"));
  board.api.viewport.setViewport({ x: -25, y: 14, zoom: 1.25 });
  await frame();
  expectInPlace(board, "scrolled");
  let relayouts = 0;
  const off = board.instance.subscribe(() => relayouts++);
  for (let i = 0; i < 5; i++) el.dispatchEvent(new Event("scroll"));
  await frame();
  off();
  expect(relayouts).toBe(1);
});

describe("lifting drafted layers", () => {
  const isLifted = (key: string) => board!.els.get(key)!.hasAttribute("data-lifted");
  const translateOf = (key: string) => board!.els.get(key)!.style.getPropertyValue("translate");

  it("lifts a dragged frame, and lowers it two frames after the drop", async () => {
    board = draw(4);
    const key = board.layers[1].id;
    const run = await drag(board, key, 3);
    expect(isLifted(key)).toBe(true);
    await run.drop();
    expect(isLifted(key)).toBe(true);
    await frame();
    expect(isLifted(key)).toBe(false);
  });

  it("marks every dragged layer drafted, past the lift cap too, and clears the mark on the drop", async () => {
    board = draw(30);
    const keys = board.layers.slice(0, MAX_LIFTED + 5).map((l) => l.id);
    const drafted = (key: string) => board!.els.get(key)!.hasAttribute("data-drafted");
    board.api.select(keys);
    const run = await drag(board, keys[0], 2);
    expect(keys.filter(isLifted)).toEqual([]);
    expect(keys.every(drafted)).toBe(true);
    expect(board.layers.slice(MAX_LIFTED + 5).some((l) => drafted(l.id))).toBe(false);
    await run.drop();
    expect(keys.some(drafted)).toBe(false);
  });

  it("lifts none of a drag of more layers than the cap, which still move", async () => {
    board = draw(30);
    const keys = board.layers.slice(0, MAX_LIFTED + 5).map((l) => l.id);
    board.api.select(keys);
    const run = await drag(board, keys[0], 2);
    expect(keys.filter(isLifted)).toEqual([]);
    // Snapping may round the offset, but every layer in the drag moves by the same one.
    expect(translateOf(keys[0])).not.toBe("");
    expect(new Set(keys.map(translateOf)).size).toBe(1);
    await run.drop();
  });

  it("lowers a dropped frame on its own frames while the next drag runs", async () => {
    board = draw(4);
    const [a, b] = [board.layers[0].id, board.layers[2].id];
    const run = await drag(board, a, 2);
    await run.drop();
    // The next drag starts inside the dropped frame's two frames, and steps every frame after.
    board.els.get(b)!.dispatchEvent(pointer("pointerdown", 10, 10));
    for (let i = 1; i <= 4; i++) {
      document.dispatchEvent(pointer("pointermove", 10 + i * 7, 10));
      await frame();
    }
    expect(isLifted(b)).toBe(true);
    expect(isLifted(a)).toBe(false);
    document.dispatchEvent(pointer("pointerup", 38, 10, 0));
  });

  it("lifts a resize only where its subtree keeps its stacking, and places an unlifted one with left and top", async () => {
    board = draw(4);
    const [plain, blended] = [board.layers[1].id, board.layers[2].id];
    const blend = { ...newLayer("Rectangle", "p", blended, 10, 10), style: { ...newLayer("Rectangle", "p", blended, 10, 10).style, mixBlendMode: "multiply" } };
    board.instance.setOptions({ id: "board", document: { ...board.doc, elements: [...board.doc.elements, blend] } } as never);
    const seen: { key: string; lifted: boolean; translate: string; x: string }[] = [];
    for (const key of [plain, blended]) {
      await pick(board, key);
      await resize(board, 2, () => seen.push({ key, lifted: isLifted(key), translate: translateOf(key), x: board!.els.get(key)!.style.getPropertyValue("--resize-x") }));
    }
    expect(seen.filter((s) => s.key === plain).every((s) => s.lifted && s.x === "")).toBe(true);
    expect(seen.filter((s) => s.key === blended).every((s) => !s.lifted && !s.translate && s.x !== "")).toBe(true);
  });

  it("keeps a lifted resize on its draft when the document moves the layer mid-resize", async () => {
    board = draw(4);
    const layer = board.layers[2];
    const el = board.els.get(layer.id)!;
    await pick(board, layer.id);
    const handle = board.selection.querySelector<HTMLElement>('[data-resize-handle="se"]')!;
    handle.dispatchEvent(pointer("pointerdown", 1175, 400));
    document.dispatchEvent(pointer("pointermove", 1187, 408));
    await frame();
    expect(isLifted(layer.id)).toBe(true);
    // An agent's edit moves the frame 50 right; React draws it there, and the draft's box stays put.
    const moved = { ...board.doc, elements: board.doc.elements.map((l) => (l.id === layer.id ? { ...l, x: l.x + 50 } : l)) };
    board.instance.setOptions({ id: "board", document: moved } as never);
    boxes.set(el, { ...boxes.get(el)!, x: layer.x + 50 });
    expect(translateOf(layer.id)).toBe("-50px 0px");
    expect(shown(el).x).toBe(board.instance.get().resizing!.box.x);
    document.dispatchEvent(pointer("pointerup", 1187, 408, 0));
  });

  it("rounds a lifted move again for a zoom taken mid-drag, with no pointer move", async () => {
    board = draw(4);
    board.api.viewport.setViewport({ x: 0, y: 0, zoom: 0.1 });
    const key = board.layers[1].id;
    board.els.get(key)!.dispatchEvent(pointer("pointerdown", 10, 10));
    document.dispatchEvent(pointer("pointermove", 10.7, 13.4));
    document.dispatchEvent(pointer("pointermove", 16.6, 13.4));
    await frame();
    board.api.viewport.setViewport({ x: 0, y: 0, zoom: 4 });
    const { dx, dy } = board.instance.get().moving!;
    const [tx, ty] = translateOf(key).split(" ").map(parseFloat);
    // Rounded at 10% it sat up to 5 canvas units off, 20 device pixels at 400%.
    expect(Math.abs(tx - dx) * 4).toBeLessThanOrEqual(0.5);
    expect(Math.abs(ty - dy) * 4).toBeLessThanOrEqual(0.5);
    document.dispatchEvent(pointer("pointerup", 16, 13, 0));
  });

  it("places a lifted resize's corner exactly, unrounded, so the anchored edge holds still", async () => {
    vi.stubGlobal("devicePixelRatio", 2);
    board = draw(4);
    board.api.viewport.setViewport({ x: 0, y: 0, zoom: 1.37 });
    const layer = board.layers[2];
    await pick(board, layer.id);
    const handle = board.selection.querySelector<HTMLElement>('[data-resize-handle="nw"]')!;
    handle.dispatchEvent(pointer("pointerdown", 400, 400));
    for (const [x, y] of [[412.3, 419.9], [425.1, 431.7], [431.3, 447.9]]) {
      document.dispatchEvent(pointer("pointermove", x, y));
      await frame();
      const { box } = board.instance.get().resizing!;
      expect(isLifted(layer.id)).toBe(true);
      expect(translateOf(layer.id)).toBe(`${box.x - layer.x}px ${box.y - layer.y}px`);
    }
    // The corner sat between device pixels at least once, so rounding it would have shown.
    const { box } = board.instance.get().resizing!;
    expect(Math.abs((box.x - layer.x) * 1.37 * 2 - Math.round((box.x - layer.x) * 1.37 * 2))).toBeGreaterThan(0.01);
    document.dispatchEvent(pointer("pointerup", 431, 447, 0));
  });

  it("moves a lifted layer by whole device pixels, at a fractional zoom on a 2x display", async () => {
    vi.stubGlobal("devicePixelRatio", 2);
    board = draw(4);
    const zoom = 1.37;
    board.api.viewport.setViewport({ x: 0, y: 0, zoom });
    const key = board.layers[1].id;
    board.els.get(key)!.dispatchEvent(pointer("pointerdown", 10, 10));
    for (const [x, y] of [[17.3, 12.2], [23.9, 15.55], [31.15, 19.4]]) {
      document.dispatchEvent(pointer("pointermove", x, y));
      await frame();
      const [dx, dy] = translateOf(key).split(" ").map(parseFloat);
      for (const d of [dx, dy]) expect(Math.abs(d * zoom * 2 - Math.round(d * zoom * 2))).toBeLessThan(1e-6);
    }
    document.dispatchEvent(pointer("pointerup", 31, 19, 0));
  });
});
