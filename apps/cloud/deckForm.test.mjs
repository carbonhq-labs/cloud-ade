import test from "node:test";
import assert from "node:assert/strict";
import * as Y from "yjs";
import { aliases, carry, deckText, renamed, withIds } from "./deckText.mjs";
import { readPage, writePage } from "./pageFormat.mjs";

const slide = (id, more = {}) => ({ id, title: id.toUpperCase(), ...more });
const deck = (slides, more) => ({ name: "Pitch", ...more, slides });
const read = doc => JSON.parse(readPage(doc, "deck"));
const write = (doc, value) => writePage(doc, "deck", JSON.stringify(value));
/** An edit as the app makes one. */
const edit = (doc, change) => { const [from, to] = [read(doc), read(doc)]; change(to); write(doc, carry(from, to, from).deck); };
/** With ids as they were asked for. */
const bare = value => JSON.parse(JSON.stringify(value).replace(/-x[0-9a-f]{8}/g, ""));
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
const none = { mine: new Map(), theirs: new Map() };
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
  const met = bare(meet([a, b]));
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

test("a bullet added after somebody took the list away brings it back", () => {
  each(deck([slide("a", { blocks: [{ id: "x", items: ["One"] }, { id: "y", text: "z" }] })]), d => { d.slides[0].blocks.shift(); }, d => { d.slides[0].blocks[0].items.push("Two"); },
    (met, how) => assert.equal(JSON.stringify(met).includes("Two"), !["live", "offline, mine last"].includes(how) && how !== "carried", how));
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
  const from = deck([slide("a", { blocks: [{ id: "b1", text: "b2" }], shapes: [{ id: "s1", shape: "ellipse" }] })]);
  const made = (title, shape) => {
    const next = structuredClone(from);
    next.slides[0].blocks.push({ id: "b2", text: title });
    next.slides[0].shapes.push({ id: "s2", shape }, { id: "s3", connector: { from: "b2", to: "s2" } });
    next.slides.push(slide("slide-2", { title }));
    return next;
  };
  const { deck: met, names } = carry(from, made("Mine", "rect"), made("Theirs", "star5"));
  assert.deepEqual(met.slides.map(({ id, title }) => [id, title]).sort(), [["a", "A"], ["slide-2", "Theirs"], [names.get("\0slide-2"), "Mine"]]);
  const [{ blocks, shapes }] = met.slides;
  const [block, box, own] = ["b2", "s2", "s3"].map(id => names.get(`\0${id}`));
  assert.equal(new Set([block, box, own, "b2", "s2", "s3"]).size, 6);
  assert.deepEqual(blocks.map(({ id, text }) => [id, text]).sort(), [["b1", "b2"], ["b2", "Theirs"], [block, "Mine"]]);
  const line = (own, block, shape) => assert.deepEqual(shapes.find(({ id }) => id === own), { id: own, connector: { from: block, to: shape } });
  line("s3", "b2", "s2");
  line(own, block, box);
  // The editor that made them still calls them by their first ids.
  assert.equal(renamed(made("Mine", "rect"), names).slides[1].id, names.get("\0slide-2"));
  const [base, mine, theirs] = [from, made("Mine", "rect"), made("Theirs", "star5")].map(value => JSON.stringify(value));
  assert.equal(ids(JSON.parse(deckText.mergeLatest(base, mine, theirs, none))).length, 3);
  assert.equal(ids(JSON.parse(deckText.mergeLatest(base, mine, mine, none))).length, 2);
});

/** Two people's changes to one deck joined each way there is: live, by an editor that had not heard yet, and after time apart. */
function each(base, mine, theirs, check) {
  const [a, b] = copies(base);
  edit(a, mine);
  edit(b, theirs);
  check(meet([a, b]), "live");
  const [ours, other] = [mine, theirs].map(change => { const value = structuredClone(base); change(value); return value; });
  check(carry(base, ours, other).deck, "carried");
  for (const [at, than] of [[1, 2], [2, 1]]) {
    const [from, to, next] = [base, ours, other].map(value => JSON.stringify(value));
    const times = { mine: deckText.noteWritten(new Map(), from, to, at), theirs: deckText.noteWritten(new Map(), from, next, than) };
    check(JSON.parse(deckText.mergeLatest(from, to, next, times)), at > than ? "offline, mine last" : "offline, theirs last");
  }
}
const allIds = value => value.slides.flatMap(one => [one, ...(one.blocks ?? []), ...(one.shapes ?? [])]).map(({ id }) => id);
const told = value => assert.equal(new Set(allIds(value)).size, allIds(value).length);

