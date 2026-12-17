import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { database } from "./database.mjs";
import { modelSchema, modelSettings, modelCatalog, modelGateway } from "./modelSettings.mjs";
import { threadSchema, transfer, prepareMove, returnWhenIdle } from "./threadTransfer.mjs";

const secret = randomUUID();
const workspace = { id:"studio", owner:"owner" };
const draft = { name:"Work", provider:"openai", apiKey:"personal-key", models:["example-model"], headers:[], baseUrl:"https://example.test/v1" };

async function fixture(t) {
  const store = database(":memory:");
  t.after(() => store.close());
  await store.exec(`CREATE TABLE members(workspace TEXT, user TEXT, PRIMARY KEY(workspace,user));
    INSERT INTO members VALUES('studio','owner'),('studio','sam');
    CREATE TABLE projects(id TEXT, workspace TEXT, creator TEXT, audience TEXT, repo TEXT);
    INSERT INTO projects VALUES('project','studio','sam','private','studio/demo');
    ${modelSchema} ${threadSchema}`);
  store.admin = async () => false;
  store.access = async () => workspace;
  const settings = (member, action = {op:"read"}) => modelSettings(store,secret,workspace,member,action);
  const write = async (member, action) => settings(member,{revision:(await settings(member)).revision,...action});
  const catalog = async () => (await modelCatalog(store, workspace, "sam")).routes[0];
  const send = (data, member = "sam", gateway) => transfer(store,secret,workspace,member,data,gateway);
  return { store,settings,write,catalog,send };
}

test("restricts edits, encrypts keys, honors order, stop, disable and stale routing", async t => {
  const { store, write, catalog } = await fixture(t);
  const org = { op:"save",scope:"organization",draft:{...draft,apiKey:"team-key"} };
  await assert.rejects(write("sam",org),{status:403});
  await write("owner",org);
  const state = await write("sam",{op:"save",scope:"personal",draft});
  assert(!JSON.stringify(state).includes("personal-key"));
  assert(!JSON.stringify(await store.all("SELECT * FROM workspace_models")).includes("team-key"));
  const calls = [];
  const gateway = modelGateway(store,secret,async c => {
    calls.push(c.apiKey);
    return new Response(null,{status:c.apiKey==="personal-key"?429:200});
  });
  const first = await catalog();
  const run = async route => (await gateway("studio","sam",route.pin,"task"))({model:route.model});
  assert.equal((await run(first)).status,200);
  assert.deepEqual(calls,["personal-key","team-key"]);
  await write("owner",{op:"policy",patch:{fallback:"stop"}});
  assert.equal((await run(first)).status,429);
  await write("owner",{op:"policy",patch:{allowPersonal:false}});
  assert.equal(await gateway("studio","sam",first.pin,"task"),null);
  assert.equal((await run(await catalog())).status,200);
  await write("owner",{op:"policy",patch:{disabled:first ? [first.model] : []}});
  assert.equal(await catalog(),undefined);
});

test("only the chosen provider receives conversation text and a retry reuses its summary", async t => {
  const { store,write,catalog,send } = await fixture(t);
  await write("sam",{op:"save",scope:"personal",draft});
  const action = {method:"import",id:randomUUID(),agent:"codex",project:"Blue",messages:[{role:"user",text:"private text"}],...await catalog()};
  let calls = 0;
  const gateway = modelGateway(store,secret,async (_,body) => {
    calls++;
    assert.match(body.input,/private text/);
    return Response.json({output:[{type:"message",content:[{type:"output_text",text:"summary"}]}]});
  });
  for (let i=0;i<2;i++) assert.deepEqual(await send(action,"sam",gateway),{summary:"summary"});
  assert.equal(calls,1);
  assert(!JSON.stringify(await store.all("SELECT * FROM workspace_threads")).match(/private text|summary/));
  await assert.rejects(send(action,"owner",gateway),{status:409});
  assert.deepEqual(await send({method:"list"}),[]);
});

test("moves a pinned checkpoint to the matching private task and returns it once after the turn",async t => {
  const {store,send}=await fixture(t);
  const id=randomUUID();
  const snapshot={head:"a".repeat(40),changes:[],history:[],harness:"codex",title:"Sample"};
  const {version}=await send({method:"save",id,repo:"studio/demo",checkpoint:snapshot});
  await assert.rejects(send({method:"get",id,version},"owner"),{status:409});
  const m={workspace:"studio",creator:"sam",project:"project",kind:"task",audience:"private",id:randomUUID(),harness:"codex"};
  const move={source:{id,version},returnToDevice:true};
  await assert.rejects(prepareMove(store,secret,{...m,harness:"fx"},move),{status:409});
  await prepareMove(store,secret,m,move);
  assert.deepEqual(m.transfer,snapshot);
  let captured=0;
  for (const working of [true,false,false]) await returnWhenIdle(store,secret,m,{working,lastTurn:"success"},async()=>{captured++;return snapshot;});
  assert.equal(captured,1);
  const list=await send({method:"list"});
  assert.equal(list.length,2);
  assert(list.some(row=>row.from==="cloud" && row.id===m.id));
  await store.run("UPDATE workspace_threads SET expires=1");
  assert.deepEqual(await send({method:"list"}),[]);
});

test("a task keeps its route across unrelated edits but loses it on a credential change", async t => {
  const { store, write, catalog } = await fixture(t);
  const state = await write("sam", { op: "save", scope: "personal", draft });
  const first = await catalog();
  await write("owner", { op: "save", scope: "organization", draft: { ...draft, models: ["another"] } });
  await write("owner", { op: "policy", patch: { disabled: ["another"] } });
  const edit = { op: "save", id: state.personal[0].id, scope: "personal" };
  await write("sam", { ...edit, draft: { ...draft, name: "Renamed" } });
  assert.equal((await catalog()).pin, first.pin);
  const gateway = modelGateway(store, secret);
  assert(await gateway("studio", "sam", first.pin, "task"));
  await write("sam", { ...edit, draft: { ...draft, apiKey: "replacement-key" } });
  assert.equal(await gateway("studio", "sam", first.pin, "task"), null);
});

test("a running task follows the new connection order until a key is disabled", async t => {
  const { store, write, catalog } = await fixture(t);
  await write("sam", { op: "save", scope: "personal", draft });
  const state = await write("sam", { op: "save", scope: "personal", draft: { ...draft, apiKey: "second" } });
  const first = await catalog();
  const id = state.personal[1].id;
  await write("sam", { op: "move", id, direction: -1 });
  const gateway = modelGateway(store, secret, async c => new Response(c.apiKey));
  const send = await gateway("studio", "sam", first.pin, "task");
  assert.equal(await (await send({ model: first.model })).text(), "second");
  await write("sam", { op: "toggle", id });
  assert.equal(await gateway("studio", "sam", first.pin, "task"), null);
});
