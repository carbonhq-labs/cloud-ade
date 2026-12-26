import type { Effect, Layer } from "./document";
/** One line as drawn: its width in pixels, the color to write, and that color's channels, 0 to 255 with alpha 0 to 1. */
export type DrawnLine = { width: number; style: string; color: string; rgba: number[] | null };
export type LayerStrokes = {
  /** Top, right, bottom and left. */
  sides: DrawnLine[];
  outline: (DrawnLine & { offset: number }) | null | undefined;
  /** Across and down, from the top left corner clockwise. */
  corners: number[][];
  /** Read off a board that WebKit draws, whose dashes and dots differ from an export's. */
  webkit?: boolean;
};
export function borderOf(layer: Layer, side: string): Effect | undefined;
export function outlineOf(layer: Layer): Effect | undefined;