test("a list keeps what nobody touched while one person moves things in it and another writes", () => {
  const base = deck([slide("a", { blocks: [{ id: "x", items: ["Alpha", "Beta", "Gamma"] }] })]);
  const items = list => d => { d.slides[0].blocks[0].items = list; };
  const list = value => value.slides[0].blocks[0].items;
  each(base, items(["Beta", "Gamma", "Delta"]), items(["Alpha", "Beta edited", "Gamma"]), (met, how) => assert.deepEqual(list(met), ["Beta edited", "Gamma", "Delta"], how));
  each(base, items(["Alpha", "Beta edited", "Gamma"]), items(["Beta", "Gamma", "Delta"]), (met, how) => assert.deepEqual(list(met), ["Beta edited", "Gamma", "Delta"], how));
  const moves = ["Beta", "Alpha", "Gamma"];
  for (const [mine, theirs] of [[moves, ["Alpha!", "Beta", "Gamma"]], [["Alpha!", "Beta", "Gamma"], moves]]) {
    each(base, items(mine), items(theirs), (met, how) => how === "live"
      ? assert.ok(list(met).includes("Beta") && list(met).includes("Gamma") && list(met).some(one => one.startsWith("Alpha")), how)
      : assert.deepEqual(list(met), ["Beta", "Alpha!", "Gamma"], how));
  }
});

test("both people's first block, shape and notes are there", () => {
  const first = who => d => Object.assign(d.slides[0], { blocks: [{ id: `b-${who}`, text: who }], shapes: [{ id: `s-${who}`, shape: "rect" }], notes: who });
  each(deck([slide("a")]), first("one"), first("two"), (met, how) => {
    assert.deepEqual(allIds(bare(met)).sort(), ["a", "b-one", "b-two", "s-one", "s-two"], how);
    if (!how.startsWith("offline")) for (const who of ["one", "two"]) assert.ok(met.slides[0].notes.includes(who), how);
  });
  each(deck([slide("a", { blocks: [{ id: "old", text: "x" }] })]), d => { delete d.slides[0].blocks; }, d => { d.slides[0].blocks.push({ id: "new", text: "y" }); },
    (met, how) => assert.deepEqual(allIds(bare(met)), ["a", "new"], how));
});

test("a part that is emptied and filled again is as it was written", () => {
  const [doc, other] = copies(deck([slide("a", { notes: "Hi", blocks: [{ id: "x", text: "y" }] })]));
  for (const next of [{ id: "a" }, { id: "a", title: "", blocks: [] }, { id: "a", title: null, notes: ["odd"], blocks: "odd" }, { id: "a", title: "Back", blocks: [{ id: "z", text: "w" }], shapes: [] }]) {
    write(doc, deck([next]));
    assert.deepEqual(read(doc).slides, [next]);
    assert.deepEqual(meet([doc, other]).slides, [next]);
  }
});

test("a block two people turn into different things is one of those", () => {
  const base = deck([slide("a", { blocks: [{ id: "x", items: ["One"] }, { id: "y", text: "z" }] })]);
  const turn = block => d => { d.slides[0].blocks[0] = { id: "x", ...block }; };
  const [quote, code] = [{ quote: { text: "One" } }, { code: { source: "One", language: "js" } }];
  each(base, turn(quote), turn(code), (met, how) => {
    const [{ id, ...block }, ...rest] = met.slides[0].blocks;
    assert.equal(id, "x", how);
    assert.deepEqual(block, block.quote ? quote : code, how);
    assert.equal(rest.length, 1, how);
  });
  each(base, turn(quote), d => { d.slides[0].blocks[0].items.push("Two"); }, (met, how) => assert.deepEqual(met.slides[0].blocks[0], { id: "x", ...quote }, how));
});

test("no two things on any slides go by one id", () => {
  const base = deck([slide("a"), slide("b")]);
  const shape = at => d => { (d.slides[at].shapes ??= []).push({ id: "rect", shape: "rect" }); };
  each(base, shape(0), shape(1), (met, how) => { told(met); assert.equal(allIds(met).length, 4, how); });
  each(base, shape(0), d => { d.slides[1].blocks = [{ id: "rect", text: "x" }]; }, (met, how) => { told(met); assert.equal(allIds(met).length, 4, how); });
});

