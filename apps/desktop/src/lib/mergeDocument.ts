/// A run of text that is kept or replaced whole: a paragraph, a list item, a table row, a fence.
type Block = { text: string; gap: string; key: string };
type Hunk = { from: number; to: number; put: number[] };

const MAX_CELLS = 4_000_000;
const LINE_BLOCK = /^\s*(?:[-*+]\s|\d+[.)]\s|#{1,6}\s|\||>)/;

/// The rich editor respells Markdown as it saves, which is not an edit anyone made.
const spelling = (text: string) => (/^\s/.test(text) ? " " : "") + text.trim().replace(/^[*+](?=\s)/, "-").replace(/\\(?=[^\w\s])/g, "")
  // An underscore inside a word is a letter, not emphasis.
  .replace(/(?<![\p{L}\p{N}_])_+(?=\S)|(?<=\S)_+(?![\p{L}\p{N}_])/gu, (run) => "*".repeat(run.length))
  .replace(/^\|[\s:|-]+\|$/, (row) => row.replace(/\s/g, "").replace(/-+/g, "-")).replace(/\s+/g, " ");

function blocksOf(markdown: string): { blocks: Block[]; tail: string } {
  const blocks: Block[] = [];
  let gap = "";
  let open: string[] | null = null;
  let fence: string | null = null;
  const close = () => {
    if (!open) return;
    const text = open.join("\n");
    blocks.push({ text, gap, key: fence === null && !/^\s*(?:`{3}|~{3}|\$\$)/.test(text) ? spelling(text) : text });
    open = null;
    gap = "\n";
  };
  const tail = /\s*$/.exec(markdown)![0];
  for (const line of markdown.slice(0, markdown.length - tail.length).split("\n")) {
    if (fence !== null) {
      open!.push(line);
      const end = line.trim();
      if (fence === "$$" ? end.endsWith("$$") : end.startsWith(fence) && !end.replaceAll(fence[0], "").trim()) { fence = null; close(); }
      continue;
    }
    if (!line.trim()) { close(); gap += `${line}\n`; continue; }
    const marker = /^\s*(`{3,}|~{3,}|\$\$)/.exec(line)?.[1];
    if (marker && !(marker === "$$" && line.trim().length > 2 && line.trim().endsWith("$$"))) { close(); open = [line]; fence = marker; continue; }
    if (open && !LINE_BLOCK.test(line)) open.push(line);
    else { close(); open = [line]; }
  }
  close();
  return { blocks, tail };
}

/// What `next` did to `base`, as stretches replaced. Null when they are too long to compare.
function hunksOf(base: string[], next: string[]): Hunk[] | null {
  let head = 0;
  while (head < base.length && head < next.length && base[head] === next[head]) head++;
  let end = 0;
  while (end < base.length - head && end < next.length - head && base[base.length - 1 - end] === next[next.length - 1 - end]) end++;
  const rows = base.length - head - end;
  const columns = next.length - head - end;
  if (rows * columns > MAX_CELLS) return null;
  const width = columns + 1;
  const common = new Uint32Array((rows + 1) * width);
  for (let i = rows - 1; i >= 0; i--) for (let j = columns - 1; j >= 0; j--) {
    common[i * width + j] = base[head + i] === next[head + j] ? common[(i + 1) * width + j + 1] + 1
      : Math.max(common[(i + 1) * width + j], common[i * width + j + 1]);
  }
  const hunks: Hunk[] = [];
  let current: Hunk | null = null;
  let i = 0;
  let j = 0;
  while (i < rows || j < columns) {
    if (i < rows && j < columns && base[head + i] === next[head + j]) { current = null; i++; j++; continue; }
    if (!current) { current = { from: head + i, to: head + i, put: [] }; hunks.push(current); }
    if (j >= columns || (i < rows && common[(i + 1) * width + j] >= common[i * width + j + 1])) current.to = head + ++i;
    else current.put.push(head + j++);
  }
  return hunks;
}

/// `also` is where theirs has the same change as mine.
type Step = { side: "base" | "mine" | "theirs"; at: number; also?: number };

/// Both sides' changes in one order, or null where they replaced the same thing differently.
function mergeOrder(base: string[], mine: string[], theirs: string[]): Step[] | null {
  const a = hunksOf(base, mine);
  const b = hunksOf(base, theirs);
  if (!a || !b) return null;
  const steps: Step[] = [];
  let at = 0;
  const keep = (to: number) => { while (at < to) steps.push({ side: "base", at: at++ }); };
  const put = (side: "mine" | "theirs", hunk: Hunk) => { keep(hunk.from); steps.push(...hunk.put.map((index) => ({ side, at: index }))); at = Math.max(at, hunk.to); };
  while (a.length || b.length) {
    const [x, y] = [a[0], b[0]];
    if (!y) { put("mine", a.shift()!); continue; }
    if (!x) { put("theirs", b.shift()!); continue; }
    const same = x.from === y.from && x.to === y.to && x.put.map((i) => mine[i]).join("\0") === y.put.map((i) => theirs[i]).join("\0");
    if (same) {
      put("mine", a.shift()!);
      b.shift();
      const from = steps.length - x.put.length;
      y.put.forEach((index, i) => { steps[from + i].also = index; });
      continue;
    }
    if (x.from < y.to && y.from < x.to) return null;
    // At one spot an insertion comes before what replaces the text after it, and theirs before mine.
    const mineFirst = x.to <= y.from && !(x.from === y.from && x.to === y.to);
    put(mineFirst ? "mine" : "theirs", mineFirst ? a.shift()! : b.shift()!);
  }
  keep(base.length);
  return steps;
}

/// A value only one side changed. Undefined where both did, differently.
export function pick<T>(base: T, mine: T, theirs: T, same: (a: T, b: T) => boolean = Object.is): { value: T } | undefined {
  if (same(theirs, base) || same(mine, theirs)) return { value: mine };
  return same(mine, base) ? { value: theirs } : undefined;
}

/// Joins two edits of one Page. Null when both changed the same paragraph, which a person has to settle.
export function mergeMarkdown(base: string, mine: string, theirs: string): string | null {
  const whole = pick(base, mine, theirs);
  if (whole) return whole.value;
  const sides = { base: blocksOf(base), mine: blocksOf(mine), theirs: blocksOf(theirs) };
  const keys = (side: keyof typeof sides) => sides[side].blocks.map((block) => block.key);
  const order = mergeOrder(keys("base"), keys("mine"), keys("theirs"));
  if (!order) return null;
  // Only how a block is spelled changed, so the side that respelled it has it. Two spellings may hide an edit.
  const spelled = { mine: unchanged(keys("base"), keys("mine")), theirs: unchanged(keys("base"), keys("theirs")) };
  let text = "";
  for (const { side, at, also } of order) {
    let block = sides[side].blocks[at];
    if (also !== undefined && sides.theirs.blocks[also].text !== block.text) return null;
    if (side === "base") {
      const [mine, theirs] = (["mine", "theirs"] as const).map((who) => sides[who].blocks[spelled[who].get(at)!]);
      const chosen = pick(block, mine, theirs, (a, b) => a.text === b.text);
      if (!chosen) return null;
      block = chosen.value;
    }
    text += (text ? (block.gap.includes("\n") ? block.gap : "\n\n") : block.gap.trim()) + block.text;
  }
  return text + (pick(sides.base.tail, sides.mine.tail, sides.theirs.tail)?.value ?? sides.mine.tail);
}

/// Where each block nobody touched sits in `next`.
function unchanged(base: string[], next: string[]): Map<number, number> {
  const found = new Map<number, number>();
  let shift = 0;
  let at = 0;
  for (const hunk of [...(hunksOf(base, next) ?? []), { from: base.length, to: base.length, put: [] }]) {
    while (at < hunk.from) { found.set(at, at + shift); at++; }
    at = hunk.to;
    shift += hunk.put.length - (hunk.to - hunk.from);
  }
  return found;
}

const stable = (value: unknown): string => JSON.stringify(value, (_key, inner: unknown) =>
  inner && typeof inner === "object" && !Array.isArray(inner) ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : 1))) : inner) ?? "";

