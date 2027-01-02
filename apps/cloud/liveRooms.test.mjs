import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import * as Y from "yjs";
import { canvasVersion } from "./documentRoom.mjs";
import { noteWritten } from "./documentMerge.mjs";
import { livePath } from "./liveRooms.mjs";
import { pageVersion, readPage, richLimit, writePage } from "./pageFormat.mjs";
import { setup } from "./spacesFixture.mjs";
import { now } from "./store.mjs";

const quick = { pause: 30, longest: 120, linger: 150, agent: 200 };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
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

test("a long sitting leaves the page's older versions alone", async t => {
  const { f, id, mine } = await two(t, "The original", { ...quick, pause: 1, longest: 2 });
  for (let i = 0; i < 105; i++) {
    mine.write(`typing ${i}`);
    await until("saved", () => mine.saved === mine.count);
  }
  const { versions } = await f.owner.ask("history", { id });
  assert.deepEqual([versions.length, versions.at(-1).revision], [2, 1]);
});

test("an edit the service could not take, or that builds on one, is never confirmed", async t => {
  const { f, id, mine, hers, a } = await two(t, "One\n\nTwo", { ...quick, busyCheck: 0 });
  const { library } = f.app;
  const { admit } = library;
  library.admit = async () => { library.admit = admit; throw new Error("The database is away"); };
  t.mock.method(console, "error", () => {});
  mine.write("One lost\n\nTwo");
  mine.write("One lost\n\nTwo also");
  await until("told", () => mine.notes.some(m => m.t === "refused") && mine.notes.some(m => m.t === "left"));
  await wait(200);
  assert.equal(mine.saved, 0);
  // Entering again brings both.
  const back = await a.enter(id, mine);
  await until("there", () => hers.text() === "One lost\n\nTwo also");
  await until("saved", () => back.saved === back.count);
});

test("a seat whose old connection is half open is taken over, and only by its own person", async t => {
  const { f, mia, id, mine } = await two(t);
  const old = await connect(f, mia), fresh = await connect(f, mia);
  const seat = randomUUID();
  const answer = async who => { await until("an answer", () => who.heard.some(m => m.to === seat)); return who.heard.find(m => m.to === seat).t; };
  old.say({ t: "enter", item: id, seat });
  assert.equal(await answer(old), "room");
  old.ws._socket.pause();
  fresh.say({ t: "enter", item: id, seat });
  assert.equal(await answer(fresh), "room");
  const other = await connect(f, f.owner);
  other.say({ t: "enter", item: id, seat });
  assert.equal(await answer(other), "refused");
  assert.ok(mine.people.has(seat));
  old.ws.terminate();
});

test("a seat that fell silent is told, and nobody is announced who did not get in", async t => {
  const { f, mia, id, mine } = await two(t, "One", { ...quick, seat: 100, ping: 40 });
  await wait(300);
  mine.write("One typed");
  await until("told", () => mine.notes.some(m => m.t === "left"));
  assert.equal(mine.saved, 0);
  const again = await connect(f, mia);
  const seat = randomUUID();
  again.say({ t: "enter", item: id, seat, epoch: mine.epoch, vector: "////////" });
  await until("refused", () => again.heard.some(m => m.t === "refused"));
  assert.ok(!mine.people.has(seat));
});

test("a long send is waited for, and every beat is answered", async t => {
  const { mine, a: me } = await two(t, "One", { ...quick, seat: 100, ping: 40 });
  me.say({ t: "alive" });
  await until("answered", () => me.heard.some(m => m.t === "alive"));
  me.say({ t: "alive", sending: 5_000_000 });
  await wait(20);
  me.ws._socket.pause();
  await wait(400);
  mine.write("One typed");
  me.ws._socket.resume();
  await until("saved", () => mine.saved === 1);
  assert.ok(!mine.notes.some(m => m.t === "left"));
});

test("one workspace's large canvases leave room for the others'", async t => {
  const { f, a: me } = await two(t);
  const data = "x".repeat(7.9 * 1024 * 1024);
  const body = JSON.stringify({ version: 2, document: { nodes: {} }, assets: { one: { data } } });
  const entered = [];
  for (let i = 0; i < 5; i++) {
    const { item } = await f.owner.ask("create", { kind: "canvas", title: "Big", body });
    const seat = randomUUID();
    me.say({ t: "enter", item: item.id, seat, version: canvasVersion });
    entered.push(await until("answered", () => me.heard.find(m => m.to === seat && ["room", "refused"].includes(m.t))));
  }
  assert.deepEqual(entered.map(m => m.status ?? m.t), ["room", "room", "room", "room", 503]);
});

