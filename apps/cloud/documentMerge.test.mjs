import test from "node:test";
import assert from "node:assert/strict";
import { keepWritten, mergeTyped, mergeLatest, mergeMarkdown, noteWritten, trimWritten } from "./documentMerge.mjs";

const page = (...blocks) => blocks.join("\n\n") + "\n";
const join = (base, mine, theirs, [mineAt, theirsAt]) => mergeLatest(base, mine, theirs, {
  mine: noteWritten(new Map(), base, mine, mineAt), theirs: noteWritten(new Map(), base, theirs, theirsAt) });

test("the paragraph written last stays, and every other change with it", () => {
  const base = page("# A", "one", "two", "three");
  const mine = page("# A", "one mine", "two", "three", "mine new");
  const theirs = page("# B", "one theirs", "two", "three!");
  assert.equal(mergeMarkdown(base, mine, theirs), null);
  assert.equal(join(base, mine, theirs, [2, 1]), page("# B", "one mine", "two", "three!", "mine new"));
  assert.equal(join(base, mine, theirs, [1, 2]), page("# B", "one theirs", "two", "three!", "mine new"));
});

test("taking a paragraph out counts as writing it", () => {
  const base = page("one", "two", "three");
  assert.equal(join(base, page("one", "three"), page("one", "two more", "three"), [2, 1]), page("one", "three"));
  assert.equal(join(base, page("one", "three"), page("one", "two more", "three"), [1, 2]), page("one", "two more", "three"));
});

test("changes that run into each other are settled as one stretch", () => {
  const base = page("a", "b", "c", "d", "e");
  const mine = page("a", "X", "d", "e");
  const theirs = page("a", "b", "c2", "d2", "e");
  assert.equal(join(base, mine, theirs, [2, 1]), page("a", "X", "d2", "e"));
  assert.equal(join(base, mine, theirs, [1, 2]), page("a", "b", "c2", "d2", "e"));
});

test("each paragraph is settled by its own time", () => {
  const base = page("one", "two", "three");
  const mine = noteWritten(new Map(), base, page("one m", "two", "three"), 1);
  noteWritten(mine, page("one m", "two", "three"), page("one m", "two", "three m"), 9);
  const theirs = noteWritten(new Map(), base, page("one t", "two", "three t"), 5);
  assert.equal(mergeLatest(base, page("one m", "two", "three m"), page("one t", "two", "three t"), { mine, theirs }), page("one t", "two", "three m"));
});

test("random edits never throw, and keep what only one side changed", () => {
  let seed = 7;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 4000; round++) {
    const base = Array.from({ length: 1 + random(8) }, (_, i) => `p${i}`);
    const edit = (who) => base.flatMap((block, i) => [[block], [block], [block], [`${who}${i} ${block}`], [], [block, `${who} new ${i}`]][random(6)]);
    const [mine, theirs] = [edit("m"), edit("t")];
    const text = join(page(...base), page(...mine), page(...theirs), random(2) ? [1, 2] : [2, 1]);
    const found = text.trim().split("\n\n").filter(Boolean);
    for (const block of found) assert.ok(mine.includes(block) || theirs.includes(block), `${block} from nowhere`);
    for (const block of base) if (mine.includes(block) && theirs.includes(block)) assert.ok(found.includes(block), `lost ${block}: ${JSON.stringify({ base, mine, theirs, found })}`);
  }
});

test("two people typing at once keep every word of both", () => {
  assert.equal(mergeTyped("A sentence here", "A long sentence here", "A sentence here and there"), "A long sentence here and there");
  assert.equal(mergeTyped("One two", "One 2", "Uno two"), "Uno 2");
  assert.equal(mergeTyped("Say", "Say hello", "Say hel"), "Say hello");
  assert.equal(mergeTyped("Say", "Say hel", "Say hello"), "Say hello");
  assert.equal(mergeTyped("Say", "Say then", "Say they"), "Say they then");
  assert.equal(mergeTyped("Say", "Say hello you", "Say hello me"), "Say hello me you");
  assert.equal(mergeTyped("a b c", "a c", "a b d c"), "a d c");
  assert.equal(mergeTyped("x", "mine x", "theirs x"), "theirs mine x");
  assert.equal(mergeTyped("One", "One more", "One\n\nTwo"), "One more\n\nTwo");
  assert.equal(mergeTyped("One", "One\n\nTwo", "One more"), "One more\n\nTwo");
});

test("a long page rewritten on both sides is joined in moments, and keeps what stayed", () => {
  const long = (word) => page(...Array.from({ length: 4000 }, (_, i) => (i % 500 === 0 ? `Heading ${i}` : `${word} ${i}`)));
  const started = performance.now();
  const joined = join(long("one"), long("mine"), long("theirs"), [2, 1]);
  assert.ok(performance.now() - started < 3000);
  assert.equal(joined, long("mine"));
});

test("times are kept for what a draft still changes, the newest first to stay", () => {
  const times = new Map();
  let text = "One";
  for (let i = 0; i < 50; i++) {
    const next = `One ${i}`;
    noteWritten(times, text, next, i);
    text = next;
  }
  assert.deepEqual([...keepWritten(times, "One", text)], [["-One", 0], ["One 49", 49]]);
  noteWritten(times, "x", "xx", 60);
  assert.deepEqual([...trimWritten(times, 10).keys()], ["One 49", "-x", "xx"]);
});
