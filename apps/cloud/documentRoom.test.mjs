import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import { places, repair } from "./canvasTree.mjs";
import { canvasVersion } from "./documentRoom.mjs";
import { apply, diff } from "./jsonPatch.mjs";
import { livePath } from "./liveRooms.mjs";
import { pageVersion } from "./pageFormat.mjs";
import { setup } from "./spacesFixture.mjs";

const quick = { pause: 30, longest: 120, linger: 150, agent: 200 };
const until = async (what, holds) => {
  for (let i = 0; i < 600; i++) {
    const value = await holds();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail(`Never happened: ${what}`);
};
const layer = (id, parentId = null, styles = {}) => ({ kind: "element", id, parentId, order: 1, namespace: "html", tag: "div", styles });
const board = nodes => JSON.stringify({ version: 2, editor: "design", comments: [], grids: {}, assets: {}, pictures: {},
  document: { model: "web", nodes: Object.fromEntries(nodes.map(node => [node.id, node])), roots: nodes.filter(n => !n.parentId).map(n => n.id) } });

const thread = id => ({ id, anchor: "", label: "", status: "open", markup: "[]", createdAt: 1, updatedAt: 1, messages: [] });

/** An open canvas, joining edits the way the engine does. */
class Copy {
  constructor(me, item) { Object.assign(this, { me, item, seat: randomUUID(), count: 0, heard: [], people: new Map(), agreed: null, local: null, sent: null, seq: 0, saved: 0 }); }
  say(t, data) { this.me.ws.send(JSON.stringify({ t, seat: this.seat, ...data })); }
  enter(extra) { this.ready = false; this.say("enter", { item: this.item, version: canvasVersion, ...(this.epoch && { epoch: this.epoch, seq: this.seq }), ...extra }); }
  node(id) { return this.local.document.nodes[id]; }
  change(edit, extra) { edit(this.local); this.push(extra); }
  push(extra) {
    if (this.sent || !this.ready) return;
    const ops = diff(this.agreed, this.local);
    if (!ops.length) return;
    this.sent = { ops, count: ++this.count };
    this.say("edit", { epoch: this.epoch, count: this.count, ops, ...extra });
  }
  land({ seq, ops }) {
    const before = structuredClone(this.agreed);
    apply(this.agreed, ops);
    const mine = diff(before, this.local);
    this.local = structuredClone(this.agreed);
    const stood = places(this.local, mine);
    apply(this.local, mine);
    repair(this.local, stood);
    this.seq = seq;
  }
  acked({ seq, fix }) {
    const base = structuredClone(this.agreed);
    apply(base, this.sent.ops);
    this.agreed = structuredClone(base);
    apply(this.agreed, fix);
    const mine = diff(base, this.local);
    if (fix.length) { this.local = structuredClone(this.agreed); apply(this.local, mine); }
    [this.seq, this.sent] = [seq, null];
  }
  hear(message) {
    this.heard.push(message);
    if (message.t === "room") {
      this.same = !!message.edits;
      if (message.body) {
        const { written, ...value } = message.body;
        const mine = this.agreed ? diff(this.agreed, this.local) : [];
        [this.agreed, this.local, this.sent] = [value, structuredClone(value), null];
        apply(this.local, mine);
      } else {
        for (const edit of message.edits) {
          // Its own, taken with the answer lost. What the service made of it comes along.
          if (edit.from === this.seat && edit.count === this.sent?.count) this.acked({ seq: edit.seq, fix: edit.ops.slice(this.sent.ops.length) });
          else this.land(edit);
        }
        this.sent = null;
      }
      [this.epoch, this.seq, this.ready] = [message.epoch, message.seq, true];
      this.people = new Map(message.people.map(p => [p.seat, p]));
      this.push();
    } else if (message.t === "edit") this.land(message), this.push();
    else if (message.t === "ack") this.acked(message), this.push();
    else if (message.t === "saved") this.saved = message.seq;
    else if (message.t === "here") this.people.set(message.seat, message);
    else if (message.t === "gone") this.people.delete(message.seat);
  }
}
async function connect(f, person) {
  const ws = new WebSocket(f.base.replace("http", "ws") + livePath, { headers: person.headers });
  const me = { ws, copies: new Map(), copy: item => { const copy = new Copy(me, item); me.copies.set(copy.seat, copy); return copy; } };
  ws.on("message", bytes => { const message = JSON.parse(bytes); me.copies.get(message.to)?.hear(message); });
  await new Promise(resolve => ws.on("open", resolve));
  ws.send(JSON.stringify({ t: "hello", workspace: f.workspace, member: person.id, version: pageVersion }));
  return me;
}
async function two(t, nodes = [layer("a"), layer("b")], timing = quick) {
  const f = await setup(t, undefined, timing);
  const mia = await f.join("Mia");
  const { item } = await f.owner.ask("create", { kind: "canvas", title: "Home", body: board(nodes) });
  const open = async person => {
    const copy = (await connect(f, person)).copy(item.id);
    copy.enter();
    await until("entered", () => copy.ready);
    return copy;
  };
  return { f, mia, id: item.id, open, mine: await open(f.owner), hers: await open(mia) };
}
const settled = (...copies) => until("all alike", () => copies.every(c => !c.sent && c.ready) && copies.every(c => JSON.stringify(sorted(c.local)) === JSON.stringify(sorted(copies[0].local))));
const sorted = value => Array.isArray(value) ? value.map(sorted) : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map(k => [k, sorted(value[k])])) : value;
const saved = async (f, id) => (await f.owner.ask("read", { id })).item;

