import type { Document, Layer, Token } from "./document";
import type { LayerStrokes } from "./svgStrokes.js";
export type ExportBox = { x: number; y: number; width: number; height: number; /** Offsets where its text wraps. */ wraps?: number[]; strokes?: LayerStrokes };
export function vectorStrokeOutset(layer: Layer, tokens: Token[]): number;
export function exportSvg(doc: Document, layerId: string, boxes?: Map<string, ExportBox>, warnings?: Set<string>): string;
