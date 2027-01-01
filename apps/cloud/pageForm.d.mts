export type PageForm = "rich" | "source";
export type SourceReason = "frontmatter" | "artifact" | "html" | "footnotes" | "references" | "callouts" | "directives" | "lists";
export const pageVersion: number;
export const richLimit: number;
/** Whether a page is past what the rich editor shares well. */
export function tooLong(markdown: string): boolean;
export function sourceOnly(markdown: string): SourceReason | null;
export function formOf(markdown: string): PageForm;
