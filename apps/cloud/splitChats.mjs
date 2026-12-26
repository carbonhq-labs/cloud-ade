import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { chatSpend } from "./carbon.mjs";
import { cut, now, requireThat } from "./plans.mjs";

export const chatSchema = `CREATE TABLE IF NOT EXISTS split_chats(
  machine TEXT PRIMARY KEY REFERENCES machines ON DELETE CASCADE, payload BYTEA NOT NULL
);`;

export function splitChats(store, secret) {
  const key = hkdfSync("sha256", secret, "", "carbon/desktop-chat/v1", 32);
  const binding = m => Buffer.from(JSON.stringify([m.workspace, m.project, m.creator, m.id, m.session]));

  async function save(m, chat) {
    requireThat(chat.session === m.session && Array.isArray(chat.messages), "Conversation unavailable.", 503);
    const messages = [];
    let remaining = 128 * 1024;
    for (const { role, text } of chat.messages.toReversed()) {
      if (!["assistant","user","system"].includes(role) || typeof text !== "string") continue;
      if (remaining <= 0 || messages.length >= 60) break;
      messages.unshift({ role, text: text.length > remaining ? cut(text, remaining) + "…" : text });
      remaining -= text.length;
    }
    const spend = chatSpend(chat.spend);
    const dated = spend?.turns.filter(turn => turn.at) ?? [];
    const previous = await snapshot(m);
    const cutoff = (now() - 35 * 86400) * 1000;
    const readings = new Map((previous?.history ?? []).map(turn => [turn.seq, turn]));
    for (const turn of dated) readings.set(turn.seq, turn);
    const ordered = [...readings.values()].sort((a, b) => a.seq - b.seq);
    // Keep the preceding cumulative counter even when its own day has expired.
    const history = ordered.slice(Math.max(0, ordered.findLastIndex(turn => turn.at < cutoff))).slice(-4096);
    const partial = history.length > 0 && (history.length < ordered.length ||
      (previous?.history?.length ? previous.partial === true : spend?.partial === true));
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(binding(m));
    const body = cipher.update(JSON.stringify({ messages, working: !!chat.working, spend, history, partial, updated: now() }));
    const end = cipher.final();
    await store.run(`INSERT INTO split_chats(machine,payload) VALUES(?,?)
      ON CONFLICT(machine) DO UPDATE SET payload=excluded.payload`, m.id, Buffer.concat([nonce, cipher.getAuthTag(), body, end]));
  }

  async function snapshot(m) {
    const row = await store.one("SELECT payload FROM split_chats WHERE machine=?", m.id);
    if (!row?.payload) return;
    const bytes = row.payload;
    const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    cipher.setAAD(binding(m));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString());
  }

  async function read(m, usageOnly = false) {
    const saved = await snapshot(m);
    if (!saved) return usageOnly ? { pending: true } : { tasks: [], messages: [], working: false, pending: true };
    const { history, partial, ...chat } = saved;
    if (usageOnly) return { spend: history?.length && chat.spend
      ? { ...chat.spend, turns: history, partial } : chat.spend };
    return { ...chat, tasks: [], stale: m.state !== "running" || chat.updated < now() - 20 };
  }
  return { save, read };
}
