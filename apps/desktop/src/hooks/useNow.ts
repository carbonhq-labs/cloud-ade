import { useEffect, useState, type RefObject } from "react";
import { flushSync } from "react-dom";

import { isAppActive, onAppActiveChange } from "@/lib/appActive";

/// The wall clock, ticking once a second only while something is still running.
/// Held in the component that draws the time, so the tick re-renders that leaf
/// and nothing above it.
///
/// The interval stops outright while Carbon is unfocused or hidden, and while
/// `shown`'s element has no box — a pane hidden with `display: none` (Board
/// #850). Coming back reads the clock before the next paint: the focus event
/// renders synchronously, and a pane shown again is reported by a
/// ResizeObserver, which runs after layout and before paint.
export function useNow(ticking: boolean, shown?: RefObject<Element | null>): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    let boxed = true;
    let timer: ReturnType<typeof setInterval> | undefined;
    const start = () => { timer = setInterval(() => setNow(Date.now()), 1000); };
    const sync = () => {
      const run = boxed && isAppActive();
      if (run === (timer !== undefined)) return;
      if (run) {
        flushSync(() => setNow(Date.now()));
        start();
      } else {
        clearInterval(timer);
        timer = undefined;
      }
    };
    const offActive = onAppActiveChange(sync);
    const box = boxOf(shown?.current ?? null);
    const resize = box && typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(([entry]) => {
        boxed = entry.contentRect.width > 0 || entry.contentRect.height > 0;
        sync();
      })
      : null;
    if (box) resize?.observe(box);
    setNow(Date.now());
    if (isAppActive()) start();
    return () => {
      offActive();
      resize?.disconnect();
      clearInterval(timer);
    };
  }, [ticking, shown]);
  return now;
}

/// `el` or its nearest ancestor with a box of its own: an inline element always
/// reads 0×0 to a ResizeObserver, shown or not.
function boxOf(el: Element | null): Element | null {
  for (let node = el; node; node = node.parentElement) {
    const display = getComputedStyle(node).display;
    if (display !== "inline" && display !== "contents") return node;
  }
  return null;
}
