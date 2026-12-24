export type FrameTicket = {
  /** The frame has run or failed, so the next one may start. */
  settled: () => void;
  /** The layer left the board, started or not. */
  release: () => void;
};

type Waiting = { near: () => boolean; start: () => void };

/**
 * Starts React layers' frames a couple at a time. Each one parses its own React and Tailwind on the
 * app's main thread, so a page of them mounting at once would freeze the board. `near` keeps a layer
 * the board draws far off screen, as it does one that hugs its content, waiting until it is needed.
 */
export function createFrameSlots({ loading = 2, patience = 10_000 } = {}) {
  const waiting = new Set<Waiting>();
  const running = new Map<Waiting, ReturnType<typeof setTimeout>>();
  let timer: ReturnType<typeof setTimeout> | undefined,
    due = 0,
    closed = false;

  function pump() {
    timer = undefined;
    if (closed) return;
    for (const entry of waiting) {
      if (running.size >= loading) return;
      if (!entry.near()) continue;
      waiting.delete(entry);
      // A package that never answers must not hold the frames behind it.
      running.set(entry, setTimeout(() => finish(entry), patience));
      entry.start();
    }
  }
  function finish(entry: Waiting) {
    const late = running.get(entry);
    if (late === undefined) return;
    clearTimeout(late);
    running.delete(entry);
    check();
  }
  /** Looks for frames to start, `wait` ms from now or when an earlier `hold` runs out. */
  function check(wait = 0) {
    if (closed || !waiting.size) return;
    clearTimeout(timer);
    timer = setTimeout(pump, Math.max(wait, due - Date.now()));
  }

  return {
    request(near: () => boolean, start: () => void): FrameTicket {
      const entry = { near, start };
      waiting.add(entry);
      check();
      return {
        settled: () => finish(entry),
        release() {
          waiting.delete(entry);
          finish(entry);
        },
      };
    },
    /** Puts off every start for `ms`: the view is moving, and a frame starting would drop some of its frames. */
    hold(ms: number) {
      due = Date.now() + ms;
      check(ms);
    },
    check: () => check(),
    close() {
      closed = true;
      clearTimeout(timer);
      for (const late of running.values()) clearTimeout(late);
      waiting.clear();
      running.clear();
    },
    open() {
      closed = false;
    },
  };
}

export type FrameSlots = ReturnType<typeof createFrameSlots>;

/**
 * The top-level layers whose React frames stay mounted: those in view, then up to `spare` that were
 * lately. Unmounting reloads a frame and loses its component's state, so a pan away and back must not.
 * The whole top-level layer stays, not its component alone, so the spares share room for `layers`:
 * `weigh` counts one's, and may stop once past the limit it is given. Answers `kept` itself when
 * nothing changed.
 */
export function warmRoots(
  kept: string[],
  reactRoots: Set<string>,
  inView: Set<string>,
  weigh: (id: string, limit: number) => number,
  { spare = 8, layers = 1000 } = {},
) {
  const shown = [...reactRoots].filter((id) => inView.has(id));
  const next = [...shown];
  for (const id of kept) {
    if (next.length - shown.length >= spare) break;
    if (!reactRoots.has(id) || inView.has(id)) continue;
    const weight = weigh(id, layers);
    if (weight > layers) continue;
    layers -= weight;
    next.push(id);
  }
  return next.length === kept.length && next.every((id, i) => id === kept[i]) ? kept : next;
}
