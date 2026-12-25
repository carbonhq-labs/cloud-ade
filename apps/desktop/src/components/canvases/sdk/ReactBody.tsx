import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { startRun } from "@/lib/canvasRuns";
import type { Layer } from "../document";
import { sizingOf } from "../layoutModel";
import { compiledLayer } from "../reactCompile";
import { ReactFrame } from "../ReactFrame";
import { FrameStatuses, useFrameStatus } from "../reactStatus";
import type { FrameSlots, FrameTicket, Place } from "./frameSlots";
import type { CanvasSdkApi } from "./parts";

/**
 * What a board's components share: the slots they run in, its canvas, whether it holds them back,
 * and which layers it draws wherever the view goes.
 */
export const ReactRuns = createContext<{ slots: FrameSlots; canvas: string; paused: boolean; stays: (id: string) => boolean } | null>(null);

/** How long a component may take before its layer says it is still loading. */
const slowAfter = 10_000;

/** Where a layer is on its board. Near is half a screen past each edge, as far as the board draws its other layers. */
function placeOf(el: Element | null | undefined): Place | null {
  const board = el?.closest(".cs-board")?.getBoundingClientRect();
  if (!el || !board?.width || !board.height) return null;
  const r = el.getBoundingClientRect();
  const within = (x: number, y: number) =>
    r.right >= board.left - x && r.left <= board.right + x && r.bottom >= board.top - y && r.top <= board.bottom + y;
  const x = board.left + board.width / 2,
    y = board.top + board.height / 2;
  return {
    seen: within(0, 0),
    near: within(board.width / 2, board.height / 2),
    far: Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom)),
  };
}

/** What stands in for a component that isn't running: in stills, and on the board until its frame starts. */
export function ReactStandIn({ name, note, style }: { name: string; note?: string; style?: CSSProperties }) {
  return <span className="cs-placeholder" style={style}>React · {name}{note && " · " + note}</span>;
}

/**
 * A React layer on the board: its component in the sandboxed frame while it has a slot, its name
 * otherwise, and what went wrong if it fails. `live` hands it the pointer, and the keyboard too
 * unless the reader has moved on by the time the component is there to take it.
 */
export function ReactBody({ layer, live, api }: { layer: Layer; live: boolean; api: CanvasSdkApi }) {
  const runs = useContext(ReactRuns);
  const { slots, canvas, paused, stays } = runs ?? {};
  const statuses = useContext(FrameStatuses);
  const status = useFrameStatus(layer.id);
  const [started, setStarted] = useState(false);
  // Code that doesn't compile has no frame to run, so it shows its error without waiting for a slot.
  const broken = useMemo(() => !paused && !compiledLayer(layer).ok, [paused, layer.code]);
  const ticket = useRef<FrameTicket | null>(null);
  const entered = useRef(live);
  useEffect(() => {
    if (!slots || paused || broken) return;
    const held = slots.request({
      place: () => placeOf(api.element(layer.id)),
      start: () => setStarted(true),
      stop: () => setStarted(false),
      entered: () => entered.current,
      stays: () => !!stays?.(layer.id),
    });
    ticket.current = held;
    return () => {
      held.release();
      setStarted(false);
    };
  }, [slots, paused, broken, stays, api, layer.id]);
  useEffect(() => {
    if (entered.current === live) return;
    entered.current = live;
    // Left as well as entered: one left off screen no longer holds on to its slot.
    slots?.check();
  }, [live, slots]);
  const loading = !status || status.state === "loading";
  useEffect(() => {
    if (!loading) ticket.current?.settled();
  }, [loading]);
  // Before the frame's code can run, since code that never returns leaves no later moment.
  const run = useRef<ReturnType<typeof startRun> | null>(null);
  useLayoutEffect(() => {
    if (!started || canvas === undefined) return;
    const mark = startRun(canvas, layer.id);
    run.current = mark;
    return () => mark.release();
  }, [started, canvas, layer.id]);
  useLayoutEffect(() => run.current?.starting(loading), [started, canvas, loading]);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!started || !loading) return;
    const timer = setTimeout(() => setSlow(true), slowAfter);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [started, loading]);
  const enteredFrom = useRef<Element | null>(null);
  useLayoutEffect(() => {
    enteredFrom.current = live ? document.activeElement : null;
  }, [live]);
  const mayFocus = useCallback(() => {
    const at = document.activeElement;
    return !at || at === document.body || at === enteredFrom.current || !!api.element(layer.id)?.contains(at);
  }, [api, layer.id]);
  const exit = useCallback(() => {
    const el = api.element(layer.id);
    // The keys go back to the layer, unless the reader already put them somewhere else.
    const focused = document.activeElement;
    api.leave(layer.id);
    if (focused?.classList.contains("ce-react-frame") && el?.contains(focused)) el.focus({ preventScroll: true });
  }, [api, layer.id]);
  useEffect(() => {
    if (live && paused) exit();
  }, [live, paused, exit]);
  // A layer that hugs its component keeps the size it had, so stopping one moves nothing round it.
  const size = statuses?.sizes.get(layer.id);
  const hugged = size && {
    width: sizingOf(layer, "width", undefined) === "hug" ? size.width : undefined,
    height: sizingOf(layer, "height", undefined) === "hug" ? size.height : undefined,
  };
  return (
    <>
      {loading && <ReactStandIn name={layer.name} style={hugged} note={paused ? "paused" : slow ? "still loading" : undefined} />}
      {(started || broken) && <ReactFrame layer={layer} live={live} exit={exit} mayFocus={mayFocus} />}
      {status && status.state !== "failed" && status.error && (
        <div className="cs-react-note" role="status">{status.error}</div>
      )}
    </>
  );
}
