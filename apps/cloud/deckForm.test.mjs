import test from "node:test";
import assert from "node:assert/strict";
import * as Y from "yjs";
import { carry, deckText, renamed, withIds } from "./deckText.mjs";
import { readPage, writePage } from "./pageFormat.mjs";

const slide = (id, more = {}) => ({ id, title: id.toUpperCase(), ...more });
const deck = (slides, more) => ({ name: "Pitch", ...more, slides });
const read = doc => JSON.parse(readPage(doc, "deck"));
const write = (doc, value) => writePage(doc, "deck", JSON.stringify(value));
const edit = (doc, change) => { const value = read(doc); change(value); write(doc, value); };
/** Copies of one deck that have not heard from each other yet. */
function copies(value, count = 2) {
  const first = new Y.Doc();
  write(first, value);
  return [first, ...Array.from({ length: count - 1 }, () => { const doc = new Y.Doc(); Y.applyUpdate(doc, Y.encodeStateAsUpdate(first)); return doc; })];
}
function meet(docs) {
  for (const from of docs) for (const to of docs) if (from !== to) Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)));
  const [first, ...rest] = docs.map(doc => readPage(doc, "deck"));
  for (const other of rest) assert.equal(other, first);
  return JSON.parse(first);
}
const ids = value => value.slides.map(({ id }) => id);

test("a deck comes back as it went in", () => {
  const value = deck([slide("a", { notes: "Say hi", blocks: [{ id: "b1", items: ["One", "Two", { text: "Three", items: ["Deep"] }] }, { id: "b2", table: { rows: [["a", 1], ["b", null]] } }] }),
    slide("b", { layout: "quote", blocks: [] })], { references: [{ id: "r", title: "Paper" }], design: { theme: "ink", dark: false } });
  const [doc] = copies(value);
  assert.deepEqual(read(doc), value);
  let edits = 0;
  doc.on("update", () => edits++);
  write(doc, value);
  assert.equal(edits, 0);
});

test("two people in one text keep every letter", () => {
  const [a, b] = copies(deck([slide("a", { blocks: [{ id: "x", items: ["Plan", "Costs"] }] })]));
  edit(a, d => { d.slides[0].title = "My A"; d.slides[0].blocks[0].items[0] = "Plan one"; });
  edit(b, d => { d.slides[0].title = "A!"; d.slides[0].blocks[0].items[0] = "The Plan"; d.slides[0].blocks[0].items.push("Team"); });
  const { slides: [one] } = meet([a, b]);
  assert.equal(one.title, "My A!");
  assert.deepEqual(one.blocks[0].items, ["The Plan one", "Costs", "Team"]);
});

test("a choice is one person's or the other's, never letters of both", () => {
  const [a, b] = copies(deck([slide("a", { layout: "title" })]));
  edit(a, d => { d.slides[0].layout = "quote"; });
  edit(b, d => { d.slides[0].layout = "chart"; });
  assert.ok(["quote", "chart"].includes(meet([a, b]).slides[0].layout));
});

test("a slide moves while someone writes in it", () => {
  const [a, b] = copies(deck([slide("a"), slide("b"), slide("c"), slide("d")]));
  edit(a, d => { d.slides.push(d.slides.shift()); });
  edit(b, d => { d.slides[0].title = "Opening"; d.slides.splice(2, 0, slide("n")); });
  const met = meet([a, b]);
  assert.deepEqual(ids(met), ["b", "n", "c", "d", "a"]);
  assert.equal(met.slides[4].title, "Opening");
});

test("two slides added at once under one id are both there, and each can be edited", () => {
  const [a, b] = copies(deck([slide("slide-1")]));
  edit(a, d => { d.slides.push({ id: "slide-2", title: "Mine", blocks: [{ id: "block-1", text: "m" }] }); });
  edit(b, d => { d.slides.push({ id: "slide-2", title: "Theirs", blocks: [{ id: "block-1", text: "t" }] }); });
  const met = meet([a, b]);
  const all = met.slides.flatMap(s => [s.id, ...(s.blocks ?? []).map(({ id }) => id)]);
  assert.equal(new Set(all).size, 5);
  assert.deepEqual(met.slides.slice(1).map(({ title }) => title).sort(), ["Mine", "Theirs"]);
  for (const [doc, name] of [[a, "Mine"], [b, "Theirs"]]) edit(doc, d => { d.slides.find(({ title }) => title === name).title = `${name} too`; });
  assert.deepEqual(meet([a, b]).slides.slice(1).map(({ title }) => title).sort(), ["Mine too", "Theirs too"]);
});

test("a deck never runs out of slides", () => {
  const [a, b] = copies(deck([slide("a"), slide("b")]));
  edit(a, d => { d.slides.shift(); });
  edit(b, d => { d.slides.pop(); });
  assert.equal(meet([a, b]).slides.length, 1);
  edit(a, d => { d.slides[0].title = "Again"; });
  assert.equal(meet([a, b]).slides[0].title, "Again");
});

test("slides without ids get the same ones every time", () => {
  const value = deck([{ title: "One", blocks: [{ text: "x" }, { text: "y" }] }, slide("slide-1"), { title: "Two" }, slide("slide-1")]);
  const given = withIds(value);
  assert.deepEqual(ids(given), ["slide-2", "slide-1", "slide-3", "slide-1-2"]);
  assert.deepEqual(given.slides[0].blocks.map(({ id }) => id), ["block-1", "block-2"]);
  assert.deepEqual(withIds(given), given);
});

