// The canvas benchmark's driver (#839): plays pan, pinch, drag, resize and hover on the open
// canvas board with synthetic input, one event per frame, and times every frame.
//
// Each frame is split the way the main thread spends it, read from the page itself:
//   input  — the event's own handlers, dispatched as a task between frames as real input is
//   raf    — animation-frame callbacks, the app's included (the ui-sdk drag flushes there)
//   layout — style recalc and layout still pending after them, forced in a late callback
//   rest   — what the rendering update does after that: observers, paint, the layer commit
// `interval` is the time between frames as rAF saw it, which is what the reader sees.
// Synthetic events skip WebKit's hit testing and event delivery, so `input` is a floor; a native
// profile (scripts/canvas-bench/profile.mjs) is what covers the rest.
import { commitReport, resetCommits } from "./reactCommits";

export type Scenario = "idle" | "pan" | "pinch" | "drag" | "resize" | "hover" | "drop";
export const scenarios: Scenario[] = ["idle", "pan", "pinch", "drag", "resize", "hover", "drop"];

type Sample = { interval: number; input: number; raf: number; layout: number; rest: number };
type Driver = { setup?: () => Promise<void> | void; step: (i: number, n: number) => void; teardown?: () => Promise<void> | void };

const BUDGET = 1000 / 120;
const frame = () => new Promise<number>((r) => requestAnimationFrame(r));
const frames = async (n: number) => {
  for (let i = 0; i < n; i++) await frame();
};

export function board(): HTMLElement {
  const all = [...document.querySelectorAll<HTMLElement>(".cs-board")].filter((b) => b.getClientRects().length);
  if (!all.length) throw Error("No canvas board on screen.");
  return all[0];
}

function center(el: Element) {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

/** The top-level frame drawn nearest the board's centre, so a drag stays on screen. */
function target(b: HTMLElement): HTMLElement {
  const c = center(b);
  const layers = [...b.querySelectorAll<HTMLElement>(".cs-layers > [data-layer]")];
  const frames = layers.filter((l) => l.dataset.kind === "Frame");
  const pick = (frames.length ? frames : layers)
    .map((l) => ({ l, d: Math.hypot(center(l).x - c.x, center(l).y - c.y) }))
    .sort((a, z) => a.d - z.d)[0];
  if (!pick) throw Error("No layer on the board.");
  return pick.l;
}

function pointer(type: string, el: EventTarget, x: number, y: number, buttons: number) {
  el.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: x,
      clientY: y,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
      button: type === "pointermove" ? -1 : 0,
      buttons,
    }),
  );
}

function wheel(b: HTMLElement, x: number, y: number, dx: number, dy: number, ctrlKey = false) {
  b.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: x, clientY: y, deltaX: dx, deltaY: dy, deltaMode: 0, ctrlKey }));
}

/** Selects a layer with a click, and waits for its resize handles to mount. */
async function select(b: HTMLElement, el: HTMLElement) {
  const c = center(el);
  pointer("pointerdown", el, c.x, c.y, 1);
  pointer("pointerup", el, c.x, c.y, 0);
  for (let i = 0; i < 60 && !b.querySelector(".cs-handle"); i++) await frame();
}

async function deselect(b: HTMLElement) {
  b.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await frames(5);
}

let note = "";

/**
 * Bench-only experiments, applied for one run and taken off after it, each testing one cause:
 * `promote` gives the dragged or resized layer its own compositing layer, `no-images` paints no image
 * fills, `flat` drops the one compositing layer every layer shares.
 */
export type Variant = "base" | "promote" | "no-images" | "flat";
let variant: Variant = "base";
const variantCss: Partial<Record<Variant, string>> = {
  "no-images": ".cs-layers [data-layer] { background-image: none !important; } .cs-layers img { visibility: hidden !important; }",
  flat: ".cs-layers { will-change: auto !important; }",
};
const promote = (l: HTMLElement, on: boolean) => {
  if (variant === "promote") l.style.willChange = on ? "transform" : "";
};