test("a room nobody got into ends, also where its page is refused", async t => {
  const { f, mia, id, mine, hers } = await two(t);
  const { item } = await f.owner.ask("create", { kind: "page", title: "Left", body: "x" });
  const { library } = f.app;
  const { open } = library;
  library.open = async (...args) => { const found = await open(...args); await wait(60); return found; };
  const gone = await connect(f, mia);
  gone.say({ t: "enter", item: item.id, seat: randomUUID() });
  await wait(20);
  gone.ws.terminate();
  await wait(100);
  await until("ended", () => !f.app.live.past(f.workspace, item.id, 1));
  // A letter no document may hold does not keep the others' words out.
  hers.doc.transact(() => hers.doc.getXmlFragment("page").get(0).get(0).insert(0, "\0"), "me");
  await until("there", () => mine.text().includes("\0"));
  mine.write(mine.text().replace("Two", "Two, for hours"));
  await until("saved", () => mine.saved === mine.count);
  assert.equal((await saved(f, id)).body, "One\n\nTwo, for hours\n\nThree");
  mine.leave();
  hers.leave();
  await until("ended too", () => !f.app.live.past(f.workspace, id, 1));
});

test("words the room took are not added again from a draft", async t => {
  const { f, id, mia, mine, hers, b } = await two(t, "One\n\nTwo");
  hers.write("One\n\nTwo\n\nHello wor");
  await until("there", () => mine.text().includes("Hello wor"));
  b.ws.terminate();
  const draft = { id, revision: 1, title: "Plan", body: "One\n\nTwo\n\nHello world", base: { title: "Plan", body: "One\n\nTwo" }, written: [["Hello world", Date.now()]], now: Date.now(), seat: hers.seat, count: 2 };
  assert.deepEqual(await mia.ask("catchUp", { ...draft, held: 0 }), { held: 1 });
  const answer = await mia.ask("catchUp", { ...draft, held: 1, base: { title: "Plan", body: "One\n\nTwo\n\nHello wor" } });
  assert.equal(answer.item.body, "One\n\nTwo\n\nHello world");
  // Its answer was lost, so it is sent once more.
  assert.deepEqual(await mia.ask("catchUp", { ...draft, held: 1 }), { held: 2 });
});

test("the latest of one paragraph is judged by when it was typed, not by the sitting's last save", async t => {
  const { f, id, mia, mine, hers } = await two(t);
  hers.leave();
  mine.write("One\n\nTwo, early\n\nThree");
  await until("saved", () => mine.saved === mine.count);
  await wait(30);
  const at = Date.now();
  await wait(30);
  mine.write("One\n\nTwo, early\n\nThree, late");
  await until("saved", () => mine.saved === mine.count);
  mine.leave();
  await until("ended", () => !f.app.live.past(f.workspace, id, 1));
  const { item } = await mia.ask("catchUp", { id, revision: 1, base: { title: "Plan", body: "One\n\nTwo\n\nThree" }, title: "Plan", body: "One\n\nTwo, by Mia\n\nThree",
    written: [["Two, by Mia", at]], now: Date.now() });
  assert.equal(item.body, "One\n\nTwo, by Mia\n\nThree, late");
});

test("a page typed past what the rich editor holds becomes its source", async t => {
  const { mine, hers } = await two(t, "Start");
  mine.write(Array.from({ length: 2100 }, (_, i) => `Line ${i}`).join("\n\n"));
  await until("both in source", () => mine.form === "source" && hers.form === "source" && mine.ready && hers.ready);
  assert.equal(hers.text(), mine.text());
});

test("a reader that stops reading is let go of", async t => {
  const { f, mia, id, mine } = await two(t, "<b>One</b>", { ...quick, ping: 100, seat: 60000 });
  const stuck = await connect(f, mia);
  const seat = randomUUID();
  stuck.say({ t: "enter", item: id, seat });
  await until("in", () => mine.people.has(seat));
  stuck.ws._socket.pause();
  for (let i = 0; i < 60 && mine.people.has(seat); i++) {
    mine.write(`<b>One</b> ${String(i % 10).repeat(900_000)}`);
    await wait(20);
  }
  await until("gone", () => !mine.people.has(seat));
});

test("closing the service refuses and ends every connection", async t => {
  const { f, mia, a, b } = await two(t);
  const { live } = f.app;
  const { close } = live;
  let late;
  live.close = async () => { await close(); late = await connect(f, mia).catch(() => ({ status: 0 })); };
  const done = f.app.close();
  await until("ended", () => a.closed && b.closed);
  await done;
  assert.notEqual(late?.status, 101);
});

test("a person removed while saying hello hears nothing", async t => {
  const { f, mia, mine } = await two(t);
  const { library } = f.app;
  const { admit } = library;
  library.admit = async (...args) => { const found = await admit(...args); await wait(100); return found; };
  const late = await connect(f, mia);
  await wait(40);
  await f.store.run('DELETE FROM members WHERE workspace=? AND "user"=?', f.workspace, mia.id);
  await f.app.live.recheck(f.workspace);
  await until("closed", () => late.closed);
  assert.ok(!late.heard.some(m => m.t === "hello"));
  mine.write("One secret");
  await wait(100);
  assert.ok(!JSON.stringify(late.heard).includes("secret"));
});
