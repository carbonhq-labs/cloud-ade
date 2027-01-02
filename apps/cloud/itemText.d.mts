import type { TextKind } from "./deckText.mjs";
import type { ItemForm } from "./pageForm.mjs";

/** How the text of an item is held and joined: a page's Markdown, or the JSON of slides. */
export function textOf(kind: string): TextKind<ItemForm>;
