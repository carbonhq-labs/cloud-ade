// QuickJS, which runs the canvas engine, has no `Intl`.
const whole = typeof Intl === "undefined" || !Intl.Segmenter ? null : new Intl.Segmenter();

/** Whether `at` falls between the two halves of one emoji. */
export const splitsEmoji = (text: string, at: number) =>
  (text.charCodeAt(at - 1) & 0xfc00) === 0xd800 && (text.charCodeAt(at) & 0xfc00) === 0xdc00;

/**
 * The first `length` units of `text`, less an emoji the cut would split. A family, a flag or a skin
 * tone goes whole, unless it is all there is room for.
 */
export function shorten(text: string, length: number): string {
  if (text.length <= length) return text;
  // What follows the cut decides nothing past its first character.
  const start = whole?.segment(text.slice(0, length + 2)).containing(length)?.index;
  return text.slice(0, start || (splitsEmoji(text, length) ? length - 1 : length));
}

/** The first character of a name, for an avatar without a picture. */
export const initial = (name: string): string =>
  (whole ? whole.segment(name).containing(0)?.segment : Array.from(name)[0]) ?? "";