test("two people draw on one canvas, and what they made is saved", async t => {
  const { f, id, mine, hers } = await two(t);
  mine.change(c => { c.document.nodes.a.styles.width = "10px"; });
  hers.change(c => { c.document.nodes.c = layer("c", "b"); });
  await until("both edits everywhere", () => hers.node("a").styles.width === "10px" && mine.node("c"));
  await settled(mine, hers);
  await until("saved", () => mine.saved === 2 && hers.saved === 2);
  const { body, title, editor } = await saved(f, id);
  assert.deepEqual([JSON.parse(body).document.nodes.a.styles.width, JSON.parse(body).document.nodes.c.parentId, title], ["10px", "b", "Home"]);
  assert.ok(editor);
  assert.equal(Object.keys(JSON.parse(body).written).length, 2);
});

test("the later of two edits of one thing shows for both", async t => {
  const { mine, hers } = await two(t);
  mine.change(c => { c.document.nodes.a.styles.width = "1px"; });
  hers.change(c => { c.document.nodes.a.styles.width = "2px"; });
  await until("one of them", () => mine.seq === 2 && hers.seq === 2);
  await settled(mine, hers);
  const last = mine.heard.find(m => m.t === "ack").seq === 2 ? "1px" : "2px";
  assert.equal(hers.node("a").styles.width, last);
});

test("two frames each moved into the other stay a tree for everyone", async t => {
  const { f, id, mine, hers } = await two(t);
  mine.change(c => { c.document.nodes.a.parentId = "b"; });
  hers.change(c => { c.document.nodes.b.parentId = "a"; });
  await until("both", () => mine.seq === 2 && hers.seq === 2);
  await settled(mine, hers);
  const { a, b } = mine.local.document.nodes;
  assert.equal([a.parentId, b.parentId].filter(Boolean).length, 1);
  await until("saved", () => mine.saved === 2);
  assert.equal(JSON.parse((await saved(f, id)).body).document.nodes.a.parentId, a.parentId);
});

test("a dropped connection comes back to what it missed, and its own edit counts once", async t => {
  const { f, mia, mine, hers } = await two(t, [layer("a"), layer("b")], { ...quick, linger: 5000 });
  for (const [i, arrived] of [true, false].entries()) {
    const before = mine.seq;
    hers.hear = () => {};
    hers.change(c => { c.document.nodes.b.styles.top = `${i}px`; });
    if (arrived) await until("taken", () => mine.seq === before + 1);
    hers.me.ws.terminate();
    await until("gone", () => mine.people.size === 0);
    mine.change(c => { c.document.nodes.a.styles.left = `${i}px`; });
    await until("taken", () => !mine.sent);
    delete hers.hear;
    // One that never got there: the service took it in the same breath, so this copy forgets having sent it.
    if (!arrived) hers.sent = { ...hers.sent, count: 99 };
    hers.me = await connect(f, mia);
    hers.me.copies.set(hers.seat, hers);
    hers.enter();
    await until("back", () => hers.ready);
    assert.ok(hers.same, "only what it missed");
    await settled(mine, hers);
    assert.deepEqual([mine.node("b").styles.top, hers.node("a").styles.left], [`${i}px`, `${i}px`]);
  }
});