function drivers(b: HTMLElement): Record<Scenario, Driver> {
  const c = center(b);
  const box = b.getBoundingClientRect();
  // A closed loop, so the view or the layer ends where it started and runs stay alike.
  const loop = (i: number, n: number, r: number) => {
    const t = (2 * Math.PI * (i + 1)) / n;
    return { x: r * Math.sin(t), y: r * (1 - Math.cos(t)) };
  };
  let el: HTMLElement, layer: HTMLElement, start = { x: 0, y: 0 }, last: Element | null = null, before = "";
  // A quarter in, a drag or resize that took has moved its layer; a synthetic gesture can miss silently.
  const size = (l: HTMLElement) => {
    const r = l.getBoundingClientRect();
    return `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`;
  };
  const check = (i: number, n: number) => {
    if (i === 0) before = size(layer);
    if (i === Math.floor(n / 4)) note = before === size(layer) ? `did not take on ${layer.dataset.kind} ${before}` : `took: ${before} → ${size(layer)}`;
  };
  return {
    idle: { step: () => {} },
    // Two-finger scroll: ~12px per event, the size macOS sends at speed, in a circle.
    pan: { step: (i, n) => wheel(b, c.x, c.y, 12 * Math.cos((2 * Math.PI * i) / n), 12 * Math.sin((2 * Math.PI * i) / n)) },
    // Pinch arrives as Ctrl+wheel: zoom in for half the run, out for the other half.
    pinch: { step: (i, n) => wheel(b, c.x, c.y, 0, i < n / 2 ? -1.5 : 1.5, true) },
    drag: {
      setup: () => {
        el = layer = target(b);
        promote(layer, true);
        start = center(el);
        pointer("pointerdown", el, start.x, start.y, 1);
      },
      step: (i, n) => {
        check(i, n);
        const d = loop(i, n, 90);
        pointer("pointermove", el, start.x + d.x, start.y + d.y, 1);
      },
      teardown: async () => {
        pointer("pointerup", el, start.x, start.y, 0);
        promote(layer, false);
        await deselect(b);
      },
    },
    resize: {
      setup: async () => {
        layer = target(b);
        promote(layer, true);
        await select(b, layer);
        const handle = b.querySelector<HTMLElement>('.cs-handle[aria-label="Resize se"]');
        if (!handle) throw Error("No resize handle.");
        el = handle;
        start = center(handle);
        pointer("pointerdown", el, start.x, start.y, 1);
      },
      step: (i, n) => {
        check(i, n);
        const d = loop(i, n, 60);
        pointer("pointermove", el, start.x + d.x, start.y + d.y, 1);
      },
      teardown: async () => {
        pointer("pointerup", el, start.x, start.y, 0);
        promote(layer, false);
        await deselect(b);
      },
    },
    // The pointer sweeps the board in a zigzag; over and out fire only when the layer under it changes, as WebKit fires them.
    hover: {
      setup: () => {
        last = null;
      },
      step: (i, n) => {
        const t = i / n;
        const x = box.left + box.width * (0.05 + 0.9 * ((t * 3) % 1));
        const y = box.top + box.height * (0.15 + 0.7 * t);
        const at = document.elementFromPoint(x, y) ?? b;
        if (at !== last) {
          if (last) pointer("pointerout", last, x, y, 0);
          pointer("pointerover", at, x, y, 0);
          last = at;
        }
        pointer("pointermove", at, x, y, 0);
      },
      teardown: () => {
        if (last) pointer("pointerout", last, 0, 0, 0);
        b.dispatchEvent(new PointerEvent("pointerleave", { pointerId: 1, pointerType: "mouse" }));
      },
    },
    // A short drag that lands 40px away, timed through the drop and its save, then put back unmeasured.
    drop: {
      setup: () => {
        el = target(b);
        start = center(el);
        pointer("pointerdown", el, start.x, start.y, 1);
      },
      step: (i) => {
        if (i < 10) pointer("pointermove", el, start.x + 4 * (i + 1), start.y + 4 * (i + 1), 1);
        else if (i === 10) pointer("pointerup", el, start.x + 40, start.y + 40, 0);
      },
      teardown: async () => {
        await frames(30);
        const back = center(el);
        pointer("pointerdown", el, back.x, back.y, 1);
        for (let i = 1; i <= 10; i++) {
          pointer("pointermove", el, back.x - 4 * i, back.y - 4 * i, 1);
          await frame();
        }
        pointer("pointerup", el, back.x - 40, back.y - 40, 0);
        await deselect(b);
      },
    },
  };
}

const quantile = (xs: number[], q: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};
const r1 = (n: number) => Math.round(n * 10) / 10;

/** Counts layout reads, so a frame's forced layouts show up as a number next to its time. */
function countReads() {
  let reads = 0;
  const restore: (() => void)[] = [];
  const wrap = (proto: object, name: string) => {
    const desc = Object.getOwnPropertyDescriptor(proto, name)!;
    if (desc.value) {
      const fn = desc.value as (...a: unknown[]) => unknown;
      Object.defineProperty(proto, name, { ...desc, value: function (this: unknown, ...a: unknown[]) { reads++; return fn.apply(this, a); } });
    } else {
      const get = desc.get!;
      Object.defineProperty(proto, name, { ...desc, get: function (this: unknown) { reads++; return get.call(this); } });
    }
    restore.push(() => Object.defineProperty(proto, name, desc));
  };
  wrap(Element.prototype, "getBoundingClientRect");
  for (const p of ["offsetWidth", "offsetHeight", "offsetLeft", "offsetTop"]) wrap(HTMLElement.prototype, p);
  for (const p of ["clientWidth", "clientHeight"]) wrap(Element.prototype, p);
  return { reads: () => reads, stop: () => restore.forEach((f) => f()) };
}

export type Result = ReturnType<typeof summarize> & { scenario: Scenario; layers: number; drawn: number; zoom: string; visible: DocumentVisibilityState; focused: boolean; variant: Variant };