/// Joins two edits of one deck, slide by slide. Null when both changed the same slide.
export function mergeDeck(base: string, mine: string, theirs: string): string | null {
  const whole = pick(base, mine, theirs);
  if (whole) return whole.value;
  let decks: Record<string, unknown>[];
  try { decks = [base, mine, theirs].map((source) => JSON.parse(source) as Record<string, unknown>); } catch { return null; }
  const [before, ours, other] = decks;
  const merged: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(ours), ...Object.keys(other)])) {
    const value = pick(before[key], ours[key], other[key], (a, b) => stable(a) === stable(b));
    if (value) { if (value.value !== undefined) merged[key] = value.value; continue; }
    if (key !== "slides") return null;
    const slides = { base: before.slides, mine: ours.slides, theirs: other.slides } as Record<Step["side"], unknown[]>;
    if (!Object.values(slides).every(Array.isArray)) return null;
    const order = mergeOrder(slides.base.map(stable), slides.mine.map(stable), slides.theirs.map(stable));
    if (!order) return null;
    const joined = order.map(({ side, at }) => slides[side][at]);
    const ids = joined.map((slide) => (slide as { id?: unknown } | null)?.id).filter((id) => id !== undefined);
    // One slide moved by both would be in the deck twice.
    if (new Set(ids).size !== ids.length) return null;
    merged.slides = joined;
  }
  return JSON.stringify(merged);
}

/// Where a caret belongs once the text around it changed.
export function movedCaret(before: string, after: string, at: number): number {
  let head = 0;
  while (head < at && before[head] === after[head]) head++;
  return head === at ? at : Math.max(head, after.length - (before.length - at));
}
