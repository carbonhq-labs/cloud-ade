import { expect, it } from "vitest";
import { appendMessage, command, initialJobs, messages, modelsFor, records } from "./fixture";
import { atomId, threadId, threadIndex, threadSnapshot } from "./sessions";
import { handoffJob } from "./model";

it("keeps sidebar threads independent and routes managed threads to their Atom", () => {
  const personal = initialJobs.find(job => !job.owner)!;
  const items = command("list_session_index_items", {});
  expect(items).toContainEqual(expect.objectContaining({ sessionId: threadId(personal), parentSessionId: null }));
  expect(items).toContainEqual(expect.objectContaining({
    sessionId: threadId(handoffJob), parentSessionId: atomId(handoffJob.owner),
  }));
  expect(records.get(atomId(handoffJob.owner))?.events.length).toBeGreaterThan(30);
});

it("uses the chosen model, effort and permission in the session and its index", () => {
  const entry = threadIndex(handoffJob);
  const model = modelsFor(entry.harness)[1].id;
  const item = { ...handoffJob, model, effort: "high", permission: "plan" } as const;
  expect(threadSnapshot(item)).toMatchObject(threadIndex(item));
  expect(threadIndex(item)).toMatchObject({ model, effort: "high", permissionMode: "plan" });
});

it("attaches output to the committed reply in the same turn as its prompt", () => {
  const session = threadSnapshot({ ...handoffJob, id: 501 });
  appendMessage(session, { text: "Show me the changes", mine: true });
  appendMessage(session, { text: "Here they are.", attachments: ["changes"] });
  const events = session.events.slice(-4);
  expect(events.map(e => e.payload.type)).toEqual(["user_message", "turn_started", "assistant_text", "turn_completed"]);
  expect(new Set(events.map(e => e.turnId)).size).toBe(1);
  expect(messages.get(events[2].id)?.attachments).toEqual(["changes"]);
  expect(new Set(session.events.map(e => e.id)).size).toBe(session.events.length);
});
