import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { forget, kept, notify } from "./inbox.mjs";
import { setup } from "./spacesFixture.mjs";

async function fixture(t) {
  const f = await setup(t);
  const mia = await f.join("Mia"), sam = await f.join("Sam");
  const { item } = await f.owner.ask("create", { kind: "page", title: "Plan", body: "" });
  const rows = async member => (await f.store.all("SELECT kind,target,title,excerpt,actor,source FROM inbox WHERE workspace=? AND member=? ORDER BY id",
    f.workspace, member.id)).map(row => ({ ...row }));
  const comment = (members, more = {}) => notify(f.store, { workspace: f.workspace, members: members.map(m => m.id), actor: f.owner.id,
    kind: "comment", target: item.id, title: "Plan", excerpt: "Looks good", source: "comment:1", ...more });
  return { f, mia, sam, item, rows, comment };
}

/** Calls the Inbox over HTTP as `who`. */
async function call(f, who, data, status = 200) {
  const response = await fetch(f.base + "/inbox", { method: "POST", headers: { ...who.headers, "content-type": "application/json" },
    body: JSON.stringify({ workspace: f.workspace, ...data }) });
  const body = await response.json();
  assert.equal(response.status, status, JSON.stringify(body));
  return body;
}

test("a notification reaches each member once, and never the person who caused it", async t => {
  const { f, mia, sam, item, rows, comment } = await fixture(t);
  assert.deepEqual(await comment([mia, mia, f.owner, sam]), [mia.id, sam.id]);
  assert.deepEqual(await rows(mia), [{ kind: "comment", target: item.id, title: "Plan", excerpt: "Looks good", actor: f.owner.id, source: "comment:1" }]);
  assert.deepEqual(await rows(f.owner), []);
  // A retry, and the reply that also mentioned her.
  assert.deepEqual(await comment([mia, sam]), []);
  assert.deepEqual(await comment([mia], { kind: "mention" }), []);
  assert.deepEqual(await comment([mia], { source: "comment:2" }), [mia.id]);
  assert.equal((await rows(mia)).length, 2);
});

test("people outside the workspace and targets that are gone raise nothing", async t => {
  const { f, mia, item, rows, comment } = await fixture(t);
  const otto = await f.person("Otto");
  assert.deepEqual(await comment([otto, { id: "nobody" }]), []);
  assert.deepEqual(await comment([mia], { target: randomUUID() }), []);
  assert.deepEqual(await comment([mia], { kind: "issue" }), [], "a page is not an issue");
  await f.owner.ask("trash", { id: item.id, trashed: true });
  assert.deepEqual(await comment([mia]), []);
  const { id } = await f.store.create("Other", otto.id);
  assert.deepEqual(await comment([otto], { workspace: id }), [], "the page belongs to another workspace");
  assert.deepEqual(await comment([mia], { kind: "share_thread", target: "share-1", title: "Fix login" }), [mia.id]);
  await assert.rejects(comment([mia], { kind: "poke" }), /Unknown notification/);
  assert.equal((await rows(mia)).length, 1);
});

test("a notification lands with the change that caused it or not at all", async t => {
  const { f, mia, rows, comment } = await fixture(t);
  await assert.rejects(f.store.atomic(async () => {
    await comment([mia]);
    throw new Error("The comment failed.");
  }), /comment failed/);
  assert.deepEqual(await rows(mia), []);
  await f.store.atomic(() => comment([mia]));
  assert.equal((await rows(mia)).length, 1);
});

test("losing an item or the workspace removes its rows", async t => {
  const { f, mia, sam, rows, comment } = await fixture(t);
  const share = { kind: "share_atom", target: "atom-1", title: "Buildie", source: "share:1" };
  await comment([mia, sam]);
  await comment([mia, sam], share);
  await forget(f.store, { workspace: f.workspace, target: "atom-1", members: [sam.id] });
  assert.deepEqual([(await rows(mia)).length, (await rows(sam)).length], [2, 1]);
  await forget(f.store, { workspace: f.workspace, target: "atom-1" });
  assert.deepEqual((await rows(mia)).map(row => row.kind), ["comment"]);
  await comment([mia], share);
  await f.store.removeMember(f.workspace, mia.id);
  assert.deepEqual(await rows(mia), []);
  assert.equal((await rows(sam)).length, 1);
});

