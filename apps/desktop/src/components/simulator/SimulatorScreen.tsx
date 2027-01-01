import { useTranslate } from "@/lib/i18n";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { useHighDensity } from "@/components/simulator/density";
import Spinner from "@/components/ui/spinner";
import {
  edgeAt, fit, movedOnPanel, onSide, strokeOf, toPanel, TURN,
  type Orientation, type Point, type SimulatorInput,
} from "@/lib/simulatorInput";
import { watchSimulator, type ScreenSize, type SimulatorStream } from "@/lib/simulatorStream";

/// Dropped connections in a row before the reader is told rather than the
/// screen quietly tried again.
const TRIES = 4;

/// Follows an element's size.
export function useBox(ref: RefObject<HTMLElement | null>) {
  const [box, setBox] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const read = () => setBox({ width: node.clientWidth, height: node.clientHeight });
    read();
    const observer = new ResizeObserver(read);
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);
  return box;
}

/// A device's corners, off its shape: a phone with no Home button is far
/// taller than wide, and has round ones.
export function cornerOf(size: ScreenSize, shown: ScreenSize) {
  const long = Math.max(size.width, size.height) / Math.min(size.width, size.height);
  return Math.round(Math.min(shown.width, shown.height) * (long > 2 ? 0.13 : long < 1.6 ? 0.03 : 0));
}

/// The simulator's live screen, touched and typed into where it stands.
///
/// The canvas always holds the panel upright, as the device sends it, and CSS
/// turns it to how the device is held: turning redraws nothing.
export default function SimulatorScreen({ sessionId, orientation, stream, onError }: {
  sessionId: string;
  orientation: Orientation;
  /// Filled in while connected, for the toolbar's own buttons.
  stream: RefObject<SimulatorStream | null>;
  onError: (why: string | null) => void;
}) {
  const tr = useTranslate();
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const keys = useRef<HTMLTextAreaElement>(null);
  const box = useBox(stage);
  const density = useHighDensity();
  const [size, setSize] = useState<ScreenSize | null>(null);
  const [drawn, setDrawn] = useState(false);

  const report = useRef(onError);
  useLayoutEffect(() => { report.current = onError; });
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let frame = 0;
    let latest: VideoFrame | ImageBitmap | null = null;
    let failures = 0;
    let gone = false;
    const paint = () => {
      frame = 0;
      const picture = latest;
      const node = canvas.current;
      latest = null;
      if (!picture) return;
      if (node) {
        const width = "displayWidth" in picture ? picture.displayWidth : picture.width;
        const height = "displayHeight" in picture ? picture.displayHeight : picture.height;
        if (node.width !== width || node.height !== height) Object.assign(node, { width, height });
        node.getContext("2d", { alpha: false })?.drawImage(picture, 0, 0);
        setDrawn(true);
      }
      picture.close();
      failures = 0;
    };
    const connect = () => {
      stream.current = watchSimulator(sessionId, {
        size: setSize,
        picture: (picture) => {
          // Only the newest is worth drawing once a frame has come due.
          latest?.close();
          latest = picture;
          frame ||= requestAnimationFrame(paint);
        },
        end: (why) => {
          stream.current = null;
          if (gone) return;
          if (why || ++failures > TRIES) return report.current(why ?? "The connection to the simulator keeps dropping.");
          timer = setTimeout(connect, 250 * failures);
        },
      });
    };
    connect();
    return () => {
      gone = true;
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      latest?.close();
      stream.current?.close();
      stream.current = null;
    };
  }, [sessionId, stream]);

  const side = onSide(orientation);
  const seen = size && (side ? { width: size.height, height: size.width } : size);
  const shown = seen ? fit(seen, box, density) : null;
  useControls({ stage: canvas, keys, orientation, stream, ready: drawn });

  return (
    <div ref={stage} className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center">
      {shown && size && (
        <div
          className="relative shrink-0 overflow-hidden bg-black shadow-md ring-1 ring-hairline focus-within:ring-2 focus-within:ring-ring"
          style={{ ...shown, borderRadius: cornerOf(size, shown) }}
        >
          <canvas
            ref={canvas}
            aria-label={tr("Simulator screen")}
            className="absolute top-1/2 left-1/2 touch-none"
            style={{
              width: side ? shown.height : shown.width,
              height: side ? shown.width : shown.height,
              transform: `translate(-50%, -50%) rotate(${TURN[orientation]}deg)`,
            }}
          />
          {/* Where typing goes: a real text box is what gives dead keys, input
              methods and paste, and its text is passed on as it lands. */}
          <textarea
            ref={keys}
            aria-label={tr("Type into the simulator")}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            className="pointer-events-none absolute inset-0 size-full resize-none opacity-0"
          />
        </div>
      )}
      {!drawn && (
        <p role="status" className="absolute flex items-center gap-2 text-ui text-muted-foreground">
          <Spinner className="size-3.5" />{tr("Connecting…")}
        </p>
      )}
    </div>
  );
}

