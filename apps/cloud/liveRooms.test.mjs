import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import * as Y from "yjs";
import { noteWritten } from "./documentMerge.mjs";
import { livePath } from "./liveRooms.mjs";
import { pageVersion, readPage, richLimit, writePage } from "./pageFormat.mjs";
import { setup } from "./spacesFixture.mjs";
import { now } from "./store.mjs";

const quick = { pause: 30, longest: 120, linger: 150, agent: 200 };
const until = async (what, holds) => {
  for (let i = 0; i < 400; i++) {
    const value = await holds();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail(`Never happened: ${what}`);
};

/** One open editor, holding its own copy of the document the way the app does. */
async function connect(f, person, options = {}) {
  const ws = new WebSocket(f.base.replace("http", "ws") + livePath, { headers: { ...person.headers, ...options.headers } });
  const heard = [];
  const status = await new Promise(resolve => {
    ws.on("open", () => resolve(101));
    ws.on("unexpected-response", (_, response) => resolve(response.statusCode));
    ws.on("error", () => {});
  });
  const me = { ws, heard, status, closed: false, say: message => ws.send(JSON.stringify(message)) };
  ws.on("close", code => { me.closed = code; });
  const seats = new Map();
  ws.on("message", bytes => {
    const message = JSON.parse(bytes);
    heard.push(message);
    seats.get(message.to)?.(message);
  });
  if (status !== 101) return me;
  me.say({ t: "hello", workspace: f.workspace, member: person.id, version: pageVersion, ...options.hello });
  me.enter = async (item, from) => {
    const at = { seat: randomUUID(), doc: from?.doc ?? new Y.Doc(), epoch: from?.epoch, count: 0, saved: 0, people: new Map(), notes: [] };
    at.say = state => me.say({ t: "here", seat: at.seat, state });
    at.ask = () => me.say({ t: "enter", item, seat: at.seat, epoch: at.epoch, ...at.epoch && { vector: Buffer.from(Y.encodeStateVector(at.doc)).toString("base64") } });
    at.text = () => readPage(at.doc, at.form);
    at.write = text => writePage(at.doc, at.form, text, "me");
    at.leave = () => me.say({ t: "leave", seat: at.seat });
    const listen = doc => doc.on("update", (update, origin) => {
      if (origin === "them" || me.closed) return;
      me.say({ t: "edit", seat: at.seat, epoch: at.epoch, update: Buffer.from(update).toString("base64"), count: ++at.count });
    });
    if (from) listen(at.doc);
    seats.set(at.seat, message => {
      at.notes.push(message);
      if (message.t === "room") {
        if (!message.same || !from) { at.doc = new Y.Doc(); listen(at.doc); }
        Object.assign(at, { epoch: message.epoch, form: message.form, same: message.same, revision: message.revision });
        at.people = new Map(message.people.map(p => [p.seat, p]));
        const missing = message.same && Y.encodeStateAsUpdate(at.doc, Buffer.from(message.vector, "base64"));
        Y.applyUpdate(at.doc, Buffer.from(message.state, "base64"), "them");
        if (missing) me.say({ t: "edit", seat: at.seat, epoch: at.epoch, update: Buffer.from(missing).toString("base64"), count: ++at.count });
        at.ready = true;
      } else if (message.t === "edit" && message.epoch === at.epoch) Y.applyUpdate(at.doc, Buffer.from(message.update, "base64"), "them");
      else if (message.t === "here") at.people.set(message.seat, message);
      else if (message.t === "gone") at.people.delete(message.seat);
      else if (message.t === "saved") Object.assign(at, { saved: message.count, revision: message.revision });
      else if (message.t === "closed") at.closed = message;
      else if (message.t === "reset") { at.ready = false; at.epoch = undefined; from = undefined; at.ask(); }
    });
    at.ask();
    await until("entered", () => at.ready || at.closed || heard.some(m => m.t === "refused" && m.to === at.seat));
    return at;
  };
  return me;
}

async function two(t, body = "One\n\nTwo\n\nThree", timing = quick) {
  const f = await setup(t, undefined, timing);
  const mia = await f.join("Mia");
  const { item } = await f.owner.ask("create", { kind: "page", title: "Plan", body });
  const a = await connect(f, f.owner), b = await connect(f, mia);
  return { f, mia, id: item.id, a, b, mine: await a.enter(item.id), hers: await b.enter(item.id) };
}
const saved = (f, id) => f.owner.ask("read", { id }).then(r => r.item);

test("two people typing in one page see each other's words, and one version holds the sitting", async t => {
  const { f, id, mine, hers } = await two(t);
  mine.write("One more\n\nTwo\n\nThree");
  hers.write("One\n\nTwo\n\nThree, by Mia");
  await until("both edits everywhere", () => mine.text() === "One more\n\nTwo\n\nThree, by Mia" && hers.text() === mine.text());
  await until("both saved", () => mine.saved === mine.count && hers.saved === hers.count);
  assert.equal((await saved(f, id)).body, "One more\n\nTwo\n\nThree, by Mia");
  for (const word of ["a", "ab", "abc"]) {
    mine.write(`${word}\n\nTwo\n\nThree, by Mia`);
    await until("saved", () => mine.saved === mine.count);
  }
  mine.doc.transact(() => mine.doc.getMap("meta").set("title", "Roadmap"), "me");
  await until("the title", () => hers.doc.getMap("meta").get("title") === "Roadmap");
  await until("saved", () => mine.saved === mine.count);
  const { versions } = await f.owner.ask("history", { id });
  assert.deepEqual([versions.length, versions[0].title, versions.at(-1).revision], [2, "Roadmap", 1]);
});

test("people are seen where they are, and gone when they leave or drop", async t => {
  const { f, id, mia, a, mine, hers, b } = await two(t);
  await until("Mia is here", () => mine.people.size === 1);
  assert.deepEqual([...hers.people.values()].map(p => p.name), ["Olive"]);
  hers.say({ caret: [1, 2] });
  await until("her caret", () => mine.people.get(hers.seat)?.state?.caret[1] === 2);
  const again = await connect(f, mia);
  const other = await again.enter(id);
  assert.deepEqual(other.people.get(hers.seat).state, { caret: [1, 2] });
  other.leave();
  await until("one of two windows closed", () => mine.people.size === 1);
  b.ws.terminate();
  await until("the connection dropped", () => mine.people.size === 0);
  hers.say = null;
  a.say({ t: "here", seat: mine.seat, state: { big: "x".repeat(5000) } });
  await until("an oversized selection is refused", () => a.heard.some(m => m.t === "refused" && m.to === mine.seat));
});

test("a dropped connection finds the same document, and an old one starts afresh", async t => {
  const { f, id, mia, mine, hers, b } = await two(t);
  b.ws.terminate();
  await until("gone", () => b.closed);
  hers.write("One\n\nTwo offline\n\nThree");
  mine.write("One\n\nTwo\n\nThree meanwhile");
  await until("saved", () => mine.saved === mine.count);
  const back = await connect(f, mia);
  const soon = await back.enter(id, hers);
  assert.equal(soon.same, true);
  await until("both", () => mine.text() === "One\n\nTwo offline\n\nThree meanwhile" && soon.text() === mine.text());
  const old = await back.enter(id, { doc: soon.doc, epoch: randomUUID() });
  assert.equal(old.same, false);
  assert.equal(old.text(), mine.text());
});

test("what was written last offline stays, and the other is in the history", async t => {
  const { f, id, mia, mine, b, hers } = await two(t);
  hers.leave();
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const base = { title: "Plan", body: "One\n\nTwo\n\nThree" };
  const offline = new Map();
  noteWritten(offline, base.body, "One\n\nTwo, offline first\n\nThree", Date.now());
  await wait(20);
  mine.write("One, online\n\nTwo, online later\n\nThree");
  await until("saved", () => mine.saved === mine.count);
  await wait(20);
  const body = "One\n\nTwo, offline first\n\nThree, offline last";
  noteWritten(offline, "One\n\nTwo, offline first\n\nThree", body, Date.now());
  const { item } = await mia.ask("catchUp", { id, revision: 1, base, title: "Plan", body, written: [...offline], now: Date.now() });
  assert.equal(item.body, "One, online\n\nTwo, online later\n\nThree, offline last");
  await until("the room has it", () => mine.text() === item.body);
  const { versions } = await mia.ask("history", { id });
  assert.equal((await mia.ask("read", { id, version: versions[1].revision })).item.body, body);
  await mia.ask("catchUp", { id, revision: 1, base, title: "Plan", body: "x", written: [["x"]], now: 1 }, 400);
  void b;
});

test("an agent's edit joins what people are typing, under its own name", async t => {
  const { f, id, mine, hers, mia } = await two(t);
  mine.write("One, typed just now\n\nTwo\n\nThree");
  await until("arrived", () => hers.text().startsWith("One, typed"));
  const read = (await mia.ask("read", { id, agent: "Claude" })).item;
  assert.equal(read.body, "One, typed just now\n\nTwo\n\nThree");
  mine.write("One, typed after the read\n\nTwo\n\nThree");
  await until("arrived", () => hers.text().includes("after the read"));
  await mia.ask("update", { id, revision: read.revision, body: read.body.replace("Three", "Three, by the agent"), agent: "Claude" });
  await until("joined", () => mine.text() === "One, typed after the read\n\nTwo\n\nThree, by the agent");
  const agent = mine.notes.find(m => m.t === "here" && m.agent);
  assert.deepEqual([agent.name, agent.agent], ["Mia", "Claude"]);
  assert(mine.notes.some(m => m.t === "edit" && m.by === agent.seat));
  await until("it leaves", () => ![...mine.people.values()].some(p => p.agent));
  assert.equal((await saved(f, id)).body, mine.text());
});

test("a restored version arrives in the open page, and a removed page closes", async t => {
  const { f, id, mine, hers } = await two(t);
  mine.write("Gone wrong");
  await until("saved", () => mine.saved === mine.count);
  await f.owner.ask("restore", { id, revision: mine.revision, version: 1 });
  await until("restored", () => hers.text() === "One\n\nTwo\n\nThree" && mine.text() === hers.text());
  await f.owner.ask("trash", { id, trashed: true, revision: (await saved(f, id)).revision });
  await until("closed", () => mine.closed && hers.closed);
  assert.equal(mine.closed.status, 404);
});

test("whoever is removed, signed out or from elsewhere is not in the room", async t => {
  const { f, id, mia, b, hers, mine } = await two(t);
  assert.equal((await connect(f, { headers: {} })).status, 401);
  assert.equal((await connect(f, mia, { headers: { origin: "https://example.test" } })).status, 403);
  const eve = await f.person("Eve");
  const outside = await connect(f, eve);
  await until("refused", () => outside.closed);
  const stale = await connect(f, mia, { hello: { version: pageVersion + 1 } });
  await until("refused", () => stale.closed);
  assert.equal(stale.heard[0].status, 426);
  await f.store.run('DELETE FROM members WHERE workspace=? AND "user"=?', f.workspace, mia.id);
  await f.app.live.recheck(f.workspace);
  await until("removed", () => b.closed);
  assert.equal(mine.people.has(hers.seat), false);
  const signedIn = await connect(f, f.owner);
  const extra = await signedIn.enter(id);
  await fetch(f.base + "/api/auth/sign-out", { method: "POST", headers: { ...f.owner.headers, origin: "tauri://localhost", "content-type": "application/json" }, body: "{}" });
  await until("signed out", () => signedIn.closed);
  assert(extra);
});

test("a page the rich editor cannot hold is shared as its source, and back", async t => {
  const { f, id, a, mine, hers } = await two(t, "Plain");
  const change = async (after, form) => {
    a.say({ t: "turn", seat: mine.seat, epoch: mine.epoch, before: mine.text(), after });
    await until(form, () => mine.ready && hers.ready && mine.form === form && hers.form === form && hers.text() === after);
  };
  await change("Plain <b>bold</b>", "source");
  hers.write("Plain <b>bolder</b> 😀");
  await until("typed in source", () => mine.text() === "Plain <b>bolder</b> 😀");
  await change("Plain again", "rich");
  await until("saved", async () => (await saved(f, id)).body === "Plain again");
  const long = await f.owner.ask("create", { kind: "page", title: "Long", body: "word ".repeat(richLimit / 5 + 1) });
  assert.equal((await a.enter(long.item.id)).form, "source");
});

test("opening a page or respelling it is no edit", async t => {
  const body = "* one\n* two\n\n__bold__  \n\n\nend\n";
  const { f, id, mine, hers } = await two(t, body);
  await f.owner.ask("read", { id });
  mine.leave();
  hers.leave();
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.deepEqual([(await saved(f, id)).revision, (await saved(f, id)).body], [1, body]);
});

test("words typed while the database is away are saved once it is back", async t => {
  const { f, id, mine, hers } = await two(t);
  const { settle } = f.app.library;
  f.app.library.settle = async () => { throw new Error("away"); };
  mine.write("One, kept\n\nTwo\n\nThree");
  await until("told", () => hers.notes.some(m => m.t === "unsaved"));
  f.app.library.settle = settle;
  await until("saved", () => mine.saved === mine.count);
  assert.equal((await saved(f, id)).body, "One, kept\n\nTwo\n\nThree");
});

test("something no editor can hold is taken out for everyone, and the words stay", async t => {
  const { f, id, mine, hers } = await two(t);
  mine.doc.transact(() => {
    mine.doc.getXmlFragment("page").insert(0, [new Y.XmlElement("nonsense")]);
  }, "me");
  await until("saved", () => mine.saved === mine.count);
  const plain = "<paragraph>One</paragraph><paragraph>Two</paragraph><paragraph>Three</paragraph>";
  await until("gone", () => [mine, hers].every(one => one.doc.getXmlFragment("page").toString() === plain));
  assert.equal((await saved(f, id)).revision, 1);
});

test("a lapsed plan ends the connection", async t => {
  const { f, a, b } = await two(t);
  await f.store.run("UPDATE workspaces SET expires=? WHERE id=?", now() - 10, f.workspace);
  await f.app.live.recheck(f.workspace);
  await until("out", () => a.closed && b.closed);
  assert(a.heard.some(m => m.t === "refused" && m.status));
});
