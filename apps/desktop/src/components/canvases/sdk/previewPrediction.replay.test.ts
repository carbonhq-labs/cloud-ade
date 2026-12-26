import { expect, it } from "vitest";
import { predictPreviews, type PreviewSample } from "./previewPrediction";
import { foldWheel } from "./wheelFrame";

const viewport = { width: 800, height: 500 };
const frames = Array.from({ length: 36 }, (_, i) => {
  const left = (i % 12) * 800, top = Math.floor(i / 12) * 500;
  return { id: String(i), left, top, right: left + 640, bottom: top + 410 };
});

function trace(x: number, gestures: [ticks: number, pan: number, pinch: number][]) {
  const samples: PreviewSample[] = [{ x, y: 0, zoom: 1, timeMs: 0 }];
  for (const [ticks, pan, pinch] of gestures) {
    for (let i = 0; i < ticks; i++) {
      const prev = samples.at(-1)!;
      const view = foldWheel(prev, [{ dx: pan, dy: pinch, zoom: pinch !== 0, x: 680, y: 100 }], 0.05, 16);
      samples.push({ ...view, timeMs: prev.timeMs + 16 });
    }
  }
  return samples;
}

const fastPan = trace(0, [[12, 0, 0], [100, 48, 0], [24, -48, 0], [16, 0, 0]]);
const reverseZoom = trace(-3200, [[12, 0, 0], [32, 0, 3], [32, 0, -3], [16, 0, 0]]);
const stationary = trace(0, [[120, 0, 0]]);

function visible({ x, y, zoom }: PreviewSample) {
  return frames.filter((f) =>
    x + f.right * zoom > 0 && x + f.left * zoom < viewport.width &&
    y + f.bottom * zoom > 0 && y + f.top * zoom < viewport.height,
  ).map((f) => f.id);
}

// One simulated render slot, equal-size images and room for the whole fixture. A miss is
// counted once per entry. A late render promoted to visible work is still a miss.
function replay(samples: PreviewSample[], predict: boolean, latency: number, warm = false) {
  const ready = new Set(warm ? samples.flatMap(visible) : []);
  const unused = new Set<string>();
  let job: { id: string; due: number; speculative: boolean } | undefined;
  let previous: string[] = [];
  let useful = 0, misses = 0, canceled = 0;
  for (const [i, sample] of samples.entries()) {
    if (job && job.due <= sample.timeMs) {
      ready.add(job.id);
      if (job.speculative) unused.add(job.id);
      job = undefined;
    }
    const seen = visible(sample);
    const guesses = predict ? predictPreviews(samples.slice(Math.max(0, i - 1), i + 1), viewport, frames) : [];
    for (const id of seen) {
      if (!previous.includes(id) && !ready.has(id)) misses++;
      if (unused.delete(id)) useful++;
    }
    previous = seen;

    const missing = seen.find((id) => !ready.has(id));
    if (job && seen.includes(job.id)) job.speculative = false;
    if (job?.speculative && (missing || !guesses.includes(job.id))) {
      job = undefined;
      canceled++;
    }
    const next = missing ?? guesses.find((id) => !ready.has(id));
    if (!job && next) job = { id: next, due: sample.timeMs + latency, speculative: !missing };
  }
  return { useful, misses, wasted: unused.size, canceled };
}

const empty = { useful: 0, misses: 0, wasted: 0, canceled: 0 };

it.each([
  { name: "fast pan", samples: fastPan, latency: 48, coldMisses: 7, useful: 5, wasted: 1, warmCanceled: 0 },
  { name: "fast pan", samples: fastPan, latency: 176, coldMisses: 7, useful: 4, wasted: 1, warmCanceled: 0 },
  { name: "zoom reversal", samples: reverseZoom, latency: 48, coldMisses: 12, useful: 4, wasted: 0, warmCanceled: 1 },
  { name: "zoom reversal", samples: reverseZoom, latency: 176, coldMisses: 12, useful: 0, wasted: 0, warmCanceled: 1 },
  { name: "stationary", samples: stationary, latency: 48, coldMisses: 1, useful: 0, wasted: 0, warmCanceled: 0 },
  { name: "stationary", samples: stationary, latency: 176, coldMisses: 1, useful: 0, wasted: 0, warmCanceled: 0 },
])("replays $name at $latency ms per image with prediction off and on", ({ samples, latency, coldMisses, useful, wasted, warmCanceled }) => {
  expect(replay(samples, false, latency)).toEqual({ ...empty, misses: coldMisses });
  expect(replay(samples, true, latency)).toEqual({ ...empty, useful, misses: coldMisses - useful, wasted });
  expect(replay(samples, false, latency, true)).toEqual(empty);
  expect(replay(samples, true, latency, true)).toEqual({ ...empty, wasted, canceled: warmCanceled });
});
