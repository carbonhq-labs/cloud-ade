import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { chatSpend } from "./carbon.mjs";
import { cut, now, requireThat } from "./plans.mjs";

export const chatSchema = `CREATE TABLE IF NOT EXISTS split_chats(
  machine TEXT PRIMARY KEY REFERENCES machines ON DELETE CASCADE, payload BYTEA NOT NULL
);`;

export function splitChats(store, secret) {
  const key = hkdfSync("sha256", secret, "", "carbon/desktop-chat/v1", 32);
  const binding = m => Buffer.from(JSON.stringify([m.workspace, m.project, m.creator, m.id, m.session]));

  async function save(m, chat, address) {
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
    const readings = new Map((previous?.history ?? []).map(turn => [turn.seq, turn]));
    for (const turn of dated) readings.set(turn.seq, turn);
    const ordered = [...readings.values()].sort((a, b) => a.seq - b.seq);
    const history = ordered.slice(-4096);
    const partial = history.length > 0 && (history.length < ordered.length ||
      (previous?.history?.length ? previous.partial === true : spend?.partial === true));
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(binding(m));
    const body = cipher.update(JSON.stringify({ messages, working: !!chat.working, spend, history, partial, updated: now(), wake: chat.wake ?? null,
      address: address ?? previous?.address }));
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
    const { history, partial, address, wake: _wake, ...chat } = saved;
    if (usageOnly) return { spend: history?.length && chat.spend
      ? { ...chat.spend, turns: history, partial } : chat.spend };
    return { ...chat, tasks: [], stale: m.state !== "running" || chat.updated < now() - 20 };
  }

  /** Opens the machine itself, so only its owner's app may ask. `null` while it is stopped or still connecting. */
  async function address(m) {
    if (m.state !== "running" || m.deadline <= now()) return null;
    return (await snapshot(m))?.address ?? null;
  }
  /** When a sleeping Atom's next routine is due, as its machine last said. */
  const wake = async m => (await snapshot(m))?.wake ?? null;
  return { save, read, address, wake };
}