test("text is cut to a line, and only the newest rows are kept", async t => {
  const { f, mia, sam, rows, comment } = await fixture(t);
  await comment([sam], { title: " ", excerpt: "One\n\n two\0 " + "x".repeat(400) });
  const [row] = await rows(sam);
  assert.deepEqual([row.title, row.excerpt.length, row.excerpt.startsWith("One two x")], ["Untitled", 240, true]);
  await f.store.atomic(async () => {
    for (let i = 0; i < kept + 3; i++) await comment([mia], { source: "comment:" + i });
  });
  const left = await rows(mia);
  assert.deepEqual([left.length, left[0].source], [kept, "comment:3"]);
  assert.equal((await rows(sam)).length, 1);
});

test("the list says who, what and when, and reading is the member's own", async t => {
  const { f, mia, sam, item, comment } = await fixture(t);
  await comment([mia, sam]);
  await comment([mia], { kind: "share_thread", target: "share-1", title: "Fix login", source: "share:1", excerpt: undefined });
  const first = await call(f, mia, { command: "list" });
  assert.deepEqual(first.rows.map(({ id, created, ...row }) => row), [
    { kind: "share_thread", target: "share-1", title: "Fix login", excerpt: "", source: "share:1", unread: true, actor: { id: f.owner.id, name: "Olive" } },
    { kind: "comment", target: item.id, title: "Plan", excerpt: "Looks good", source: "comment:1", unread: true, actor: { id: f.owner.id, name: "Olive" } },
  ]);
  assert.ok(Math.abs(first.rows[0].created - Date.now() / 1000) < 60);
  assert.deepEqual(await call(f, mia, { command: "list", known: first.version }), { unchanged: true, version: first.version });
  // Someone else's row id changes nothing for them.
  await call(f, sam, { command: "read", ids: first.rows.map(row => row.id) });
  assert.equal((await call(f, sam, { command: "list" })).rows[0].unread, true);
  await call(f, mia, { command: "read", ids: [first.rows[1].id] });
  assert.deepEqual((await call(f, mia, { command: "list" })).rows.map(row => row.unread), [true, false]);
  for (const ids of [undefined, [1], ["x"], ["board:1"], Array(401).fill("1")]) await call(f, mia, { command: "read", ids }, 400);
  await call(f, mia, { command: "other" }, 400);
});

test("rows leave with the page, and with access to the workspace", async t => {
  const { f, mia, item, rows, comment } = await fixture(t);
  await comment([mia]);
  await f.owner.ask("trash", { id: item.id, trashed: true });
  assert.deepEqual((await call(f, mia, { command: "list" })).rows, []);
  await f.owner.ask("trash", { id: item.id, trashed: false });
  assert.equal((await call(f, mia, { command: "list" })).rows.length, 1);
  await f.owner.ask("remove", { id: item.id, revision: item.revision });
  assert.deepEqual(await rows(mia), []);
  await call(f, mia, { command: "list", expectedMember: f.owner.id }, 403);
  await call(f, await f.person("Otto"), { command: "list" }, 403);
  await f.store.removeMember(f.workspace, mia.id);
  await call(f, mia, { command: "list" }, 403);
  await f.store.run("UPDATE workspaces SET expires=1 WHERE id=?", f.workspace);
  await call(f, f.owner, { command: "list" }, 402);
});

