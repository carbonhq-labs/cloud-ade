import type { AskHit } from "@/lib/askOverlay.js";
import { shorten } from "@/lib/shorten";
import type { AnnotationRect } from "@/types/events";

/// A layer as the editor describes it: its box on the page, and the part its clipping frames let through.
export type AskLayer = { id: string; tag: string; name: string; rect: Box; seen: Box };
type Box = [x: number, y: number, width: number, height: number];
export type AskScene = { page: { id: string | null; name: string }; layers: AskLayer[] };
/// Where the page lies on the board: its corner in the board's pixels, then how large.
export type AskCamera = { x: number; y: number; zoom: number };

type Shape = { x: number; y: number; width?: number; height?: number };

export function toBoard({ x, y, width, height }: Shape, at: AskCamera): Shape {
  return {
    x: at.x + x * at.zoom, y: at.y + y * at.zoom,
    width: width === undefined ? undefined : width * at.zoom, height: height === undefined ? undefined : height * at.zoom,
  };
}

export function toPage({ x, y, width, height }: Shape, at: AskCamera): Shape {
  return {
    x: (x - at.x) / at.zoom, y: (y - at.y) / at.zoom,
    width: width === undefined ? undefined : width / at.zoom, height: height === undefined ? undefined : height / at.zoom,
  };
}

/// The layer on top at a point of the board. They come in paint order.
export function layerAt(layers: AskLayer[], point: { x: number; y: number }, at: AskCamera): AskHit | null {
  const { x, y } = toPage(point, at);
  let layer: AskLayer | null = null;
  for (const one of layers) {
    const [left, top, width, height] = one.seen;
    if (x >= left && x < left + width && y >= top && y < top + height) layer = one;
  }
  if (!layer) return null;
  const [left, top, width, height] = layer.rect;
  return {
    rect: toBoard({ x: left, y: top, width, height }, at) as AnnotationRect,
    target: { kind: "element", selector: layer.id, tag: layer.tag, text: shorten(layer.name, 200) },
  };
}

/// The part of a selection that is on the board, on the page. Its picture shows no more than was marked.
export function pictured(rect: AnnotationRect, board: { width: number; height: number }, at: AskCamera): Box | null {
  const x = Math.max(0, rect.x), y = Math.max(0, rect.y);
  const width = Math.min(board.width, rect.x + rect.width) - x, height = Math.min(board.height, rect.y + rect.height) - y;
  if (width <= 0 || height <= 0) return null;
  const page = toPage({ x, y, width, height }, at) as AnnotationRect;
  return [page.x, page.y, page.width, page.height];
}

/// How far a bar stands from the middle of the board so the chat fits beside it: `make_room` in the editor.
export function asideFor(board: number, bar: number, chat: number, edge: number): number {
  if (chat <= 0) return 0;
  const middle = (board - bar) / 2;
  return Math.min(Math.max(0, chat + 2 * edge - middle), Math.max(0, middle - edge));
}

/// What the overlay hands on to scroll or zoom the board: the parts of a wheel event the editor reads.
export type BoardTurn = Pick<WheelEvent, "clientX" | "clientY" | "deltaX" | "deltaY" | "deltaMode" | "ctrlKey" | "metaKey" | "shiftKey">;

/** A pinch as the Ctrl + wheel turn that zooms by `factor`: the editor zooms by 1 - deltaY / 200. */
export function pinchTurn(factor: number, clientX: number, clientY: number): BoardTurn {
  return { clientX, clientY, deltaX: 0, deltaY: (1 - factor) * 200, deltaMode: 0, ctrlKey: true, metaKey: false, shiftKey: false };
}
