export type PageForm = "rich" | "source";
export type SourceReason = "frontmatter" | "artifact" | "html" | "footnotes" | "references" | "callouts" | "directives";
export const pageVersion: number;
export const richLimit: number;
export function sourceOnly(markdown: string): SourceReason | null;
export function formOf(markdown: string): PageForm;