test("nothing is left pointing at what somebody else deleted", () => {
  const base = deck([slide("a", { subtitle: [{ text: "x", cite: ["r", "q"] }], blocks: [{ id: "b", text: "x" }, { id: "g", blocks: [{ id: "k", text: "x" }, { id: "l", text: "y" }] }] })], { references: [{ id: "r", text: "R" }, { id: "q", text: "Q" }] });
  const drop = d => { d.slides[0].blocks.shift(); d.slides[0].blocks[0].blocks.shift(); d.references.pop(); };
  const draw = d => {
    d.slides[0].shapes = [{ id: "s", shape: "rect", at: { block: "b", edge: "end" } }, { id: "t", shape: "rect" }, { id: "one", connector: { from: "b", to: "t" } }, { id: "two", connector: { from: "s", to: "t" } }];
    d.slides[0].blocks[1].blocks.pop();
  };
  each(base, drop, draw, (met, how) => assert.deepEqual(bare(met).slides, [slide("a", { subtitle: [{ text: "x", cite: ["r"] }], shapes: [{ id: "t", shape: "rect" }] })], how));
  const only = value => { const made = structuredClone(value); draw(made); made.slides[0].blocks[1].blocks.push({ id: "m", text: "z" }); return made; };
  const [doc] = copies(only(base));
  assert.deepEqual(read(doc), only(base));
});

test("a colour is one of those picked, whatever it is called", () => {
  const colour = text => d => { d.design.colorScheme.text = text; };
  each(deck([slide("a")], { design: { colorScheme: { text: "#111111" } } }), colour("#ff0000"), colour("#00aa55"),
    (met, how) => assert.ok(["#ff0000", "#00aa55"].includes(met.design.colorScheme.text), how));
});

test("a new name changes only what points at the one renamed", () => {
  const base = deck([slide("a", { layout: "quote", blocks: [{ id: "b", type: "text", text: "quote" }] })]);
  const add = title => d => { d.slides.push({ id: "quote", title, layout: "quote", blocks: [{ id: "text", type: "text", text: title }], shapes: [{ id: "type", shape: "rect" }, { id: "line", connector: { from: "text", to: "type" } }] }); };
  each(base, add("Mine"), add("Theirs"), (met, how) => {
    told(met);
    assert.deepEqual(met.slides[0], base.slides[0], how);
    for (const { layout, blocks: [block], shapes: [box, line] } of met.slides.slice(1)) assert.deepEqual([layout, block.type, line.connector], ["quote", "text", { from: block.id, to: box.id }], how);
  });
});

test("slides nobody gave an id are told apart by what became of them", () => {
  const base = { slides: [{ title: "One" }, { title: "Two" }] };
  const add = d => { d.slides.unshift({ title: "New" }); };
  const write = d => { d.slides.at(-1).title = "Two edited"; };
  for (const [mine, theirs] of [[add, write], [write, add]]) each(base, mine, theirs, (met, how) => assert.deepEqual(met.slides.map(({ title }) => title), ["New", "One", "Two edited"], how));
});

test("a large deck is read, written and joined in moments", () => {
  const long = { slides: [{ id: "s" }], x: Array(30_000).fill(1), y: Array.from({ length: 30_000 }, () => ({})) };
  const many = { slides: Array.from({ length: 10_000 }, () => ({})) };
  const began = performance.now();
  for (const value of [long, many]) { const [doc] = copies(value, 1); edit(doc, d => { d.slides[0].title = "x"; }); }
  const base = deck([slide("a", { blocks: Array.from({ length: 2000 }, (_, i) => ({ id: `b${i}`, layout: "x" })) })]);
  const of = layout => JSON.stringify({ ...base, slides: [{ ...base.slides[0], blocks: base.slides[0].blocks.map(one => ({ ...one, layout })) }] });
  const times = new Map(Array.from({ length: 20_000 }, (_, i) => [`slides\na\nblocks\nb${i}\nlayout`, i]));
  assert.ok(deckText.mergeLatest(JSON.stringify(base), of("m"), of("t"), { mine: times, theirs: new Map() }).includes("m"));
  assert.ok(performance.now() - began < 5000, `${performance.now() - began} ms`);
});

