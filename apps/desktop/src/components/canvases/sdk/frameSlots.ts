export type FrameTicket = {
  /** The frame has run or failed, so the next one may start. */
  settled: () => void;
  /** The layer left the board, started or not. */
  release: () => void;
};

/** Where a layer is on its board: in view, within half a screen of it, and how far from the middle. */
export type Place = { seen: boolean; near: boolean; far: number };

export type Runner = {
  /** Null where the board has no size to place it on, as in a hidden pane. */
  place: () => Place | null;
  start: () => void;
  /** Takes the frame down. The layer waits for another turn. */
  stop: () => void;
  /** The reader is inside the component. */
  entered?: () => boolean;
  /** The board draws this layer wherever the view goes, so only `linger` stops it. */
  stays?: () => boolean;
};

type Entry = Runner & {
  /** When it was first found off screen. */
  left?: number;
  /** Stopped to make room since the view last moved. */
  yielded?: boolean;
};

/**
 * Decides which React layers' frames run. At most `most` do at once, over every open board, since
 * each holds its own React and Tailwind. They start `loading` at a time, nearest the middle of the
 * view first, because each parses those on the app's main thread and a page of them at once would
 * freeze the board.
 *
 * A component in view may take the room of one out of view, never of another in view, and one that
 * gave up its room takes no other's until the view moves. So two can't keep stopping each other.
 * Entering a component is the exception: it gets the room of the farthest.
 */
export function createFrameSlots({ most = 40, loading = 2, patience = 10_000, linger = 30_000 } = {}) {
  const waiting = new Set<Entry>();
  const running = new Set<Entry>();
  const starting = new Map<Entry, ReturnType<typeof setTimeout>>();
  let timer: ReturnType<typeof setTimeout> | undefined,
    wakes = Infinity,
    due = 0;

  function wake(at: number) {
    if (!waiting.size && !running.size) return;
    at = Math.max(at, due);
    if (at >= wakes) return;
    clearTimeout(timer);
    wakes = at;
    timer = setTimeout(pump, at - Date.now());
  }
  function pump() {
    wakes = Infinity;
    const now = Date.now();
    if (now < due) return wake(due);
    // Every layer is measured before any starts or stops, so the page is laid out once.
    const places = new Map([...waiting, ...running].map((entry) => [entry, entry.place()]));
    for (const entry of running) {
      const place = places.get(entry);
      if (!place || place.near || entry.entered?.() || !entry.stays?.()) entry.left = undefined;
      else if (now - (entry.left ??= now) >= linger) stop(entry);
      else wake(entry.left + linger);
    }
    const claim = (entry: Entry) => (entry.entered?.() ? 2 : places.get(entry)!.seen ? 1 : 0);
    const far = (entry: Entry) => places.get(entry)?.far ?? Infinity;
    const queue = [...waiting].filter((entry) => places.get(entry)?.near);
    queue.sort((a, b) => claim(b) - claim(a) || far(a) - far(b));
    for (const entry of queue) {
      if (starting.size >= loading) return;
      if (running.size >= most) {
        const rank = claim(entry);
        const out = [...running]
          .filter((r) => !r.entered?.() && (rank === 2 || (rank === 1 && !entry.yielded && !places.get(r)?.seen)))
          .sort((a, b) => Number(places.get(a)?.seen ?? false) - Number(places.get(b)?.seen ?? false) || far(b) - far(a))[0];
        if (!out) continue;
        stop(out);
        out.yielded = true;
      }
      waiting.delete(entry);
      running.add(entry);
      entry.left = undefined;
      // A package that never answers must not hold the frames behind it.
      starting.set(entry, setTimeout(() => finish(entry), patience));
      entry.start();
    }
  }
  function stop(entry: Entry) {
    running.delete(entry);
    finish(entry);
    waiting.add(entry);
    entry.stop();
  }
  function finish(entry: Entry) {
    const late = starting.get(entry);
    if (late === undefined) return;
    clearTimeout(late);
    starting.delete(entry);
    wake(Date.now());
  }
  function moved() {
    for (const entry of waiting) entry.yielded = undefined;
  }

  return {
    request(runner: Runner): FrameTicket {
      const entry: Entry = { ...runner };
      waiting.add(entry);
      wake(Date.now());
      return {
        settled: () => finish(entry),
        release() {
          waiting.delete(entry);
          finish(entry);
          if (running.delete(entry)) wake(Date.now());
        },
      };
    },
    /** Puts off every start and stop for `ms`: the view is moving, and a frame starting would drop some of its frames. */
    hold(ms: number) {
      due = Date.now() + ms;
      moved();
      wake(due);
    },
    /** Looks again after a change other than the camera's: an edit, a resize, a component entered. */
    check() {
      moved();
      wake(Date.now());
    },
  };
}

/** One set for the whole app: the memory and the main thread they share are the app's, not a board's. */
export const frameSlots = createFrameSlots();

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
