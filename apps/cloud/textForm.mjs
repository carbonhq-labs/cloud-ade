/** Replaces the stretch that differs. Never splits a surrogate pair, which Yjs would store broken. */
export function writeText(text, next) {
  const before = text.toString();
  if (before === next) return;
  let head = 0;
  while (head < before.length && head < next.length && before[head] === next[head]) head++;
  let tail = 0;
  while (tail < before.length - head && tail < next.length - head && before.at(-1 - tail) === next.at(-1 - tail)) tail++;
  const high = unit => unit >= 0xd800 && unit < 0xdc00;
  if (head && high(before.charCodeAt(head - 1))) head--;
  if (tail && high(before.charCodeAt(before.length - tail - 1))) tail--;
  if (before.length - tail > head) text.delete(head, before.length - tail - head);
  if (next.length - tail > head) text.insert(head, next.slice(head, next.length - tail));
}