const inRegions = more => deck([slide("a", { start: { id: "p", text: "Left" }, end: { id: "g", blocks: [{ id: "q", text: "Right" }, { id: "k", text: "Under" }] },
  shapes: [{ id: "box", shape: "rect", at: { block: "k", edge: "end" } }, { id: "line", connector: { from: "p", to: "q" } }], ...more })]);

test("content placed by region keeps its lines, and is one thing of one kind", () => {
  const base = inRegions();
  const [doc] = copies(base);
  assert.deepEqual(read(doc), base);
  each(base, d => { d.slides[0].start = { id: "p", quote: { text: "Left" } }; }, d => { d.slides[0].start.text = "Left!"; d.slides[0].end.blocks[1].text = "Under!"; },
    (met, how) => assert.deepEqual([met.slides[0].start, met.slides[0].end.blocks[1].text, met.slides[0].shapes.length], [{ id: "p", quote: { text: "Left" } }, "Under!", 2], how));
  each(base, d => { d.slides[0].end.blocks.pop(); d.slides[0].shapes.shift(); }, d => { d.slides[0].end.blocks.shift(); d.slides[0].shapes.pop(); },
    (met, how) => assert.deepEqual({ shapes: [], ...met.slides[0] }, slide("a", { start: { id: "p", text: "Left" }, shapes: [] }), how));
});

test("what one person moves while another writes in it has both", () => {
  const base = deck([slide("a", { blocks: [{ id: "x", text: "One" }, { id: "y", text: "Two" }, { id: "z", text: "Three" }] }), slide("b")]);
  const write = d => { d.slides[0].blocks[0].text = "One more"; };
  const place = (value, id) => JSON.stringify(value.slides, (_, one) => one?.id === id && one.text ? one.text : one);
  for (const [name, move, expected] of [
    ["grouped", d => { const [x, y, z] = d.slides[0].blocks; d.slides[0].blocks = [{ id: "g", blocks: [x, y] }, z]; }, '"blocks":["One more",'],
    ["on another slide", d => { d.slides[1].blocks = [d.slides[0].blocks.shift()]; }, '"title":"B","blocks":["One more"]'],
    ["by region", d => { const [x, y, z] = d.slides[0].blocks; delete d.slides[0].blocks; Object.assign(d.slides[0], { top: x, bottom: { id: "g", blocks: [y, z] } }); }, '"top":"One more"'],
  ]) each(base, move, write, (met, how) => {
    told(met);
    if (how !== "live") assert.ok(place(met, "x").includes(expected), `${name}, ${how}: ${place(met, "x")}`);
  });
  // Two places at once: it is in one of them.
  each(base, d => { const [x, y, z] = d.slides[0].blocks; d.slides[0].blocks = [{ id: "g", blocks: [x, y] }, z]; }, d => { const [x, y, z] = d.slides[0].blocks; d.slides[0].blocks = [x, { id: "h", blocks: [y, z] }]; },
    (met, how) => assert.deepEqual(JSON.stringify(met).match(/"text":"\w+"/g).sort(), ['"text":"One"', '"text":"Three"', '"text":"Two"'], how));
});

test("a slide two people lay out in different ways holds all of it in one", () => {
  const base = deck([slide("a", { items: ["One"] })]);
  const listed = d => { const { items, ...rest } = d.slides[0]; d.slides[0] = { ...rest, blocks: [{ id: "x", items }, { id: "y", text: "Mine" }] }; };
  each(base, listed, d => { d.slides[0].items.push("Two"); }, (met, how) => {
    assert.ok(met.slides[0].blocks && !met.slides[0].items, how);
    assert.ok(JSON.stringify(met).includes("Mine") && (how !== "offline, theirs last" || JSON.stringify(met).includes("Two")), how);
  });
  each(deck([slide("a")]), d => { d.slides[0].start = { id: "l", text: "L" }; d.slides[0].end = { id: "r", text: "R" }; }, d => { d.slides[0].blocks = [{ id: "b", text: "B" }]; },
    (met, how) => assert.deepEqual(met.slides[0].blocks.map(({ text }) => text).sort(), ["B", "L", "R"], how));
});

