export type Token = { id: string; kind: string; name: string; value: string };
export type Effect = { id: string; kind: string; enabled: boolean; fields: Record<string, string>; stops?: { id: string; color: string; at: string }[] };
export type Layer = {
  id: string; page: string; parent: string | null; kind: "Frame" | "Rectangle" | "Text" | "Vector" | "Video" | "React";
  name: string; text: string; runs?: { start: number; end: number; style: Record<string, string> }[]; x: number; y: number;
  style: Record<string, string>; effects: Effect[]; locked?: boolean; poster?: string;
  path?: { d: string; width: number; height: number; fillRule: "nonzero" | "evenodd"; network?: unknown };
};
type Said = { text: string; author?: string | null; timestamp?: string | null };
export type Page = {
  id: string; name: string; background: string; strokes?: { id: string; points: [number, number][] }[];
  comments?: (Said & { id: string; x: number; y: number; status?: "open" | "resolved"; replies?: Said[] })[];
};
export type Document = { version: 1; pages: Page[]; elements: Layer[]; tokens: Token[] };

export function openDocument(raw: string): { doc: Document; repairs: string[] };
export function boardLayerStyle(layer: Layer, tokens: Token[], inFlow: boolean): Record<string, unknown>;
export function codeStyle(layer: Layer, tokens: Token[], style: Record<string, unknown>): Record<string, unknown>;
export function vectorShadowFilter(layer: Layer, tokens: Token[]): string;
export function usesFlow(layer: Layer): boolean;
export function resolve(value: string, tokens: Token[]): string;
export function percent(value: string): string;
export function degrees(value?: string): number;
export function pathFill(path: NonNullable<Layer["path"]>): { d: string; rule: "nonzero" | "evenodd" };
export function segments(layer: Layer): { start: number; end: number; text: string; style?: Record<string, string> }[];
export function spanStyle(style: Record<string, string>): Record<string, unknown>;
