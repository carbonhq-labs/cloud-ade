import type * as Y from "yjs";
import type { Deck } from "./deckText.mjs";

/** The deck out of the room's shared document. */
export function readDeck(doc: Y.Doc): Deck;
/** Makes the shared document say this deck, touching only what differs so what others do elsewhere stays. */
export function writeDeck(doc: Y.Doc, deck: unknown): void;
/** The slide an edit was made on, from what it changed in the document. */
export function slideOf(doc: Y.Doc, changed: Y.Transaction["changed"]): string | undefined;
