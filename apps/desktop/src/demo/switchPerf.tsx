// What a switch between conversations costs, on the whole app against a real
// server: unlike render-perf nothing is mocked, so it carries the reader's own
// sessions, Atoms and running turns. Open it in Safari, since the app draws with
// WebKit and Chromium's costs differ; results ride the window title so a script
// can read them out.
//
//   open "http://localhost:<port>/demo/switch-perf.html?token=$(cat ~/.carbon/serve-token)\
//     &server=ws://127.0.0.1:$(head -1 ~/.carbon/serve-port)&rows=Label1,Label2&rounds=3"
//
// `rows` names sidebar rows by their visible text, clicked in turn for `rounds`
// rounds. Each click reports `frame` (click to the next frame, which is what the
// reader waits on) and `blocked` (frame time past 50ms over the 2.5s after it).

import React from "react";
import ReactDOM from "react-dom/client";
import "streamdown/styles.css";

const query = new URLSearchParams(location.search);
const labels = (query.get("rows") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const rounds = Number(query.get("rounds") ?? 3);

// The app opens on the welcome flow until this is set.
localStorage.setItem("carbon.cloud-onboarding.complete", "2");
localStorage.setItem("carbon.local-only", "true");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r)));

function row(label: string): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>("aside [role=button], aside button, aside a")]
    .find((el) => el.textContent?.includes(label)) ?? null;
}

async function click(label: string) {
  const el = row(label);
  if (!el) return { label, missing: true };
  let worst = 0, blocked = 0, last = performance.now(), live = true;
  const tick = (now: number) => {
    const gap = now - last;
    last = now;
    worst = Math.max(worst, gap);
    if (gap > 50) blocked += gap - 16.7;
    if (live) requestAnimationFrame(tick);
  };
  const start = performance.now();
  el.click();
  await nextFrame();
  const frame = performance.now() - start;
  last = performance.now();
  requestAnimationFrame(tick);
  await sleep(2500);
  live = false;
  return { label, frame: Math.round(frame), blocked: Math.round(blocked), worst: Math.round(worst) };
}

async function run() {
  for (let i = 0; i < 100 && !labels.every(row); i++) await sleep(200);
  await sleep(3000);
  const results: unknown[] = [];
  for (let r = 0; r < rounds; r++) {
    for (const label of labels) {
      const result = await click(label);
      results.push(result);
      console.info("[switch-perf]", JSON.stringify(result));
      document.title = `SWITCH ${results.length}/${rounds * labels.length}`;
    }
  }
  document.title = `SWITCH DONE ${JSON.stringify(results)}`;
}

const { default: App } = await import("@/App");
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(<React.StrictMode><App /></React.StrictMode>);
void run();
