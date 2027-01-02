import type { Written } from "./pageForm.mjs";

/** An OpenPresentation document. */
export type Deck = Record<string, unknown> & { slides: (Record<string, unknown> & { id?: string })[] };
/** How the text of one kind of item is held and joined. */
export type TextKind<Form extends string = string> = {
  formOf(text: string): Form;
  merge(base: string, mine: string, theirs: string): string | null;
  mergeLatest(base: string, mine: string, theirs: string, written: { mine: Written; theirs: Written }): string;
  /** Null where two people changed one thing in ways that don't join by letter. */
  mergeTyped(base: string, mine: string, theirs: string): string | null;
  noteWritten(times: Written, before: string, after: string, at: number): Written;
  keepWritten(times: Written, base: string, text: string): Written;
};
export const deckText: TextKind<"deck">;
/** The deck with every slide and block told apart. The same deck always gets the same ids. */
export function withIds(deck: unknown): Deck;
/** A change made to `from` in an editor that had not heard everything, put into the deck as it is now. `names` are the ids that what it added got there, and `mine` is its own deck with those. With `back` it takes an edit back, and what comes with that goes by the id it had. */
export function carry(from: unknown, to: unknown, now: Deck, back?: boolean): { deck: Deck; names: Names; mine: Deck };
/** Whether anything in both decks is held somewhere else in the second. */
export function rehouses(from: Deck, to: Deck): boolean;
/** What an open editor calls things, beside what the deck does. */
export function aliases(): { add(names: Names): void; toDeck(deck: Deck): Deck; toEditor(deck: Deck): Deck };
/** Other ids for items of a deck, by what tells each apart. */
export type Names = Map<string, string>;
/** The deck with those items under their other ids, and so what points at them. */
export function renamed(deck: Deck, names: Names): Deck;
