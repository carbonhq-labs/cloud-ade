import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { startRun } from "@/lib/canvasRuns";
import type { Layer } from "../document";
import { ReactFrame } from "../ReactFrame";
import { useFrameStatus } from "../reactStatus";
import type { FrameSlots, FrameTicket } from "./frameSlots";
import type { CanvasSdkApi } from "./parts";

/** What a board's components share: the slots they start in, its canvas, and whether it holds them back. */
export const ReactRuns = createContext<{ slots: FrameSlots; canvas: string; paused: boolean } | null>(null);

/** How long a component may take before its layer says it is still loading. */
const slowAfter = 10_000;

/** Half a screen past each edge of the board, as far as the board draws its other layers. */
function nearBoard(el: Element | null | undefined) {
  const board = el?.closest(".cs-board")?.getBoundingClientRect();
  if (!el || !board?.width || !board.height) return false;
  const r = el.getBoundingClientRect();
  const x = board.width / 2,
    y = board.height / 2;
  return r.right >= board.left - x && r.left <= board.right + x && r.bottom >= board.top - y && r.top <= board.bottom + y;
}

/** What stands in for a component that isn't running: in stills, and on the board until its frame starts. */
export function ReactStandIn({ name, note }: { name: string; note?: string }) {
  return <span className="cs-placeholder">React · {name}{note && " · " + note}</span>;
}

/**
 * A React layer on the board: its component in the sandboxed frame once a slot is free, its name
 * until then, and what went wrong if it fails. `live` hands it the pointer, and the keyboard too
 * unless the reader has moved on by the time the component is there to take it.
 */
export function ReactBody({ layer, live, api }: { layer: Layer; live: boolean; api: CanvasSdkApi }) {
  const runs = useContext(ReactRuns);
  const { slots, canvas, paused } = runs ?? {};
  const status = useFrameStatus(layer.id);
  const [started, setStarted] = useState(false);
  const ticket = useRef<FrameTicket | null>(null);
  useEffect(() => {
    if (!slots || paused) return;
    const held = slots.request(() => nearBoard(api.element(layer.id)), () => setStarted(true));
    ticket.current = held;
    return () => held.release();
  }, [slots, paused, api, layer.id]);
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
  return (
    <>
      {loading && <ReactStandIn name={layer.name} note={paused ? "paused" : slow ? "still loading" : undefined} />}
      {started && <ReactFrame layer={layer} live={live} exit={exit} mayFocus={mayFocus} />}
      {status && status.state !== "failed" && status.error && (
        <div className="cs-react-note" role="status">{status.error}</div>
      )}
    </>
  );
}