test("Board mentions come from the Board and share its read state", async t => {
  const { f, mia, sam, rows } = await fixture(t);
  const board = async (who, name, command, data = {}) => (await import("./board.mjs")).organizationBoard(f.store, { id: who.id, name },
    { workspace: f.workspace, command, ...data });
  const { owner: { handle } } = await board(mia, "Mia", "board_overview");
  const root = await board(sam, "Sam", "board_post", { channel: "general", text: "Release notes" });
  const reply = await board(sam, "Sam", "board_reply", { id: root.id, text: `@${handle} can you check?` });
  await board(sam, "Sam", "board_post", { channel: "general", text: `\`@${handle}\` in code, and @${handle}x` });
  await board(mia, "Mia", "board_post", { channel: "general", text: `Me, @${handle}` });
  await board(mia, "Mia", "board_post", { channel: "general", text: `My Atom, @${handle}`, profile: "buildie" });
  const list = async () => (await call(f, mia, { command: "list" })).rows;
  const [row, ...others] = await list();
  assert.deepEqual(others, []);
  assert.deepEqual([row.id, row.kind, row.target, row.channel, row.title, row.excerpt, row.actor, row.unread],
    ["board:" + reply.id, "mention", root.id, "general", "general", `@${handle} can you check?`, { id: sam.id, name: "Sam" }, true]);
  assert.deepEqual(await rows(mia), [], "a Board mention is not stored twice");
  const before = (await board(mia, "Mia", "board_revision")).revision;
  await call(f, mia, { command: "read", ids: [row.id] });
  assert.equal((await list())[0].unread, false);
  assert.ok((await board(mia, "Mia", "board_revision")).revision > before, "an open Board redraws");
  assert.equal((await board(mia, "Mia", "board_mentions")).find(post => post.id === reply.id).unread, false);
  const again = await board(sam, "Sam", "board_reply", { id: root.id, text: `@${handle} ping` });
  await board(mia, "Mia", "board_mark_read", { threadId: root.id, upTo: again.id });
  assert.deepEqual((await list()).map(entry => entry.unread), [false, false]);
  await board(f.owner, "Olive", "board_archive_channel", { path: "general" });
  assert.deepEqual(await list(), []);
});

test("an issue reaches whoever it is assigned to, and its creator when somebody else changes it", async t => {
  const { f, mia, sam, rows } = await fixture(t);
  async function issue(who, action, data) {
    const response = await fetch(f.base + "/" + action, { method: "POST", headers: { ...who.headers, "content-type": "application/json" },
      body: JSON.stringify({ workspace: f.workspace, ...data }) });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  }
  const inboxes = async () => (await Promise.all([mia, sam].map(rows))).map(list =>
    list.map(row => [row.source.split(":")[0], row.excerpt, row.actor === mia.id ? "mia" : row.actor === sam.id ? "sam" : "owner"]));
  const { id } = await issue(mia, "sharedWrite", { kind: "issue", title: "Fix login", body: "It loops", assignee: sam.id });
  let revision = 0;
  const save = (who, more) => issue(who, "sharedWrite", { id, revision: ++revision, title: "Fix login", body: "It loops", state: "Open", assignee: sam.id, ...more });
  assert.deepEqual(await inboxes(), [[], [["assigned", "", "mia"]]]);
  await save(sam, {});
  assert.deepEqual(await inboxes(), [[], [["assigned", "", "mia"]]], "a save that changes nothing says nothing");
  await save(sam, { state: "Done" });
  await save(mia, { state: "Open" });
  await save(f.owner, { body: "It loops on Safari" });
  assert.deepEqual(await inboxes(), [[["state", "Done", "sam"], ["edited", "", "owner"]], [["assigned", "", "mia"]]]);
  await save(sam, { body: "It loops on Safari", state: "Done", assignee: mia.id });
  assert.deepEqual((await inboxes())[0].slice(2), [["assigned", "", "sam"]], "one save, one row");
  assert.deepEqual((await call(f, mia, { command: "list" })).rows.map(row => [row.kind, row.target, row.title]), Array(3).fill(["issue", id, "Fix login"]));
  await issue(mia, "sharedDelete", { id, revision: ++revision });
  assert.deepEqual(await inboxes(), [[], []]);
});
