/** More pairs than this are not compared one by one: what both sides hold once divides them first. */
const MAX_CELLS = 1_000_000;
const LINE_BLOCK = /^\s*(?:[-*+]\s|\d+[.)]\s|#{1,6}\s|\||>)/;

/** The rich editor respells Markdown as it saves, which is not an edit anyone made. */
const spelling = (text) => (/^\s/.test(text) ? " " : "") + text.trim().replace(/^[*+](?=\s)/, "-").replace(/\\(?=[^\w\s])/g, "")
  // An underscore inside a word is a letter, not emphasis.
  .replace(/(?<![\p{L}\p{N}_])_+(?=\S)|(?<=\S)_+(?![\p{L}\p{N}_])/gu, (run) => "*".repeat(run.length))
  .replace(/^\|[\s:|-]+\|$/, (row) => row.replace(/\s/g, "").replace(/-+/g, "-")).replace(/\s+/g, " ");

/** The runs of text that are kept or replaced whole: a paragraph, a list item, a table row, a fence. */
function blocksOf(markdown) {
  const blocks = [];
  let gap = "";
  let open = null;
  let fence = null;
  const close = () => {
    if (!open) return;
    const text = open.join("\n");
    blocks.push({ text, gap, key: fence === null && !/^\s*(?:`{3}|~{3}|\$\$)/.test(text) ? spelling(text) : text });
    open = null;
    gap = "\n";
  };
  const tail = /\s*$/.exec(markdown)[0];
  for (const line of markdown.slice(0, markdown.length - tail.length).split("\n")) {
    if (fence !== null) {
      open.push(line);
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

/** What `next` did to `base`, as stretches replaced. */
function hunksOf(base, next) {
  const hunks = [];
  compare(base, next, 0, base.length, 0, next.length, hunks);
  return hunks;
}
function compare(base, next, from, to, start, stop, hunks) {
  while (from < to && start < stop && base[from] === next[start]) { from++; start++; }
  while (from < to && start < stop && base[to - 1] === next[stop - 1]) { to--; stop--; }
  const [rows, columns] = [to - from, stop - start];
  if (!rows && !columns) return;
  if (rows * columns > MAX_CELLS) {
    const marks = landmarks(base, next, from, to, start, stop);
    if (!marks.length) { hunks.push({ from, to, put: Array.from({ length: columns }, (_, i) => start + i) }); return; }
    for (const [i, j] of marks) { compare(base, next, from, i, start, j, hunks); [from, start] = [i + 1, j + 1]; }
    return compare(base, next, from, to, start, stop, hunks);
  }
  const width = columns + 1;
  const common = new Uint32Array((rows + 1) * width);
  for (let i = rows - 1; i >= 0; i--) for (let j = columns - 1; j >= 0; j--) {
    common[i * width + j] = base[from + i] === next[start + j] ? common[(i + 1) * width + j + 1] + 1
      : Math.max(common[(i + 1) * width + j], common[i * width + j + 1]);
  }
  let current = null;
  let i = 0;
  let j = 0;
  while (i < rows || j < columns) {
    if (i < rows && j < columns && base[from + i] === next[start + j]) { current = null; i++; j++; continue; }
    if (!current) { current = { from: from + i, to: from + i, put: [] }; hunks.push(current); }
    if (j >= columns || (i < rows && common[(i + 1) * width + j] >= common[i * width + j + 1])) current.to = from + ++i;
    else current.put.push(start + j++);
  }
}
/** What each side holds exactly once, where it kept its order. */
function landmarks(base, next, from, to, start, stop) {
  const once = (list, low, high) => {
    const found = new Map();
    for (let i = low; i < high; i++) found.set(list[i], found.has(list[i]) ? -1 : i);
    return found;
  };
  const other = once(next, start, stop);
  const pairs = [...once(base, from, to)].flatMap(([key, i]) => (i >= 0 && (other.get(key) ?? -1) >= 0 ? [[i, other.get(key)]] : []));
  const kept = growing(pairs.map(([, j]) => j));
  return pairs.filter((_, index) => kept.has(index));
}

/** The places in a run of numbers to keep so that they only grow, as many as can be. */
export function growing(list) {
  const ends = [];
  const before = new Array(list.length);
  list.forEach((number, at) => {
    let [low, high] = [0, ends.length];
    while (low < high) { const mid = (low + high) >> 1; if (list[ends[mid]] < number) low = mid + 1; else high = mid; }
    before[at] = ends[low - 1];
    ends[low] = at;
  });
  const found = new Set();
  for (let at = ends.at(-1); at !== undefined; at = before[at]) found.add(at);
  return found;
}

/**
 * Both sides' changes in one order, or null where they replaced the same thing differently. A step's `also` is
 * where theirs has the same change as mine. `later(mine, theirs)` settles a clash by naming the side to keep.
 */
function mergeOrder(base, mine, theirs, later) {
  let a = hunksOf(base, mine);
  let b = hunksOf(base, theirs);
  if (later) [a, b] = [a, b].map((hunks) => hunks.flatMap(apart));
  const steps = [];
  const stays = {};
  let at = 0;
  const keep = (to) => { while (at < to) steps.push({ side: "base", at: at++ }); };
  const put = (side, hunk) => { keep(hunk.from); steps.push(...hunk.put.map((index) => ({ side, at: index }))); at = Math.max(at, hunk.to); };
  while (a.length || b.length) {
    const [x, y] = [a[0], b[0]];
    if (!y) { put("mine", a.shift()); continue; }
    if (!x) { put("theirs", b.shift()); continue; }
    const same = x.from === y.from && x.to === y.to && x.put.map((i) => mine[i]).join("\0") === y.put.map((i) => theirs[i]).join("\0");
    if (same) {
      put("mine", a.shift());
      b.shift();
      const from = steps.length - x.put.length;
      y.put.forEach((index, i) => { steps[from + i].also = index; });
      continue;
    }
    if (x.from < y.to && y.from < x.to) {
      if (!later) return null;
      const clash = overlap(a, b);
      keep(clash.from);
      const side = later(clash.mine, clash.theirs);
      const next = { mine, theirs }[side];
      stays[side] ??= unchanged(base, next);
      const put = new Map(clash[side].map((hunk) => [hunk.from, hunk]));
      while (at <= clash.to) {
        const hunk = put.get(at);
        if (hunk) { steps.push(...hunk.put.map((index) => ({ side, at: index }))); put.delete(at); at = hunk.to; if (hunk.to > hunk.from) continue; }
        if (at === clash.to) break;
        steps.push({ side, at: stays[side].get(at++) });
      }
      continue;
    }
    // At one spot an insertion comes before what replaces the text after it, and theirs before mine.
    const mineFirst = x.to <= y.from && !(x.from === y.from && x.to === y.to);
    put(mineFirst ? "mine" : "theirs", mineFirst ? a.shift() : b.shift());
  }
  keep(base.length);
  return steps;
}

/** Neighbours rewritten one for one are changes of their own, so a clash over one leaves the others. */
const apart = (hunk) => (hunk.put.length === hunk.to - hunk.from
  ? hunk.put.map((index, i) => ({ from: hunk.from + i, to: hunk.from + i + 1, put: [index] })) : [hunk]);

/** Takes the changes of both sides that run into each other off their lists. */
function overlap(a, b) {
  const clash = { from: Math.min(a[0].from, b[0].from), to: Math.max(a[0].to, b[0].to), mine: [], theirs: [] };
  for (let found = true; found;) {
    found = false;
    for (const [side, list] of [["mine", a], ["theirs", b]]) {
      while (list.length && list[0].from < clash.to) {
        clash.to = Math.max(clash.to, list[0].to);
        clash[side].push(list.shift());
        found = true;
      }
    }
  }
  return clash;
}

/** A value only one side changed. Undefined where both did, differently. */
export function pick(base, mine, theirs, same = Object.is) {
  if (same(theirs, base) || same(mine, theirs)) return { value: mine };
  return same(mine, base) ? { value: theirs } : undefined;
}

/** Joins two edits of one Page. Null when both changed the same paragraph, which a person has to settle. */
export const mergeMarkdown = (base, mine, theirs) => joinPages(base, mine, theirs);

/** The same, but where both changed a paragraph the one written last stays. `written` says when, by side. */
export function mergeLatest(base, mine, theirs, written) {
  return joinPages(base, mine, theirs, written) ?? (newest(written.mine) >= newest(written.theirs) ? mine : theirs);
}

/**
 * Joins two edits made at the same moment word by word, the way people typing in one document see them: what
 * either took out is gone, and what either put in is there.
 */
export function mergeTyped(base, mine, theirs) {
  const whole = pick(base, mine, theirs);
  if (whole) return whole.value;
  const words = (text) => text.match(/\s|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];
  const [before, ours, other] = [base, mine, theirs].map(words);
  const sides = [[hunksOf(before, other), other], [hunksOf(before, ours), ours]];
  const gone = new Set();
  const puts = sides.map(([hunks, text]) => new Map(hunks.map(({ from, to, put }) => {
    for (let i = from; i < to; i++) gone.add(i);
    return [from, put.map((index) => text[index])];
  })));
  let joined = "";
  for (let at = 0; at <= before.length; at++) {
    const [a, b] = puts.map((put) => put.get(at) ?? []);
    // One side often holds the start of what the other has since typed on.
    let same = 0;
    while (same < a.length && same < b.length && a[same] === b[same]) same++;
    let [first, second] = [a, b].map((put) => put.slice(same).join(""));
    // Who goes on with the line comes before who starts another below it.
    if (/^\s*\n/.test(first) && second && !/^\s*\n/.test(second)) [first, second] = [second, first];
    const shared = a.slice(0, same).join("");
    joined += shared + (second.startsWith(first) ? second : first.startsWith(second) ? first : first + /\s*$/.exec(shared)[0] + second);
    if (at < before.length && !gone.has(at)) joined += before[at];
  }
  return joined;
}

const newest = (times) => Math.max(0, ...times.values());

function joinPages(base, mine, theirs, written) {
  const whole = pick(base, mine, theirs);
  if (whole) return whole.value;
  const sides = { base: blocksOf(base), mine: blocksOf(mine), theirs: blocksOf(theirs) };
  const keys = (side) => sides[side].blocks.map((block) => block.key);
  const text = (side, index) => sides[side].blocks[index].text;
  const time = (side, hunks) => Math.max(0, ...hunks.flatMap(({ from, to, put }) => [
    ...put.map((index) => written[side].get(text(side, index)) ?? 0),
    ...Array.from({ length: to - from }, (_, i) => written[side].get(removed(text("base", from + i))) ?? 0),
  ]));
  const order = mergeOrder(keys("base"), keys("mine"), keys("theirs"),
    written && ((a, b) => (time("mine", a) >= time("theirs", b) ? "mine" : "theirs")));
  if (!order) return null;
  // Only how a block is spelled changed, so the side that respelled it has it. Two spellings may hide an edit.
  const spelled = { mine: unchanged(keys("base"), keys("mine")), theirs: unchanged(keys("base"), keys("theirs")) };
  const last = (a, b) => ((written.mine.get(a.text) ?? 0) >= (written.theirs.get(b.text) ?? 0) ? a : b);
  let joined = "";
  for (const { side, at, also } of order) {
    let block = sides[side].blocks[at];
    if (also !== undefined && text("theirs", also) !== block.text) {
      if (!written) return null;
      block = last(block, sides.theirs.blocks[also]);
    }
    if (side === "base") {
      const [ours, other] = ["mine", "theirs"].map((who) => sides[who].blocks[spelled[who].get(at)]);
      const chosen = pick(block, ours, other, (a, b) => a.text === b.text) ?? (written && { value: last(ours, other) });
      if (!chosen) return null;
      block = chosen.value;
    }
    joined += (joined ? (block.gap.includes("\n") ? block.gap : "\n\n") : block.gap.trim()) + block.text;
  }
  return joined + (pick(sides.base.tail, sides.mine.tail, sides.theirs.tail)?.value ?? sides.mine.tail);
}

const removed = (text) => `-${text}`;

/** Notes when each paragraph was written or taken out, as the text goes from `before` to `after`. */
export function noteWritten(times, before, after, at) {
  if (before === after) return times;
  const [old, next] = [before, after].map((markdown) => blocksOf(markdown).blocks.map((block) => block.text));
  // Set anew each time, so that the oldest come first.
  const note = (key) => { times.delete(key); times.set(key, at); };
  for (const { from, to, put } of hunksOf(old, next)) {
    for (let i = from; i < to; i++) note(removed(old[i]));
    for (const index of put) note(next[index]);
  }
  return times;
}

/** Lets go of the oldest times, once their paragraphs hold this many letters. */
export function trimWritten(times, most) {
  let size = 0;
  for (const key of times.keys()) size += key.length;
  for (const key of times.keys()) {
    if (size <= most) break;
    size -= key.length;
    times.delete(key);
  }
  return times;
}

/** Lets go of the times of paragraphs that are neither in the text now nor taken out of `base`. */
export function keepWritten(times, base, text) {
  const kept = new Set([...blocksOf(text).blocks.map((block) => block.text), ...blocksOf(base).blocks.map((block) => removed(block.text))]);
  for (const key of times.keys()) if (!kept.has(key)) times.delete(key);
  return times;
}

/** Where each block nobody touched sits in `next`. */
function unchanged(base, next) {
  const found = new Map();
  let shift = 0;
  let at = 0;
  for (const hunk of [...hunksOf(base, next), { from: base.length, to: base.length, put: [] }]) {
    while (at < hunk.from) { found.set(at, at + shift); at++; }
    at = hunk.to;
    shift += hunk.put.length - (hunk.to - hunk.from);
  }
  return found;
}

const stable = (value) => JSON.stringify(value, (_key, inner) =>
  inner && typeof inner === "object" && !Array.isArray(inner) ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : 1))) : inner) ?? "";

/** Joins two edits of one deck, slide by slide. Null when both changed the same slide. */
export function mergeDeck(base, mine, theirs) {
  const whole = pick(base, mine, theirs);
  if (whole) return whole.value;
  let decks;
  try { decks = [base, mine, theirs].map((source) => JSON.parse(source)); } catch { return null; }
  const [before, ours, other] = decks;
  const merged = {};
  for (const key of new Set([...Object.keys(ours), ...Object.keys(other)])) {
    const value = pick(before[key], ours[key], other[key], (a, b) => stable(a) === stable(b));
    if (value) { if (value.value !== undefined) merged[key] = value.value; continue; }
    if (key !== "slides") return null;
    const slides = { base: before.slides, mine: ours.slides, theirs: other.slides };
    if (!Object.values(slides).every(Array.isArray)) return null;
    const order = mergeOrder(slides.base.map(stable), slides.mine.map(stable), slides.theirs.map(stable));
    if (!order) return null;
    const joined = order.map(({ side, at }) => slides[side][at]);
    const ids = joined.map((slide) => slide?.id).filter((id) => id !== undefined);
    // One slide moved by both would be in the deck twice.
    if (new Set(ids).size !== ids.length) return null;
    merged.slides = joined;
  }
  return JSON.stringify(merged);
}

/** Where a caret belongs once the text around it changed. */
export function movedCaret(before, after, at) {
  let head = 0;
  while (head < at && before[head] === after[head]) head++;
  return head === at ? at : Math.max(head, after.length - (before.length - at));
}
