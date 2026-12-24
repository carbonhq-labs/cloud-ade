import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { Layer } from "../document";
import { ReactFrame } from "../ReactFrame";
import { useFrameStatus } from "../reactStatus";
import type { FrameSlots, FrameTicket } from "./frameSlots";
import type { CanvasSdkApi } from "./parts";

export const ReactFrameSlots = createContext<FrameSlots | null>(null);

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
export function ReactStandIn({ name }: { name: string }) {
  return <span className="cs-placeholder">React · {name}</span>;
}

/**
 * A React layer on the board: its component in the sandboxed frame once a slot is free, its name
 * until then, and what went wrong if it fails. `live` hands it the pointer and the keyboard.
 */
export function ReactBody({ layer, live, api }: { layer: Layer; live: boolean; api: CanvasSdkApi }) {
  const slots = useContext(ReactFrameSlots);
  const status = useFrameStatus(layer.id);
  const [started, setStarted] = useState(false);
  const ticket = useRef<FrameTicket | null>(null);
  useEffect(() => {
    if (!slots) return;
    const held = slots.request(() => nearBoard(api.element(layer.id)), () => setStarted(true));
    ticket.current = held;
    return () => held.release();
  }, [slots, api, layer.id]);
  const loading = !status || status.state === "loading";
  useEffect(() => {
    if (!loading) ticket.current?.settled();
  }, [loading]);
  const exit = useCallback(() => {
    const el = api.element(layer.id);
    // The keys go back to the layer, unless the reader already put them somewhere else.
    const focused = document.activeElement;
    api.leave(layer.id);
    if (focused?.classList.contains("ce-react-frame") && el?.contains(focused)) el.focus({ preventScroll: true });
  }, [api, layer.id]);
  return (
    <>
      {loading && <ReactStandIn name={layer.name} />}
      {started && <ReactFrame layer={layer} live={live} exit={exit} />}
      {status?.state === "running" && status.error && (
        <div className="cs-react-note" role="status">{status.error}</div>
      )}
    </>
  );
}
