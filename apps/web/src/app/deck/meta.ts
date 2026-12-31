import type { Metadata } from "next";

export type Lang = "en" | "fr";

/// Each language's own address and page title, for its page file and the deck's switch.
export const EDITIONS = {
  en: { path: "/deck", title: "Carbon — Business plan", description: "Carbon's business plan deck." },
  fr: { path: "/deck/fr", title: "Carbon — Business plan (français)", description: "Le business plan de Carbon, en français." },
} as const;

export function editionMetadata(lang: Lang): Metadata {
  const { title, description } = EDITIONS[lang];
  return { title, description, robots: { index: false, follow: false } };
}
