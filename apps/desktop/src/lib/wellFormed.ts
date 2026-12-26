const whole = (text: string) => text.replace(/[\ud800-\udfff]/gu, "\ufffd");

/**
 * `value` with each half of an emoji in its strings and keys as U+FFFD, as `toWellFormed` does, which
 * older webviews lack. JSON writes a half as an escape that Rust refuses, and the whole message with it.
 */
export function wellFormed<T>(value: T): T {
  if (typeof value === "string") return whole(value) as T;
  if (Array.isArray(value)) return value.map(wellFormed) as T;
  // Files, bytes and channels write themselves.
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [whole(key), wellFormed(item)])) as T;
}

/**
 * `JSON.stringify(wellFormed(value))`, for text too long to walk in QuickJS. Only half an emoji is
 * written `\ud…`; after an escaped backslash the same letters are ordinary text.
 */
export function jsonText(value: unknown): string {
  const text = JSON.stringify(value) ?? "null";
  let out = "", copied = 0;
  for (let at = text.indexOf("\\ud"); at >= 0; at = text.indexOf("\\ud", at + 3)) {
    let from = at;
    while (text[from - 1] === "\\") from--;
    if ((at - from) % 2) continue;
    out += text.slice(copied, at) + "\ufffd";
    copied = at + 6;
  }
  return copied ? out + text.slice(copied) : text;
}