test("what was drawn offline is as old as it is", async t => {
  const { f, mine, hers, open } = await two(t);
  const hour = 60 * 60 * 1000;
  const key = ["document", "nodes", "a", "styles", "width"].join("\n");
  mine.change(c => { c.document.nodes.a.styles.width = "1px"; }, { now: Date.now() - 5000, late: { [key]: Date.now() - 5000 - hour, other: 1 } });
  await until("hers", () => hers.node("a").styles.width === "1px");
  const { late, at } = hers.heard.find(m => m.t === "edit");
  assert.deepEqual(Object.keys(late), [key]);
  assert.ok(Math.abs(at - hour - late[key]) < 2000, "its own clock is allowed for");
  const third = await open(f.owner);
  assert.equal(third.heard.find(m => m.t === "room").body.written[key], late[key]);
});

test("an agent is one of the people, where it draws, until it has been quiet", async t => {
  const { mine, hers } = await two(t);
  mine.change(c => { c.document.nodes.c = layer("c", "a"); }, { agent: "Claude" });
  const agent = await until("the agent", () => [...hers.people.values()].find(p => p.agent));
  assert.deepEqual([agent.agent, agent.name, agent.state], ["Claude", "Olive", { sel: ["c"] }]);
  assert.equal(hers.heard.find(m => m.t === "edit").by, agent.seat);
  await until("quiet", () => ![...hers.people.values()].some(p => p.agent));
});

test("what would break the canvas is refused and its seat enters again", async t => {
  const { f, mine, hers, open } = await two(t);
  const refused = [
    [["s", ["version"], 9]], [["s", ["document"], {}]], [["d", ["document", "nodes"]]], [["s", ["document", "nodes", "a"], null]],
    [["s", ["document", "nodes", "a", "parentId"], 4]], [["s", ["document", "nodes", "a"], layer("b")]], [["s", ["written", "x"], 1]], [["x", ["comments"]]], [],
    [["d", ["document", "nodes", "a", "kind"]]], [["s", ["document", "nodes", "a", "styles"], 5]], [["s", ["document", "nodes", "a", "styles", "width"], 5]],
    [["d", ["document", "roots"]]], [["s", ["document", "schemaVersion"], 999]], [["s", ["document", "nodes", "c"], { id: "c", kind: "element" }]],
    [["s", ["document", "stylesheets"], { x: { id: "x" } }]], [["o", ["comments"], [], [["t", null, { id: "t" }]]]], [["s", ["grids", "a"], [{ spacing: -1 }]]], [["s", ["assets", "a"], {}]],
    [["s", ["pictures", "deep"], JSON.parse(`${'{"a":'.repeat(120)}1${"}".repeat(120)}`)]],
    Array.from({ length: 130 }, (_, i) => ["s", ["document", "nodes", `n${i}`], layer(`n${i}`, i ? `n${i - 1}` : null)]),
    // The first change is fine by itself, and goes with the second.
    [["s", ["document", "nodes", "a", "styles", "width"], "9px"], ["d", ["document", "nodes", "b", "order"]]],
  ];
  for (const [i, ops] of refused.entries()) {
    mine.say("edit", { epoch: mine.epoch, count: 100 + i, ops });
    await until("refused", () => mine.heard.filter(m => m.t === "refused").length === i + 1);
    mine.enter();
    await until("back", () => mine.ready);
  }
  mine.say("edit", { epoch: mine.epoch, count: 200, ops: [["s", ["comments", "x", "body"], 1]], agent: "" });
  await until("refused", () => mine.heard.filter(m => m.t === "refused").length === refused.length + 1);
  assert.equal(hers.seq, 0);
  assert.deepEqual((await open(f.owner)).local.document.nodes, { a: layer("a"), b: layer("b") });
  const old = mine.me.copy(mine.item);
  old.enter({ version: canvasVersion + 1 });
  assert.equal((await until("told", () => old.heard[0])).status, 426);
});

test("a canvas too large to share says so, and can be made smaller", async t => {
  const { mine, hers } = await two(t);
  const picture = "x".repeat(5 * 1024 * 1024);
  mine.change(c => { c.assets.one = { data: picture }; });
  await until("one picture", () => hers.local.assets.one);
  mine.change(c => { c.assets.two = { data: picture }; });
  assert.equal((await until("told", () => mine.heard.find(m => m.t === "refused"))).status, 413);
  mine.sent = null;
  delete mine.local.assets.two;
  mine.enter();
  await until("back", () => mine.ready);
  mine.change(c => { delete c.assets.one; c.assets.two = { data: picture }; });
  await until("the other", () => hers.local.assets.two && !hers.local.assets.one);
});

