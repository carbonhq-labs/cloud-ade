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
