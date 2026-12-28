import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

import { addCanvasAnnotations } from "@/hooks/useAnnotations";
import mountAsk, { type AskItem } from "@/lib/askOverlay.js";
import { asideFor, layerAt, pictured, pinchTurn, toBoard, toPage, type AskCamera, type AskScene, type BoardTurn } from "@/lib/canvasAsk";
import type { Attachment } from "@/types/events";

import { EYE, EYE_OFF, TRASH, VIEWFINDER, X } from "./editorIcons";

type Batch = { items: Map<number, AskItem>; crops: Map<number, Promise<Attachment | null>>; bar: { x: number; y: number } | null };

/// Notes not sent yet, by canvas and chat. They outlive the overlay, which goes with its tab.
const batches = new Map<string, Batch>();

type GestureEvent = Event & { scale: number; clientX: number; clientY: number };

/** Ask over the board: the browser's own overlay, finding layers where that one finds elements. */
export function CanvasAsk({ canvas, title, url, draftKey, scene, camera, redraw, chat, edge, crop, onWheel, onSent, onClose }: {
  /** Which canvas, by the key its editor has. */
  canvas: string;
  title: string;
  url: string;
  /** The chat the notes go to. */
  draftKey: string;
  scene: AskScene;
  camera: RefObject<AskCamera>;
  /** Set here, for the editor's frame to call when the camera moves. */
  redraw: RefObject<() => void>;
  /** The width the chat takes beside the bar. */
  chat: number;
  edge: number;
  crop: (page: string | null, rect: [number, number, number, number]) => Promise<Attachment | null>;
  onWheel: (turn: BoardTurn) => void;
  onSent: () => void;
  onClose: () => void;
}) {
  const board = useRef<HTMLDivElement>(null);
  const latest = useRef({ scene, chat, edge, crop, onWheel, onSent, onClose });
  useLayoutEffect(() => {
    latest.current = { scene, chat, edge, crop, onWheel, onSent, onClose };
    redraw.current();
  });

  const { id: pageId, name: pageName } = scene.page;
  useLayoutEffect(() => {
    const root = board.current;
    if (!root) return;
    const key = JSON.stringify([canvas, draftKey]);
    const batch: Batch = batches.get(key) ?? { items: new Map(), crops: new Map(), bar: null };
    batches.set(key, batch);
    let leaving = false;
    const api = mountAsk({
      board: root,
      title: `${title} / ${pageName}`,
      url: `${url}#${pageId ?? ""}`,
      icons: { focus: VIEWFINDER, eye: EYE, eyeOff: EYE_OFF, trash: TRASH, x: X },
      init: { items: [...batch.items.values()], bar: batch.bar },
      barRest: (bar) => ({
        centre: root.clientWidth / 2 - asideFor(root.clientWidth, bar.offsetWidth, latest.current.chat, latest.current.edge),
        top: root.clientHeight - 16 - bar.offsetHeight,
      }),
      hit: (x, y) => layerAt(latest.current.scene.layers, { x, y }, camera.current),
      toWorld: (shape) => toPage(shape, camera.current),
      toView: (shape) => toBoard(shape, camera.current),
      onMessage: (message) => {
        switch (message.type) {
          case "shot": {
            const rect = pictured(message.rect, { width: root.clientWidth, height: root.clientHeight }, camera.current);
            batch.crops.set(message.id, rect ? latest.current.crop(pageId, rect).catch(() => null) : Promise.resolve(null));
            break;
          }
          case "save": batch.items.set(message.item.id, message.item); break;
          case "remove": batch.items.delete(message.id); batch.crops.delete(message.id); break;
          case "clear": batch.items.clear(); batch.crops.clear(); break;
          case "bar": batch.bar = message.at; break;
          case "send":
            void addCanvasAnnotations(draftKey, [...batch.items.values()].map(({ id, note, url, title, target, area }) => ({
              note, url, title, target, rect: area, crop: batch.crops.get(id) ?? Promise.resolve(null),
            })));
            batches.delete(key);
            latest.current.onSent();
            break;
          case "close": if (!leaving) latest.current.onClose();
        }
      },
    });
    redraw.current = api.render;
    const resized = new ResizeObserver(() => api.render());
    resized.observe(root);
    resized.observe(api.toolbar);
    root.focus({ preventScroll: true });
    return () => {
      leaving = true;
      redraw.current = () => {};
      resized.disconnect();
      void api.close();
      if (!batch.items.size) batches.delete(key);
    };
  }, [canvas, draftKey, title, url, pageId, pageName, camera, redraw]);

  useEffect(() => {
    const root = board.current;
    if (!root) return;
    // WebKit reports a trackpad pinch as gesture events, and some versions as Ctrl + wheel too.
    let scale: number | null = null;
    const turn = (event: WheelEvent) => {
      event.preventDefault();
      if (scale === null || !event.ctrlKey) latest.current.onWheel(event);
    };
    const pinch = (event: Event) => {
      event.preventDefault();
      const { type, scale: now, clientX, clientY } = event as GestureEvent;
      if (type === "gesturechange" && scale) latest.current.onWheel(pinchTurn(now / scale, clientX, clientY));
      scale = type === "gestureend" ? null : now;
    };
    const pinches = ["gesturestart", "gesturechange", "gestureend"];
    root.addEventListener("wheel", turn, { passive: false });
    for (const type of pinches) root.addEventListener(type, pinch);
    return () => {
      root.removeEventListener("wheel", turn);
      for (const type of pinches) root.removeEventListener(type, pinch);
    };
  }, []);

  return (
    <div ref={board} data-ask-board tabIndex={-1} className="size-full overflow-hidden outline-none"
      onKeyDown={(event) => {
        // The key that turned it on. In a note, the overlay keeps its keys to itself.
        if (event.key.toLowerCase() === "a" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
          event.preventDefault();
          onClose();
        }
      }} />
  );
}