/// Passes the pointer, the wheel and the keyboard on to the device.
function useControls({ stage, keys, orientation, stream, ready }: {
  stage: RefObject<HTMLCanvasElement | null>;
  keys: RefObject<HTMLTextAreaElement | null>;
  orientation: Orientation;
  stream: RefObject<SimulatorStream | null>;
  ready: boolean;
}) {
  useEffect(() => {
    const node = stage.current;
    const field = keys.current;
    if (!ready || !node || !field) return;
    const send = (input: SimulatorInput) => stream.current?.send(input);
    const at = (event: MouseEvent): Point => {
      // The box after the turn, so what the reader sees.
      const rect = node.getBoundingClientRect();
      const inside = (v: number) => Math.min(1, Math.max(0, v));
      return { x: inside((event.clientX - rect.left) / rect.width), y: inside((event.clientY - rect.top) / rect.height) };
    };

    let finger: { edge?: number; pinch: boolean; last: Point } | null = null;
    let due: Extract<SimulatorInput, { op: "touch" }> | null = null;
    let scroll: Extract<SimulatorInput, { op: "scroll" }> | null = null;
    let frame = 0;
    const flush = () => {
      frame = 0;
      if (due) send(due);
      if (scroll) send(scroll);
      due = scroll = null;
    };
    const touch = (phase: "down" | "move" | "up", seen: Point) => {
      const panel = toPanel(seen, orientation);
      // The other finger mirrors the pointer about the middle, as Xcode's own.
      const second = finger?.pinch ? { x2: 1 - panel.x, y2: 1 - panel.y } : {};
      return { op: "touch", phase, ...panel, ...second, ...(finger?.edge ? { edge: finger.edge } : {}) } as const;
    };
    const down = (event: PointerEvent) => {
      if (event.button !== 0) return;
      event.preventDefault();
      field.focus({ preventScroll: true });
      node.setPointerCapture(event.pointerId);
      const seen = at(event);
      finger = { edge: edgeAt(seen, orientation), pinch: event.altKey, last: seen };
      send(touch("down", seen));
    };
    const move = (event: PointerEvent) => {
      if (!finger) return;
      finger.last = at(event);
      due = touch("move", finger.last);
      frame ||= requestAnimationFrame(flush);
    };
    const up = () => {
      if (!finger) return;
      cancelAnimationFrame(frame);
      flush();
      send(touch("up", finger.last));
      finger = null;
    };
    const wheel = (event: WheelEvent) => {
      // A pinch on the trackpad would zoom Carbon.
      event.preventDefault();
      if (event.ctrlKey || finger) return;
      const rect = node.getBoundingClientRect();
      const lines = event.deltaMode === 1 ? 16 : 1;
      const by = movedOnPanel({ x: event.deltaX * lines / rect.width, y: event.deltaY * lines / rect.height }, orientation);
      const on = toPanel(at(event), orientation);
      scroll = { op: "scroll", ...on, dx: by.x + (scroll?.dx ?? 0), dy: by.y + (scroll?.dy ?? 0) };
      frame ||= requestAnimationFrame(flush);
    };

    const held = new Map<string, number[]>();
    const release = (usages: number[]) => { for (const usage of [...usages].reverse()) send({ op: "key", usage, down: false }); };
    const keydown = (event: KeyboardEvent) => {
      const stroke = strokeOf(event);
      if (!stroke) return;
      event.preventDefault();
      // Escape and the arrows are Carbon's shortcuts too.
      event.stopPropagation();
      if (event.repeat) return;
      for (const usage of stroke) send({ op: "key", usage, down: true });
      // macOS never reports a letter let go under ⌘.
      if (event.metaKey) release(stroke);
      else held.set(event.code, stroke);
    };
    const keyup = (event: KeyboardEvent) => {
      const stroke = held.get(event.code);
      if (!stroke) return;
      held.delete(event.code);
      release(stroke);
    };
    const letGo = () => {
      for (const stroke of held.values()) release(stroke);
      held.clear();
    };
    const type = () => {
      const text = field.value;
      field.value = "";
      if (text) send({ op: "text", text });
    };
    const typed = (event: Event) => { if (!(event as InputEvent).isComposing) type(); };

    node.addEventListener("pointerdown", down);
    node.addEventListener("pointermove", move);
    node.addEventListener("pointerup", up);
    node.addEventListener("pointercancel", up);
    node.addEventListener("wheel", wheel, { passive: false });
    field.addEventListener("keydown", keydown);
    field.addEventListener("keyup", keyup);
    field.addEventListener("blur", letGo);
    field.addEventListener("input", typed);
    field.addEventListener("compositionend", type);
    return () => {
      up();
      letGo();
      cancelAnimationFrame(frame);
      node.removeEventListener("pointerdown", down);
      node.removeEventListener("pointermove", move);
      node.removeEventListener("pointerup", up);
      node.removeEventListener("pointercancel", up);
      node.removeEventListener("wheel", wheel);
      field.removeEventListener("keydown", keydown);
      field.removeEventListener("keyup", keyup);
      field.removeEventListener("blur", letGo);
      field.removeEventListener("input", typed);
      field.removeEventListener("compositionend", type);
    };
  }, [stage, keys, orientation, stream, ready]);
}