function summarize(samples: Sample[], extra: { mutations: number; reads: number }) {
  const n = samples.length;
  const busy = samples.map((s) => s.input + s.raf + s.layout + s.rest);
  const intervals = samples.map((s) => s.interval);
  const dropped = intervals.reduce((sum, i) => sum + Math.max(0, Math.round(i / BUDGET) - 1), 0);
  const mean = (k: keyof Sample) => r1(samples.reduce((s, x) => s + x[k], 0) / Math.max(1, n));
  return {
    frames: n,
    fps: r1((1000 * n) / Math.max(1, intervals.reduce((a, b) => a + b, 0))),
    interval: { p50: r1(quantile(intervals, 0.5)), p95: r1(quantile(intervals, 0.95)), max: r1(Math.max(...intervals)) },
    busy: { p50: r1(quantile(busy, 0.5)), p95: r1(quantile(busy, 0.95)), max: r1(Math.max(...busy)) },
    // Frames a 120 Hz display skipped: an interval of k budgets hides k − 1 of them.
    dropped,
    droppedPct: r1((100 * dropped) / Math.max(1, n + dropped)),
    // Frames whose own work would miss 8.3 ms even with no frame-rate cap.
    overBudget: busy.filter((b) => b > BUDGET).length,
    split: { input: mean("input"), raf: mean("raf"), layout: mean("layout"), rest: mean("rest") },
    splitP95: {
      input: r1(quantile(samples.map((s) => s.input), 0.95)),
      raf: r1(quantile(samples.map((s) => s.raf), 0.95)),
      layout: r1(quantile(samples.map((s) => s.layout), 0.95)),
      rest: r1(quantile(samples.map((s) => s.rest), 0.95)),
    },
    mutationsPerFrame: r1(extra.mutations / Math.max(1, n)),
    layoutReadsPerFrame: r1(extra.reads / Math.max(1, n)),
    react: commitReport(),
    note,
  };
}

/** Runs one scenario for `count` frames on the board on screen and returns its numbers. */
export async function run(scenario: Scenario, count = 240, as: Variant = "base"): Promise<Result> {
  const b = board();
  note = "";
  variant = as;
  const style = document.createElement("style");
  style.textContent = variantCss[as] ?? "";
  document.head.append(style);
  if (style.textContent) await frames(10);
  const driver = drivers(b)[scenario];
  await driver.setup?.();
  await frames(10);
  resetCommits();
  let mutations = 0;
  const observer = new MutationObserver((list) => void (mutations += list.length));
  observer.observe(b.closest(".ce-editor") ?? b, { subtree: true, attributes: true, childList: true, characterData: true });
  const reads = countReads();
  const samples: Sample[] = [];
  await new Promise<void>((resolve) => {
    const channel = new MessageChannel();
    let i = 0, last = 0, interval = 0, tRaf = 0, tLate = 0, tLaid = 0, input = 0, started = false;
    const onRaf = (now: number) => {
      interval = last ? now - last : 0;
      last = now;
      tRaf = performance.now();
    };
    const onLate = () => {
      tLate = performance.now();
      void document.documentElement.getBoundingClientRect();
      tLaid = performance.now();
      channel.port2.postMessage(0);
    };
    // After the rendering update: record the frame just drawn, then send the next frame's input.
    channel.port1.onmessage = () => {
      const after = performance.now();
      if (started && interval) samples.push({ interval, input, raf: tLate - tRaf, layout: tLaid - tLate, rest: after - tLaid });
      started = true;
      if (i >= count) return resolve();
      requestAnimationFrame(onRaf);
      const t0 = performance.now();
      driver.step(i++, count);
      input = performance.now() - t0;
      requestAnimationFrame(onLate);
    };
    requestAnimationFrame(() => channel.port2.postMessage(0));
  });
  reads.stop();
  observer.disconnect();
  // Less the one read per frame the late callback makes to force layout.
  const extra = { mutations, reads: reads.reads() - (count + 1) };
  await driver.teardown?.();
  style.remove();
  variant = "base";
  await frames(20);
  return {
    scenario,
    layers: b.querySelectorAll("[data-layer]").length,
    drawn: b.querySelectorAll(".cs-layers > [data-layer]").length,
    zoom: b.closest(".ce-editor")?.querySelector(".cs-zoom")?.getAttribute("data-zoom") ?? "",
    // A hidden or unfocused window can be throttled, which would make the numbers meaningless.
    visible: document.visibilityState,
    focused: document.hasFocus(),
    variant: as,
    ...summarize(samples, extra),
  };
}

/** rAF cadence with nothing happening: what the webview's frame-rate cap allows. */
export async function cadence(ms = 2000) {
  const t: number[] = [];
  const end = performance.now() + ms;
  while (performance.now() < end) t.push(await frame());
  const d = t.slice(1).map((x, i) => x - t[i]);
  return { fps: r1((1000 * d.length) / (t.at(-1)! - t[0])), p50: r1(quantile(d, 0.5)), p95: r1(quantile(d, 0.95)) };
}
