import type { AnnotationInput, AnnotationRect, AnnotationTarget } from "../types/events";

type Point = { x: number; y: number };
type Shape = Point & Partial<Pick<AnnotationRect, "width" | "height">>;
export type AskItem = Omit<AnnotationInput, "imagePath"> & { id: number; area: AnnotationRect; marker: Point };
export type AskHit = { rect: AnnotationRect; target: AnnotationTarget };
type Message =
  | { type: "shot"; id: number; rect: AnnotationRect }
  | { type: "save"; item: AskItem }
  | { type: "remove"; id: number }
  | { type: "bar"; at: Point }
  | { type: "clear" | "closing" | "send" | "close" };

export default function mountAsk(): { stop(): void };
export default function mountAsk(surface: {
  board: HTMLElement;
  /** Where the bar stands until the reader moves it. */
  barRest?: (bar: HTMLElement) => { centre: number; top: number };
  /** The canvas editor's solid glyphs, on a 16 grid. With them the bar looks like its tool bar (`editor.css`). */
  icons?: Record<"focus" | "eye" | "eyeOff" | "trash" | "x", string>;
  init: { items: AskItem[]; bar: Point | null };
  title: string;
  url: string;
  hit: (x: number, y: number) => AskHit | null;
  toWorld: (p: Shape) => Shape;
  toView: (p: Shape) => Shape;
  onMessage: (message: Message) => void;
}): { toolbar: HTMLElement; close(): void; render(): void; shot(id: number): void };

type MapLike = { mappings?: string; sources?: string[]; sourceRoot?: string; file?: string; sections?: { offset: { line: number; column: number }; map: MapLike }[] };
type Located = { file: string; line: number | null; column: number | null };
export function decodeMappings(mappings: string): number[][][] | null;
export function lookup(map: MapLike, line: number, column: number): { map: MapLike; source: number; line: number; column: number } | null;
export function sourcePath(map: MapLike, index: number, base: string): string | null;
export function fromAttributes(node: Element): (Located & { components: string[] }) | null;
export function stackSource(stack: string, maps: Map<string, unknown>): Promise<Located | "vendored" | null>;
export function cut(text: string, length: number): string;
