import { useTranslate } from "@/lib/i18n";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useHighDensity } from "@/components/simulator/density";
import { cornerOf, useBox } from "@/components/simulator/SimulatorScreen";
import Spinner from "@/components/ui/spinner";
import { addCanvasAnnotations } from "@/hooks/useAnnotations";
import mountAsk, { type AskItem } from "@/lib/askOverlay.js";
import { simulatorStill } from "@/lib/simulator";
import { fit } from "@/lib/simulatorInput";
import { elementUnder, hitFor, onScreen, type Placed } from "@/lib/simulatorStill";
import { invoke, LOCAL } from "@/lib/transport";
import type { AnnotationRect, Attachment } from "@/types/events";
import type { SimulatorStill } from "@/types/simulator";

/// Ask over the simulator: a still of the screen, marked the way the browser's
/// Ask marks a page. A still because an app moves on by itself, and a note has
/// to stay on what it was put on.
export default function SimulatorAsk({ sessionId, onSent, onClose, onError }: {
  sessionId: string;
  /// The notes are in the conversation's composer.
  onSent: () => void;
  onClose: () => void;
  onError: (why: string) => void;
}) {
  const tr = useTranslate();
  const board = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const box = useBox(board);
  const density = useHighDensity();
  const [still, setStill] = useState<SimulatorStill | null>(null);
  const [loaded, setLoaded] = useState(false);
  const latest = useRef({ onSent, onClose, onError });
  useLayoutEffect(() => { latest.current = { onSent, onClose, onError }; });

  useEffect(() => {
    let live = true;
    simulatorStill(sessionId).then(
      (next) => { if (live) setStill(next); },
      (why) => { if (live) latest.current.onError(String(why)); },
    );
    return () => { live = false; };
  }, [sessionId]);

  const picture = image.current;
  const shown = still && loaded && picture
    ? fit({ width: picture.naturalWidth, height: picture.naturalHeight }, box, density)
    : null;
  const placed: Placed | null = still && shown && {
    x: (box.width - shown.width) / 2, y: (box.height - shown.height) / 2, scale: shown.width / still.width,
  };
  const place = useRef<Placed | null>(null);
  const redraw = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    place.current = placed;
    redraw.current();
  });

  const ready = !!placed && placed.scale > 0;
  useLayoutEffect(() => {
    const root = board.current;
    if (!root || !still || !ready) return;
    const at = () => place.current ?? { x: 0, y: 0, scale: 1 };
    const items = new Map<number, AskItem>();
    const crops = new Map<number, Promise<Attachment | null>>();
    let leaving = false;
    const api = mountAsk({
      board: root,
      title: still.app,
      url: `simulator://${still.app}`,
      init: { items: [], bar: null },
      hit: (x, y) => {
        const { x: left, y: top, scale } = at();
        const found = elementUnder(still, (x - left) / scale, (y - top) / scale);
        return found && hitFor(found, at());
      },
      toWorld: ({ x, y, width, height }) => {
        const { x: left, y: top, scale } = at();
        return { x: (x - left) / scale, y: (y - top) / scale,
          width: width === undefined ? undefined : width / scale, height: height === undefined ? undefined : height / scale };
      },
      toView: ({ x, y, width, height }) => {
        const { x: left, y: top, scale } = at();
        return { x: left + x * scale, y: top + y * scale,
          width: width === undefined ? undefined : width * scale, height: height === undefined ? undefined : height * scale };
      },
      onMessage: (message) => {
        switch (message.type) {
          case "shot": {
            const { x: left, y: top, scale } = at();
            const { x, y, width, height } = message.rect;
            const rect = onScreen({ x: (x - left) / scale, y: (y - top) / scale, width: width / scale, height: height / scale }, still);
            const png = rect && image.current ? cut(image.current, still, rect) : null;
            crops.set(message.id, png
              ? invoke<Attachment>("canvas_snapshot", { png }, LOCAL).catch(() => null)
              : Promise.resolve(null));
            break;
          }
          case "save": items.set(message.item.id, message.item); break;
          case "remove": items.delete(message.id); crops.delete(message.id); break;
          case "clear": items.clear(); crops.clear(); break;
          case "send":
            void addCanvasAnnotations(sessionId, [...items.values()].map(({ id, note, url, title, target, area }) => ({
              note, url, title, target, rect: area, crop: crops.get(id) ?? Promise.resolve(null),
            })));
            latest.current.onSent();
            break;
          case "close": if (!leaving) latest.current.onClose(); break;
        }
      },
    });
    redraw.current = api.render;
    root.focus({ preventScroll: true });
    return () => {
      leaving = true;
      redraw.current = () => {};
      api.close();
    };
  }, [sessionId, still, ready]);

  return (
    <div ref={board} data-ask-board tabIndex={-1} className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center outline-none">
      {still && (
        <img
          ref={image}
          src={`data:image/png;base64,${still.picture}`}
          alt={tr("The simulator's screen as it was when Ask opened")}
          draggable={false}
          onLoad={() => setLoaded(true)}
          className="shrink-0 shadow-md ring-1 ring-hairline select-none"
          style={shown && picture
            ? { ...shown, borderRadius: cornerOf({ width: picture.naturalWidth, height: picture.naturalHeight }, shown) }
            : { width: 0, height: 0 }}
        />
      )}
      {!ready && (
        <p role="status" className="absolute flex items-center gap-2 text-ui text-muted-foreground">
          <Spinner className="size-3.5" />{tr("Reading the screen…")}
        </p>
      )}
    </div>
  );
}

/// A piece of the still as base64 PNG, at the still's own pixels.
function cut(image: HTMLImageElement, still: SimulatorStill, rect: AnnotationRect): string | null {
  const scale = image.naturalWidth / still.width;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(rect.width * scale));
  canvas.height = Math.max(1, Math.round(rect.height * scale));
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.drawImage(image, -Math.round(rect.x * scale), -Math.round(rect.y * scale));
  return canvas.toDataURL("image/png").split(",")[1] ?? null;
}
