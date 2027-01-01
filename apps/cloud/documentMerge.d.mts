/** When each paragraph was written, by its text. One taken out is under its text with a `-` before it. */
export type Written = Map<string, number>;
export function pick<T>(base: T, mine: T, theirs: T, same?: (a: T, b: T) => boolean): { value: T } | undefined;
export function mergeMarkdown(base: string, mine: string, theirs: string): string | null;
export function mergeLatest(base: string, mine: string, theirs: string, written: { mine: Written; theirs: Written }): string;
export function mergeTyped(base: string, mine: string, theirs: string): string | null;
export function noteWritten(times: Written, before: string, after: string, at: number): Written;
export function mergeDeck(base: string, mine: string, theirs: string): string | null;
export function movedCaret(before: string, after: string, at: number): number;
