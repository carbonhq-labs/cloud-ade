import { expect, it } from "vitest";
import { createHug } from "./reactHug";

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
