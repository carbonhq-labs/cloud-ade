import assert from "node:assert/strict";
import test from "node:test";
import { hostedFixture } from "./fixture-hosted.mjs";
import { notify } from "./inbox.mjs";
import { open, secret } from "./store.mjs";

test("hosted invitations are verified, single use and scoped to the current membership",
  { skip: !process.env.CARBON_TEST_PG_SOCKET }, async t => {
    const mail = new Map();
    const f = await hostedFixture({ delivery: {}, deferWorker: true,
      betaEmails: "owner@example.test,admin@example.test,member@example.test,bounce@example.test",
      mail(message) {
        if (message.email === "bounce@example.test") throw new Error("mail refused");
        mail.set(message.email, message);
      } });
    t.after(f.close);
    await f.startApi("full");
    let workspace;
    async function account(name) {
      const email = name + "@example.test", password = secret();
      let token;
      async function post(path, data = {}, status = 200) {
        const res = await fetch(f.api + "/" + path, { method: "POST",
          headers: { Origin: "tauri://localhost", "Content-Type": "application/json", ...token && { Authorization: "Bearer " + token } },
          body: JSON.stringify(data) });
        const result = await res.json();
        assert.equal(res.status, status, path + " " + JSON.stringify(result));
        if (path === "api/auth/sign-in/email") token = res.headers.get("set-auth-token");
        return result;
      }
      await post("onboarding/start", { email });
      await post("onboarding/finish", { email, name, password, code: mail.get(email).code });
      await post("api/auth/sign-in/email", { email, password });
      const { user, hosted } = await post("overview");
      assert(hosted.membership);
      return { post, ...user, action: (path, data, status) => post("members/" + path, { workspace, ...data }, status) };
    }
    const owner = await account("owner"), admin = await account("admin"), member = await account("member");
    workspace = (await owner.post("onboarding/workspace", { name: "Studio" })).id;
    const invite = emails => owner.action("invite", { emails });
    await owner.action("invite", { emails: member.email }, 402);
    const { url } = await owner.post("checkout", { workspace, plan: "plus" });
    await fetch(f.billing + new URL(url).pathname, { redirect: "manual" });
    assert.equal((await fetch(f.billing + "/polar", { method: "POST", ...f.polar.pay(workspace) })).status, 204);
    await owner.action("invite", { emails: "outside@example.test" }, 403);
    assert(!mail.has("outside@example.test"));
    await owner.action("invite", { emails: ",,," }, 400);
    await owner.action("invite", { emails: owner.email }, 409);
    assert.deepEqual(await invite(admin.email + ",\n" + admin.email.toUpperCase() + ", bounce@example.test"),
      { failed: ["bounce@example.test"] });
    const code = new URL(mail.get(admin.email).invitation).hash.slice(1);
    const directory = async () => (await owner.post("overview")).workspaces[0];
    assert.deepEqual((await directory()).invites.map(i => i.email), [admin.email]);
    assert(!JSON.stringify(await directory()).includes(code));
    await member.action("join", { code }, 404);
    assert.deepEqual(await admin.action("inspect", { code }), { name: "Studio" });
    assert.deepEqual(await admin.action("join", { code }), { id: workspace });
    await admin.action("join", { code }, 404);
    await admin.action("invite", { emails: member.email }, 403);
    await admin.post("activity", { workspace }, 403);
    const board = (actor, command, args = {}, status) => actor.post("board", { workspace, command, ...args }, status);
    assert.equal((await admin.post("overview")).organizationBoard, true);
    await board(owner, "board_overview");
    await board(admin, "board_post", { channel: "general", text: "Welcome" });
    assert.equal((await board(owner, "board_feed", { channel: "general" })).posts[0].text, "Welcome");
    await board(member, "board_overview", {}, 403);
    // The API's own login writes, reads and prunes these, and nothing wider.
    const api = open(undefined, f.db("api"));
    const shared = { workspace, members: [admin.id, member.id], actor: owner.id, kind: "share_thread", target: "share", title: "Fix login", source: "share:1" };
    try { assert.deepEqual([await notify(api, shared), await notify(api, shared)], [[admin.id], []]); }
    finally { await api.close(); }
    const inbox = (actor, command, args = {}, status) => actor.post("inbox", { workspace, command, ...args }, status);
    assert.equal((await admin.post("overview")).inbox, true);
    const [row] = (await inbox(admin, "list")).rows;
    assert.deepEqual([row.title, row.actor.name, row.unread], ["Fix login", "owner", true]);
    await board(owner, "board_post", { channel: "general", text: "@" + (await admin.post("overview")).boardHandle });
    const [mention] = (await inbox(admin, "list")).rows.filter(entry => entry.kind === "mention");
    await inbox(admin, "read", { ids: [row.id, mention.id] });
    assert((await inbox(admin, "list")).rows.every(entry => !entry.unread));
    assert.deepEqual((await inbox(owner, "list")).rows, []);
    await inbox(member, "list", {}, 403);
    await owner.action("role", { member: admin.id, role: "owner" }, 400);
    await owner.action("role", { member: admin.id, role: "admin" });
    const audit = await admin.post("activity", { workspace });
    assert(audit.some(event => event.actor === admin.id && event.action === "Joined the workspace"));
    assert(audit.some(event => event.actor === owner.id && event.action === "Changed a member role"));
    assert(!JSON.stringify(audit).includes(code));
    const { run } = f.owner.store;
    await run("INSERT INTO projects VALUES('project',?,?,'studio/secret','private')", workspace, owner.id);
    await run("INSERT INTO project_details VALUES('project','Secret','main',NULL,'',0,1)");
    await run(`INSERT INTO machines(id,workspace,creator,name,project,audience,kind,size,weight,state,created)
      VALUES('task',?,?,'Private','project','private','task','default',1,'running',1)`, workspace, owner.id);
    const lastRan = async () => (await directory()).machines[0].lastRan;
    assert.equal(await lastRan(), 1);
    const use = (started, end) => run(`INSERT INTO usage(machine,workspace,period,started,"end",weight) VALUES('task',?,0,?,?,1)`, workspace, started, end);
    await use(5, 9);
    await use(4, 7);
    assert.equal(await lastRan(), 9);
    await use(20, 2_000_000_000);
    assert.equal(await lastRan(), 20);
    assert.deepEqual((await admin.post("overview")).workspaces[0].machines, []);
    await admin.post("desktop/read", { workspace, project: "project", id: "task" }, 403);
    await admin.post("onboarding/setup", { workspace }, 403);
    await admin.action("role", { member: owner.id, role: "member" }, 403);
    await admin.action("remove", { member: owner.id }, 403);
    await admin.action("invite", { emails: member.email });
    const revoked = mail.get(member.email).invitation.split("#")[1];
    await admin.action("revoke", { id: (await directory()).invites[0].id });
    await member.action("join", { code: revoked }, 404);
    await invite(member.email);
    await f.owner.store.run("UPDATE invites SET expires=0 WHERE workspace=?", workspace);
    await member.action("join", { code: mail.get(member.email).invitation.split("#")[1] }, 404);
    await invite(member.email);
    await member.action("join", { code: mail.get(member.email).invitation.split("#")[1] });
    await owner.action("role", { member: member.id, role: "admin" });
    await admin.action("remove", { member: member.id }, 403);
    await owner.action("role", { member: member.id, role: "member" });
    await run("INSERT INTO hosted_handoffs VALUES('task','grant',?,'model','github')", member.id);
    assert.equal((await member.post("overview")).workspaces[0].machines[0].id, "task");
    await board(member, "board_overview");
    await run("INSERT INTO local_activity VALUES(?, ?, 'device', 1, '{}')", workspace, member.id);
    await run("INSERT INTO workspace_domains VALUES(?, 'example.test', 'test', 1, 1, 1, NULL)", workspace);
    await admin.action("remove", { member: member.id });
    assert.equal(await f.owner.store.one("SELECT 1 FROM local_activity WHERE member=?", member.id), undefined);
    assert((await owner.post("activity", { workspace })).some(event =>
      event.actor === admin.id && event.action === "Removed a member"));
    await board(member, "board_overview", {}, 403);
    assert.deepEqual((await member.post("overview")).workspaces, []);
    await member.post("desktop/read", { workspace, project: "project", id: "task" }, 403);
    await owner.action("remove", { member: admin.id });
    await inbox(admin, "list", {}, 403);
    assert.equal(await f.owner.store.one("SELECT 1 FROM inbox WHERE member=?", admin.id), undefined);
    await admin.action("invite", { emails: member.email }, 403);
    assert.deepEqual((await directory()).members.map(m => m.id), [owner.id]);
  });
