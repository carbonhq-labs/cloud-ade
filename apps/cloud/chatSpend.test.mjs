import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { chat, chatSpend } from "./carbon.mjs";
import { splitChats } from "./splitChats.mjs";

const machine = { workspace: "workspace", project: "project", creator: "owner", id: "machine", session: "main", state: "running" };
const usage = { model: "claude-opus-5-5", inputTokens: 10, outputTokens: 4, cachedInputTokens: 6, cacheWriteTokens: 0, costUsd: 0.015 };

test("the chat exposes only completed main-session usage and the session token count", async t => {
  const index = [{ sessionId: "main", model: "opus", tokens: 200 }, { sessionId: "child", parentSessionId: "main", model: "haiku" }];
  const payload = { type: "turn_completed", usage: { ...usage, contextWindow: 123, reasoningTokens: 7,
    perModel: [{ ...usage, private: "hidden" }, { model: "../secret" }] } };
  const events = [
    { sessionId: "main", payload, ts: "2026-01-03T00:00:00Z", seq: 42 },
    { sessionId: "main", subagent: "nested", payload },
    { sessionId: "main", payload: { ...payload, type: "turn_started" } },
    { sessionId: "child", payload },
    { sessionId: "main", payload: { type: "turn_completed", usage: null } },
  ];
  t.mock.property(globalThis, "WebSocket", class {
    constructor() { queueMicrotask(() => this.onopen()); }
    close() {}
    send(raw) {
      const { cmd, id, args } = JSON.parse(raw);
      const ok = cmd === "live_state" ? { asks: [], queued: [] } : cmd === "list_session_index_items" ? index :
        cmd === "get_session_by_id" ? { sessionId: args.sessionId, events } : undefined;
      this.onmessage({ data: JSON.stringify(cmd ? { id, ok } : { v: 1 }) });
    }
  });
  assert.deepEqual((await chat({}, machine)).spend, { model: "opus", tokens: 200, turns: [{ ...usage, at: 1767398400000, seq: 42, perModel: [usage] }] });
  assert.equal((await chat({}, machine, null, "child")).spend, undefined);
});

test("Codex cumulative counters retain the harness key and the actual model", () => {
  const row = { ...usage, model: "codex" };
  const turn = { ...usage, model: "gpt-6.1-sol", perModel: [row, { model: "codex-private" }] };
  assert.deepEqual(chatSpend({ model: turn.model, turns: [turn] }).turns, [{ ...turn, perModel: [row] }]);
});

test("encrypted snapshots bound usage and discard unrelated fields, invalid counts and unsafe model names", async () => {
  let payload;
  const store = { run(_, id, bytes) { assert.equal(id, machine.id); payload = bytes; }, one() { return { payload }; } };
  const chats = splitChats(store, randomBytes(32));
  const base = { session: "main", messages: [] };
  await chats.save(machine, base);
  assert.equal((await chats.read(machine)).spend, undefined);
  const malformed = { model: "private token", inputTokens: -1, outputTokens: "4", cachedInputTokens: 0.5,
    cacheWriteTokens: 2 ** 54, costUsd: Infinity, perModel: [null, { model: "sk-ant-secret" }] };
  const turns = Array.from({ length: 31 }, (_, inputTokens) => ({ ...usage, inputTokens, perModel: Array(12).fill(usage) }));
  await chats.save(machine, { ...base, spend: { model: "gpt-6.1-sol", tokens: -1, turns: [...turns, malformed], secret: "hidden" } });
  assert(!payload.includes("gpt-6.1-sol"));
  const { spend } = await chats.read(machine);
  assert.deepEqual(Object.keys(spend).sort(), ["model", "turns"]);
  assert.equal(spend.model, "gpt-6.1-sol");
  assert.equal(spend.turns.length, 30);
  assert.equal(spend.turns[0].inputTokens, 2);
  assert.equal(spend.turns[0].perModel.length, 8);
  assert.deepEqual(spend.turns.at(-1), { model: null, inputTokens: null, outputTokens: null, cachedInputTokens: null,
    cacheWriteTokens: null, costUsd: null, perModel: [] });
  for (const key of ["workspace", "creator", "project", "session"]) await assert.rejects(chats.read({ ...machine, [key]: "other" }));
  assert.equal(chatSpend({ model: "sk-ant-secret", turns }), undefined);
});

test("usage-only snapshots retain dated readings once across overlapping pages and omit all messages", async () => {
  let payload;
  const store = { run(_, id, bytes) { payload = bytes; }, one() { return { payload }; } };
  const chats = splitChats(store, randomBytes(32));
  const now = Date.now();
  // The two oldest are past any one billing period, and both still count.
  const turns = Array.from({ length: 42 }, (_, seq) => ({ ...usage, seq, at: now - (seq > 1 ? (42 - seq) * 1000 : (90 - seq) * 86400000) }));
  for (const page of [turns.slice(0, 30), turns.slice(12)]) {
    await chats.save(machine, { session: "main", messages: [{ role: "user", text: "private" }], spend: { model: "opus", turns: page, partial: page[0].seq > 0 } });
  }
  const report = await chats.read(machine, true);
  assert.deepEqual(Object.keys(report), ["spend"]);
  assert.equal(report.spend.partial, false);
  assert.deepEqual(report.spend.turns.map(t => t.at), turns.map(t => t.at));
  const chat = await chats.read(machine);
  assert.equal(chat.history, undefined);
  assert.equal(chat.spend.turns.length, 30);
  assert.equal(chat.messages[0].text, "private");
});

test("a truncated first snapshot keeps its baseline flag on subsequent saves", async () => {
  let payload;
  const store = { run(_, id, bytes) { payload = bytes; }, one() { return { payload }; } };
  const chats = splitChats(store, randomBytes(32));
  const spend = { model: "opus", partial: true, turns: [{ ...usage, seq: 30, at: Date.now() }] };
  for (const partial of [true, false]) {
    await chats.save(machine, { session: "main", messages: [], spend: { ...spend, partial } });
    assert.equal((await chats.read(machine, true)).spend.partial, true);
  }
});
