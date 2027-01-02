import { expect, it } from "vitest";
import type { SessionIndexItem as Thread } from "@/types/events";
import { atomWork, workSummary } from "./atomWork";

function thread(sessionId: string, extra: Partial<Thread> = {}) {
  return { sessionId, status: "idle", parentSessionId: "atom", ...extra } as Thread;
}

it("counts requests separately and keeps nonblocking questions running", () => {
  const items = [thread("atom", { parentSessionId: null }), thread("busy"), thread("paused"), thread("read"), thread("other", { parentSessionId: "busy" })];
  const work = atomWork(items, { busy: "in_progress", paused: "in_progress", read: "completed" },
    { busy: [{ replyAsMessage: true }], paused: [{ type: "questions_asked" }, { type: "permission_requested" }], other: [{}] }, new Set(["atom"]), {}, () => true);
  expect(work.get("atom")?.attention).toBe("Needs a secret");
  expect(work.get("paused")?.attention).toBe("Needs approval");
  expect(work.get("busy")?.attention).toBe("Needs an answer");
  expect(workSummary("atom", items, work)).toMatchObject({
    total: 3, unread: 1, requests: 4, counts: { Running: 1, Blocked: 1, Finished: 1 },
  });
});

it("keeps interruptions, retries, queued prompts and disconnected machines distinct", () => {
  const items = [thread("gone", { archived: true }), thread("retry", { continueAt: "2027-01-03" }),
    thread("offline"), thread("paused", { interruption: { at: "", reason: "stop", id: "stop", message: "", resumedAt: null } }),
    thread("queue"), thread("busy")];
  const work = atomWork(items, { offline: "in_progress", busy: "in_progress" }, {}, new Set(),
    { queue: [{}], busy: [{}, {}] }, t => t.sessionId !== "offline");
  expect(workSummary("atom", items, work)).toMatchObject({
    total: 5, counts: { Offline: 1, Running: 1, Queued: 2, Stopped: 1, Finished: 0 },
  });
  expect(work.get("busy")?.queued).toBe(2);
});
