import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { apply, change, diff, joinLatest, patches, same, stamp, timeOf } from "./jsonPatch.mjs";
import { places, repair } from "./canvasTree.mjs";

const examples = JSON.parse(readFileSync(new URL("./fixtures/json-patch.json", import.meta.url), "utf8"));
/** A repeatable run of numbers below `most`. */
function numbers(seed) {
  let state = seed;
  return most => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor(state / 2147483648 * most); };
}

test("every example lands as written, here as in the canvas engine", () => {
  for (const { name, from, ops, to, landed = ops.length } of examples.patches) {
    const value = structuredClone(from);
    assert.equal(apply(value, ops).length, landed, name);
    assert.deepEqual(value, to, name);
    const back = structuredClone(from);
    apply(back, diff(from, to));
    assert.deepEqual(back, to, `${name}, found again`);
  }
  for (const { name, base, mine, theirs, times, value, lost } of examples.joins) {
    assert.deepEqual(joinLatest(base, mine, theirs, times), { value, lost }, name);
  }
  for (const { name, nodes, ops, left } of examples.trees) {
    const canvas = { document: { nodes } };
    const before = places(canvas, ops);
    const copy = structuredClone(canvas);
    apply(canvas, ops);
    const fixes = repair(canvas, before);
    assert.deepEqual(Object.fromEntries(Object.entries(canvas.document.nodes).map(([id, node]) => [id, node.parentId])), left, name);
    apply(copy, [...ops, ...fixes]);
    assert.deepEqual(copy, canvas, `${name}, by its changes alone`);
  }
});

test("what is not a change is refused", () => {
  for (const ops of [null, {}, [["x", ["a"]]], [["s", [], 1]], [["s", ["a"]]], [["d", ["a"], 1]], [["s", ["__proto__", "a"], 1]], [["s", ["a", 1], 1]],
    [["o", ["a"], [], [["b"]]]], [["o", ["a"], [], [["b", null, { id: "c" }]]]], [["o", ["a"], ["__proto__"], []]], [["o", ["a"], [], [["b", null], ["b", null]]]]]) assert.equal(patches(ops), false, JSON.stringify(ops));
  assert.equal(patches([["s", ["a"], null], ["d", ["a", "b"]], ["o", ["l"], ["x"], [["y", null], ["z", "y", { id: "z" }]]]]), true);
  const value = {};
  apply(value, [["s", ["constructor", "prototype", "bad"], 1], ["s", ["toString", "bad"], 1]]);
  assert.equal({}.bad, undefined);
});

test("a change keeps what it brought, whatever happens to the document after", () => {
  const ops = [["s", ["a"], { list: [{ id: "x", n: 1 }] }]];
  const value = {};
  apply(value, ops);
  apply(value, [["s", ["a", "list", "x", "n"], 2]]);
  assert.equal(ops[0][2].list[0].n, 1);
});

test("a change taken back leaves the document as it was", () => {
  for (const { name, from, ops } of examples.patches) {
    const value = structuredClone(from);
    const undo = ops.map(op => change(value, op)).filter(Boolean);
    for (const back of undo.reverse()) back();
    assert.deepEqual(value, from, name);
  }
});

test("the time of a change covers what holds it and what it holds", () => {
  const times = stamp({}, [["s", ["nodes", "a", "styles", "width"], "1px"]], 10);
  stamp(times, [["s", ["nodes", "ab"], {}]], 20);
  assert.equal(timeOf(times, ["nodes", "a"]), 10);
  assert.equal(timeOf(times, ["nodes", "a", "styles", "width"]), 10);
  assert.equal(timeOf(times, ["nodes", "a", "styles", "color"]), 0);
  assert.equal(timeOf(times, ["nodes", "ab", "styles"]), 20);
  stamp(times, [["d", ["nodes", "a"]]], 30);
  assert.deepEqual(times, { "nodes\na": 30, "nodes\nab": 20 });
  stamp(times, [["s", ["x"], 1]], 40, 40 + 31 * 24 * 60 * 60 * 1000);
  assert.deepEqual(Object.keys(times), ["x"]);
});

test("everyone's copy ends the same, whatever order edits meet in", () => {
  const random = numbers(7);
  const pick = list => list[random(list.length)];
  for (let round = 0; round < 300; round++) {
    const canvas = { document: { nodes: Object.fromEntries(["a", "b", "c", "d"].map(id => [id, { id, kind: "element", parentId: null, order: 1 }])), roots: ["a", "b", "c", "d"] } };
    const room = structuredClone(canvas);
    const people = [0, 1, 2].map(who => ({ who, agreed: structuredClone(canvas), local: structuredClone(canvas), sent: null, inbox: [] }));
    const atRoom = [];
    const settle = person => {
      if (person.sent) return;
      const ops = diff(person.agreed, person.local);
      if (ops.length) { person.sent = structuredClone(person.local); atRoom.push({ who: person.who, ops: structuredClone(ops) }); }
    };
    const land = (canvas, ops) => { const before = places(canvas, ops); apply(canvas, ops); return repair(canvas, before); };
    const edit = person => {
      const { nodes, roots } = person.local.document;
      const id = pick(Object.keys(nodes).length ? Object.keys(nodes) : ["a"]);
      const kind = random(4);
      const move = [["s", ["document", "nodes", id, "parentId"], pick([null, ...Object.keys(nodes)])]];
      if (kind === 0) land(person.local, [["d", ["document", "nodes", id]]]);
      else if (kind === 1) land(person.local, move);
      else if (kind === 2) { const made = `n${random(1e9)}`; nodes[made] = { id: made, kind: "element", parentId: nodes[id] ? id : null, order: random(9) }; roots.push(made); }
      else if (nodes[id]) nodes[id].order = random(99);
    };
    const serve = () => {
      const { who, ops } = atRoom.shift();
      const fixes = land(room, ops);
      for (const person of people) person.inbox.push({ who, ops: [...ops, ...fixes] });
    };
    const hear = person => {
      const { who, ops } = person.inbox.shift();
      const own = who === person.who;
      const mine = diff(own ? person.sent : person.agreed, person.local);
      apply(person.agreed, ops);
      person.local = structuredClone(person.agreed);
      land(person.local, mine);
      if (own) person.sent = null;
    };
    for (let step = 0; step < 60; step++) {
      const person = pick(people);
      const what = random(4);
      if (what === 0) edit(person);
      else if (what === 1) settle(person);
      else if (what === 2 && atRoom.length) serve();
      else if (person.inbox.length) hear(person);
    }
    for (let quiet = 0; quiet < 40; quiet++) for (const person of people) {
      settle(person);
      while (atRoom.length) serve();
      for (const other of people) while (other.inbox.length) hear(other);
    }
    for (const person of people) { assert.deepEqual(person.agreed, room); assert.ok(same(person.local, room), `round ${round}`); }
  }
});