test("a canvas that is nearly full refuses what would not be saved, and keeps the rest", async t => {
  const { f, id, mine, hers } = await two(t);
  mine.change(c => { c.assets.one = { data: "x".repeat(8 * 1024 * 1024 - 2000) }; });
  await until("nearly full", () => hers.local.assets.one);
  for (let i = 0; i < 40 && !mine.heard.some(m => m.t === "refused"); i++) {
    mine.change(c => { c.document.nodes.a.styles[`--note-${i}`] = "y".repeat(200); });
    await until("answered", () => !mine.sent || mine.heard.some(m => m.t === "refused"));
  }
  assert.equal(mine.heard.find(m => m.t === "refused").status, 413);
  hers.change(c => { c.document.nodes.a.styles = {}; });
  await until("smaller", () => !hers.sent);
  await until("saved", () => hers.saved === hers.seq);
  assert.ok(!hers.heard.some(m => m.t === "unsaved"));
  assert.deepEqual(JSON.parse((await saved(f, id)).body).document.nodes.a.styles, {});
});

test("one edit cannot hold up the service", async t => {
  const { mine } = await two(t);
  const ids = Array.from({ length: 24000 }, (_, i) => `n${i}`);
  const comments = ids.map((id, i) => [id, i ? ids[i - 1] : null, thread(id)]);
  mine.hear = message => mine.heard.push(message);
  const answers = () => mine.heard.filter(m => m.t === "refused" || m.t === "ack");
  const began = process.cpuUsage();
  for (const [i, ops] of [
    [["o", ["comments"], [], comments]],
    Array.from({ length: 20000 }, () => ["o", ["comments"], [], []]),
    ids.map((id, i) => ["s", ["document", "nodes", id], layer(id, ids[(i + 1) % ids.length])]),
  ].entries()) {
    mine.say("edit", { epoch: mine.epoch, count: i + 1, ops });
    await until("answered", () => answers().length > i);
    const from = mine.heard.length;
    mine.enter();
    await until("back", () => mine.heard.slice(from).some(m => m.t === "room"));
  }
  assert.equal(answers()[0].t, "ack");
  assert.equal(answers()[1].t, "refused");
  // Its own time and not the clock's, which also runs while other suites have the processor.
  const { user } = process.cpuUsage(began);
  assert.ok(user < 5e6, `${Math.round(user / 1000)} ms`);
});

test("a canvas without some of its parts keeps what is added to them", async t => {
  const { f, mia } = await two(t);
  const { comments, grids, assets, pictures, ...bare } = JSON.parse(board([layer("a")]));
  const { item } = await f.owner.ask("create", { kind: "canvas", title: "Bare", body: JSON.stringify(bare) });
  const copy = (await connect(f, mia)).copy(item.id);
  copy.enter();
  await until("entered", () => copy.ready);
  copy.change(c => { c.comments.push(thread("t")); });
  await until("saved", () => copy.saved === 1);
  assert.equal(JSON.parse((await saved(f, item.id)).body).comments[0].id, "t");
});

test("a canvas renamed before anybody drew is saved and its room ends", async t => {
  const { f, id, mine, hers } = await two(t);
  await f.owner.raw("update", { id, revision: (await saved(f, id)).revision, title: "Landing" });
  await until("told", () => mine.heard.some(m => m.t === "saved"));
  const { body, revision } = await saved(f, id);
  await f.owner.raw("update", { id, revision, body: JSON.stringify({ ...JSON.parse(body), comments: [thread("t")] }) });
  await until("everywhere", () => [mine, hers].every(c => c.local.comments.length));
  await until("saved", () => mine.saved === mine.seq && hers.saved === hers.seq);
  assert.ok(![mine, hers].some(c => c.heard.some(m => m.t === "unsaved")));
});