test("the first source, speaker and look two people give a deck are all there", () => {
  const first = (who, design) => d => { Object.assign(d, { references: [{ id: who, text: who }], speaker: [{ id: who, name: who }], design }); d.slides[0].design = design; };
  each(deck([slide("a")]), first("one", { theme: "ink" }), first("two", { dark: true }), (met, how) => {
    assert.deepEqual([met.references, met.speaker].map(list => list.map(({ id }) => id).sort()), [["one", "two"], ["one", "two"]], how);
    assert.deepEqual([met.design, met.slides[0].design], [{ dark: true, theme: "ink" }, { dark: true, theme: "ink" }], how);
  });
});

test("an editor goes on by its own ids, whatever others add", () => {
  const names = aliases();
  const base = deck([slide("a")]);
  const add = (shown, title) => { const next = structuredClone(shown); next.slides.push(slide("slide-2", { title, blocks: [{ id: "b", text: title }], shapes: [{ id: "l", connector: { from: "b", to: "b" } }] })); return next; };
  const shown = add(base, "Mine");
  const { deck: met, names: given, mine } = carry(base, names.toDeck(shown), add(base, "Theirs"));
  names.add(given);
  assert.deepEqual(names.toEditor(mine), shown);
  const both = names.toEditor(met);
  told(both);
  const own = both.slides.find(({ id }) => id === "slide-2");
  assert.deepEqual([own.title, own.shapes[0].connector], ["Mine", { from: "b", to: "b" }]);
  assert.deepEqual(names.toDeck(both), met);
});

test("very long names take no longer", () => {
  const long = "x".repeat(60_000);
  const of = (wrap, v) => JSON.stringify(wrap(Array.from({ length: 4000 }, (_, i) => ({ id: `${i}`, text: v }))));
  const began = performance.now();
  for (const wrap of [list => ({ slides: [{ id: "s" }], [long]: list }), list => ({ slides: [{ id: "s", blocks: [{ id: long, blocks: list }] }] })]) {
    const [base, mine, theirs] = ["a", "b", "c"].map(v => of(wrap, v));
    deckText.mergeLatest(base, mine, theirs, { mine: deckText.noteWritten(new Map(), base, mine, 1), theirs: deckText.noteWritten(new Map(), base, theirs, 2) });
  }
  assert.ok(performance.now() - began < 5000, `${performance.now() - began} ms`);
});

test("long lists and deep groups take no longer", () => {
  const numbers = v => ({ slides: [{ id: "s", x: Array.from({ length: 120_000 }, (_, i) => i % 950 ? v + i % 7 : i) }] });
  const deep = v => {
    let blocks = Array.from({ length: 10_000 }, (_, i) => ({ id: `l${i}`, v }));
    for (let i = 0; i < 60; i++) blocks = [{ id: `d${i}${"p".repeat(55)}`, blocks }];
    return { slides: [{ id: "s", blocks }] };
  };
  for (const of of [numbers, deep]) {
    const [base, mine, theirs] = [1, 2, 3].map(v => JSON.stringify(of(v)));
    const began = performance.now();
    deckText.mergeLatest(base, mine, theirs, { mine: deckText.noteWritten(new Map(), base, mine, 1), theirs: deckText.noteWritten(new Map(), base, theirs, 2) });
    assert.ok(performance.now() - began < 5000, `${of.name}: ${performance.now() - began} ms`);
  }
});

test("a block taken out of something that moved as well keeps what was written in it", () => {
  const base = deck([slide("a", { start: { id: "p", text: "Left" }, end: { id: "g", blocks: [{ id: "x", text: "One" }, { id: "y", text: "Two" }] } }), slide("b", { blocks: [{ id: "h", text: "Here" }] })]);
  each(base, d => { const [x] = d.slides[0].end.blocks.splice(0, 1); d.slides[1].blocks.push({ ...x, text: "One more" }); },
    d => { const { start, end, ...rest } = d.slides[0]; d.slides[0] = { ...rest, blocks: [start, { id: "g", blocks: [{ id: "n", blocks: end.blocks }] }] }; }, (met, how) => {
      told(met);
      if (how !== "live") assert.ok(JSON.stringify(met).includes("One more"), how);
    });
});

test("a slide keeps its type where a diagram stands beside what it names", () => {
  const value = deck([slide("a", { type: "metric", metric: "12%", diagram: "flowchart TD; a-->b" })]);
  const [doc] = copies(value, 1);
  assert.deepEqual(read(doc), value);
});
