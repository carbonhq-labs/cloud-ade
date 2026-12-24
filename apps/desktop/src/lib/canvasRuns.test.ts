// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";

/** A page load: a fresh copy of the module over the storage the last one left. */
async function open() {
  vi.resetModules();
  return import("./canvasRuns");
}

beforeEach(() => localStorage.clear());

it("holds a canvas back once it froze, naming who was starting, until the reader runs it", async () => {
  const frozen = await open();
  expect(frozen.pausedRun("a")).toBeNull();
  frozen.startRun("a", "fine").starting(false);
  frozen.startRun("a", "loops");
  // Its own mark never holds it back, as when the board draws again.
  expect(frozen.pausedRun("a")).toBeNull();

  const next = await open();
  expect(next.pausedRun("a")).toEqual(["loops"]);
  expect(next.pausedRun("b")).toBeNull();
  // Closing it without running anything leaves the question standing.
  expect((await open()).pausedRun("a")).toEqual(["loops"]);

  const resumed = await open();
  resumed.pausedRun("a");
  resumed.resumeRuns("a");
  expect(resumed.pausedRun("a")).toBeNull();
  resumed.startRun("a", "fixed").release();
  expect((await open()).pausedRun("a")).toBeNull();
});

it("keeps the mark while any component runs", async () => {
  const page = await open();
  const [one, two] = [page.startRun("a", "one"), page.startRun("a", "two")];
  one.starting(false);
  two.starting(false);
  one.release();
  expect((await open()).pausedRun("a")).toEqual([]);
  two.release();
  expect((await open()).pausedRun("a")).toBeNull();
});

it("lifts the mark on the way out, and puts it back if Carbon stays", async () => {
  const page = await open();
  page.startRun("a", "one").starting(false);
  page.setLeaving(true);
  expect((await open()).pausedRun("a")).toBeNull();
  page.setLeaving(false);
  expect((await open()).pausedRun("a")).toEqual([]);
});
