import { deckText } from "./deckText.mjs";
import { keepWritten, mergeLatest, mergeMarkdown, mergeTyped, noteWritten } from "./documentMerge.mjs";
import { formOf } from "./pageForm.mjs";

const pageText = { formOf, merge: mergeMarkdown, mergeLatest, mergeTyped, noteWritten, keepWritten };
/** How the text of an item is held and joined: a page's Markdown, or the JSON of slides. */
export const textOf = kind => kind === "slides" ? deckText : pageText;
