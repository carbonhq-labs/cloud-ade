export type PageForm = "rich" | "source";
/** A deck has a form of its own. */
export type ItemForm = PageForm | "deck";
export type SourceReason = "frontmatter" | "artifact" | "html" | "footnotes" | "references" | "callouts" | "directives" | "lists";
export const pageVersion: number;
export const richLimit: number;
/** Whether a page is past what the rich editor shares well. */
export function tooLong(markdown: string): boolean;
export function sourceOnly(markdown: string): SourceReason | null;
export function formOf(markdown: string): PageForm;
/** When each paragraph of a page, or each place in a deck, was written. */
export type Written = Map<string, number>;