test("many edits at once leave everyone with one deck", () => {
  let seed = 7;
  const pick = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const docs = copies(deck(["a", "b", "c", "d"].map(id => slide(id, { blocks: [{ id: `${id}1`, items: ["x", "y"] }, { id: `${id}2`, text: "words" }] }))), 3);
  for (let round = 0; round < 60; round++) {
    docs.forEach((doc, who) => edit(doc, d => {
      const at = pick(d.slides.length);
      const one = d.slides[at];
      const blocks = one.blocks ??= [];
      const act = pick(7);
      if (act === 0) d.slides.splice(pick(d.slides.length + 1), 0, { id: `n${d.slides.length}`, title: "New", blocks: [] });
      else if (act === 1 && d.slides.length > 1) d.slides.splice(at, 1);
      else if (act === 2) d.slides.splice(pick(d.slides.length), 0, ...d.slides.splice(at, 1));
      else if (act === 3) one.title = `${one.title ?? ""}${who}`;
      else if (act === 4) blocks.splice(pick(blocks.length + 1), 0, { id: `k${blocks.length}`, items: ["z"] });
      else if (act === 5 && blocks.length) blocks[pick(blocks.length)].items = ["x", `w${who}`];
      else blocks.reverse();
    }));
    const met = meet(docs);
    const all = met.slides.flatMap(s => [s.id, ...(s.blocks ?? []).map(({ id }) => id)]);
    assert.equal(new Set(all).size, all.length);
    for (const doc of docs) { const before = readPage(doc, "deck"); write(doc, JSON.parse(before)); assert.equal(readPage(doc, "deck"), before); }
  }
});

test("what was written last stays, and the rest of both", () => {
  const base = JSON.stringify(deck([slide("a", { blocks: [{ id: "x", items: ["One", "Two"] }] }), slide("b")]));
  const change = edits => { const value = JSON.parse(base); edits(value); return JSON.stringify(value); };
  const mine = change(d => { d.slides[0].title = "Mine"; d.slides[1].title = "B mine"; d.slides[0].blocks[0].items[0] = "One mine"; });
  const theirs = change(d => { d.slides[0].title = "Theirs"; d.slides[0].blocks[0].items[1] = "Two theirs"; d.slides.push(slide("c")); });
  const times = (text, at) => deckText.noteWritten(new Map(), base, text, at);
  for (const [ours, other, title] of [[2, 1, "Mine"], [1, 2, "Theirs"]]) {
    const { slides } = JSON.parse(deckText.mergeLatest(base, mine, theirs, { mine: times(mine, ours), theirs: times(theirs, other) }));
    assert.deepEqual(slides.map(s => s.title), [title, "B mine", "C"]);
    assert.deepEqual(slides[0].blocks[0].items, ["One mine", "Two theirs"]);
  }
  assert.equal(deckText.merge(base, mine, theirs), null);
  assert.equal(deckText.merge(base, base, theirs), theirs);
});

test("an edit made on an older deck lands in the one there is now", () => {
  const from = deck([slide("a", { title: "Hello", color: "red" }), slide("b")]);
  const to = deck([slide("a", { title: "Hello you", color: "blue" }), slide("b")]);
  const now = deck([slide("n"), slide("b"), slide("a", { title: "Oh Hello", color: "green" })]);
  const { deck: next } = carry(from, to, now);
  assert.deepEqual(ids(next), ["n", "b", "a"]);
  assert.deepEqual([next.slides[2].title, next.slides[2].color], ["Oh Hello you", "blue"]);
  assert.deepEqual(ids(carry(from, to, deck([slide("b")])).deck), ["a", "b"]);
});

test("two things added under one id both stay, with what points at them", () => {
  const from = deck([slide("a", { blocks: [{ id: "b1", text: "b2" }], shapes: [{ id: "s1", type: "oval" }] })]);
  const made = (title, type) => {
    const next = structuredClone(from);
    next.slides[0].blocks.push({ id: "b2", text: title });
    next.slides[0].shapes.push({ id: "s2", type }, { id: "s3", type: "connector", from: { id: "b2" }, to: { id: "s2" } });
    next.slides.push(slide("slide-2", { title }));
    return next;
  };
  const { deck: met, names } = carry(from, made("Mine", "box"), made("Theirs", "star"));
  assert.deepEqual(met.slides.map(({ id, title }) => [id, title]).sort(), [["a", "A"], ["slide-2", "Theirs"], ["slide-2-2", "Mine"]]);
  const [{ blocks, shapes }] = met.slides;
  assert.deepEqual(blocks.map(({ id, text }) => [id, text]).sort(), [["b1", "b2"], ["b2", "Theirs"], ["b2-2", "Mine"]]);
  const line = (own, block, shape) => assert.deepEqual(shapes.find(({ id }) => id === own), { id: own, type: "connector", from: { id: block }, to: { id: shape } });
  line("s3", "b2", "s2");
  line("s3-2", "b2-2", "s2-2");
  // The editor that made them still calls them by their first ids.
  assert.equal(renamed(made("Mine", "box"), names).slides[1].id, "slide-2-2");
  const [base, mine, theirs] = [from, made("Mine", "box"), made("Theirs", "star")].map(value => JSON.stringify(value));
  const none = { mine: new Map(), theirs: new Map() };
  assert.equal(ids(JSON.parse(deckText.mergeLatest(base, mine, theirs, none))).length, 3);
  assert.equal(ids(JSON.parse(deckText.mergeLatest(base, mine, mine, none))).length, 2);
});
