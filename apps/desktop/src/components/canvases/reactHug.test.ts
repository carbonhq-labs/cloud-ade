// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { createHug, watchHug } from "./reactHug";

afterEach(() => vi.unstubAllGlobals());

/** Lands each request in the frame's own size until the asking stops, as the board does. */
function settle(hug: ReturnType<typeof createHug>, content: (viewport: number) => number, viewport: number) {
  for (let step = 0; step < 20; step++) {
    const asked = hug(content(viewport), viewport);
    if (asked === viewport) return viewport;
    viewport = asked;
  }
  return Infinity;
}

it("takes the content's size and follows it", () => {
  const hug = createHug();
  expect(settle(hug, () => 54, 0)).toBe(54);
  expect(settle(hug, () => 90, 54)).toBe(90);
  expect(settle(hug, () => 20, 90)).toBe(20);
});

it("takes styles that arrive as the first size lands", () => {
  const hug = createHug();
  expect(hug(32, 0)).toBe(32);
  expect(settle(hug, () => 54, 32)).toBe(54);
});

it("stops a component sized by the viewport from growing for ever", () => {
  expect(settle(createHug(), (viewport) => viewport + 16, 0)).toBe(16);
  expect(settle(createHug(), (viewport) => viewport * 1.5 + 10, 0)).toBe(10);
});

/**
 * A hugging frame as the browser runs it: the observer speaks only when the content changes size,
 * the frame takes each size asked for, and `resize` comes before the observer.
 */
function hugFrame(height: (viewport: number) => number) {
  let observed = () => {},
    viewport = 0,
    seen = 0,
    wanted = 0;
  const taken: number[] = [];
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { observed = callback; }
    observe() {}
  });
  vi.stubGlobal("innerHeight", 0);
  const root = document.createElement("div");
  root.getBoundingClientRect = () => ({ width: 100, height: height(viewport) }) as DOMRect;
  watchHug(root, (size) => { wanted = size.height; });
  const look = () => {
    if (height(viewport) === seen) return;
    seen = height(viewport);
    observed();
  };
  return {
    taken,
    render() {
      look();
      for (let i = 0; i < 20 && wanted !== viewport; i++) {
        vi.stubGlobal("innerHeight", (viewport = wanted));
        taken.push(viewport);
        dispatchEvent(new Event("resize"));
        look();
      }
    },
  };
}

it("follows a list that gains a row at a time", () => {
  let rows = 2;
  const frame = hugFrame(() => rows * 40);
  frame.render();
  for (; rows < 7; ) {
    rows++;
    frame.render();
  }
  expect(frame.taken).toEqual([80, 120, 160, 200, 240, 280]);
});

it("still stops a viewport-sized component in a frame that measures twice", () => {
  const frame = hugFrame((viewport) => viewport + 16);
  frame.render();
  expect(frame.taken).toEqual([16, 32, 16]);
});