test("a canvas renamed while open keeps its name and its edits", async t => {
  const { f, id, mine, hers } = await two(t);
  mine.change(c => { c.document.nodes.a.styles.width = "3px"; });
  await until("seen", () => hers.seq === 1);
  const before = await saved(f, id);
  await f.owner.ask("update", { id, revision: before.revision, title: "Landing" });
  hers.change(c => { c.document.nodes.b.styles.width = "4px"; });
  await until("saved", () => mine.saved === 2);
  const after = await saved(f, id);
  assert.equal(after.title, "Landing");
  assert.deepEqual(["a", "b"].map(n => JSON.parse(after.body).document.nodes[n].styles.width), ["3px", "4px"]);
});

test("a body written past the room joins what the room holds", async t => {
  const { f, id, mine, hers } = await two(t);
  const before = await saved(f, id);
  const body = JSON.parse(before.body);
  body.document.nodes.b.styles.height = "9px";
  mine.change(c => { c.document.nodes.a.styles.width = "3px"; });
  await f.owner.raw("update", { id, revision: before.revision, body: JSON.stringify(body) });
  const now = await saved(f, id);
  if (JSON.parse(now.body).document.nodes.b.styles.height !== "9px") {
    // The room's save came first, so the write has to start from it, as any writer's would.
    const fresh = JSON.parse(now.body);
    fresh.document.nodes.b.styles.height = "9px";
    await f.owner.ask("update", { id, revision: now.revision, body: JSON.stringify(fresh) });
  }
  await until("everywhere", () => [mine, hers].every(c => c.node("b").styles.height === "9px" && c.node("a").styles.width === "3px"));
});

test("a full workspace keeps the edits on screen and saves them once there is room", async t => {
  const { f, id, mine, hers } = await two(t);
  await f.store.run("INSERT INTO space_files(workspace,id,item,name,size,sha256,created) VALUES(?,?,?,?,?,?,?)", f.workspace, "big", id, "big", 10e9, "x", 0);
  mine.change(c => { c.document.nodes.a.styles.color = "red"; });
  await until("told", () => hers.heard.some(m => m.t === "unsaved" && /storage is full/.test(m.message)));
  assert.equal(hers.node("a").styles.color, "red");
  await f.store.run("DELETE FROM space_files WHERE id='big'");
  hers.change(c => { c.document.nodes.b.styles.color = "blue"; });
  await until("saved", () => mine.saved === 2);
  assert.equal(JSON.parse((await saved(f, id)).body).document.nodes.a.styles.color, "red");
});

test("three people drawing at random, one of them dropping out, end with one canvas", async t => {
  const ids = [..."abcdefgh"];
  const { f, id, mine, hers, open, mia } = await two(t, ids.map(name => layer(name)));
  const copies = [mine, hers, await open(mia)];
  let seed = 7;
  const pick = list => list[(seed = (seed * 1103515245 + 12345) % 2147483648) % list.length];
  for (let round = 0; round < 120; round++) {
    const copy = pick(copies);
    copy.change(c => {
      const { nodes } = c.document;
      const names = Object.keys(nodes);
      const one = pick(names) ?? "a";
      const what = pick(["style", "style", "move", "add", "delete", "comment"]);
      if (what === "style" && nodes[one]) nodes[one].styles[pick(["width", "top"])] = `${round}px`;
      if (what === "add") nodes[`n${round}`] = layer(`n${round}`, pick([null, one]));
      if (what === "move" && nodes[one]) { const to = pick([null, ...names.filter(n => n !== one && nodes[n].parentId === null)]); nodes[one].parentId = to; }
      if (what === "delete" && names.length > 4) { const gone = [one]; while (gone.length) { const n = gone.pop(); delete nodes[n]; gone.push(...Object.keys(nodes).filter(k => nodes[k].parentId === n)); } }
      if (what === "comment") c.comments.push(thread(`t${round}`));
      repair(c, new Map());
    });
    if (round % 40 === 39) {
      const dropped = copies[2];
      dropped.say("leave", {});
      dropped.ready = false;
      dropped.enter();
    }
    if (round % 7 === 0) await new Promise(resolve => setTimeout(resolve, 5));
  }
  await settled(...copies);
  const { nodes } = mine.local.document;
  for (const node of Object.values(nodes)) assert.ok(node.parentId == null || nodes[node.parentId]);
  await until("saved", () => copies.every(c => c.saved === c.seq));
  const { written, ...body } = JSON.parse((await saved(f, id)).body);
  assert.deepEqual(body, mine.local);
  assert.ok(copies[2].same, "it came back to what it missed alone");
});
