import { changes, fileChange, origin } from "./handoff/changes";
import { handoffHistory, reviewHistory } from "./messages";
import { buildTranscript } from "@/lib/transcript";
import { atomId, threadSnapshot } from "./sessions";
import { expect, it } from "vitest";
import { atomSummary, threadGroup, threadGroups, defaults, hosts, job, plans, prepare, progressUpdate, requestedThreads, rowStatus, schedule, seed, totals } from "./model";

const owner = "Reviewie";
const rules = defaults();
const queued = job(37, "Check the build", owner, "Queued", hosts[2], plans[0]);

it("groups six plan holds and one simulator question into two decisions", () => {
  const stats = totals(seed().filter(j => j.owner === owner));
  expect(stats.limited).toHaveLength(6);
  expect(stats.decisions).toBe(2);
  expect(stats.running).toBe(5);
  expect(stats.passed).toBe(12);
});

it("respects the selected fallback until the reset", () => {
  expect(prepare(queued, rules, false)).toMatchObject({ hold: "limit", state: "Needs you" });
  expect(prepare(queued, { ...rules, fallback: "Wait for reset" }, false)).toMatchObject({ hold: "reset", state: "Queued" });
  expect(prepare(queued, { ...rules, fallback: "Use Work" }, false).plan).toBe(plans[1]);
  expect(prepare(queued, rules, true)).toEqual(queued);
});

it("leaves existing work alone when the server disconnects and fills only free slots after reconnect", () => {
  const batch = Array.from({ length: 100 }, (_, id) => ({ ...queued, id: 100 + id, plan: plans[1] }));
  const pool = [...seed(), ...batch];
  const offline = schedule(pool, owner, rules, true);
  expect(offline).toEqual(pool);
  const resumed = schedule(offline, owner, rules).filter(j => j.owner === owner);
  expect(totals(resumed).running).toBe(8);
  expect(totals(resumed).queued).toBe(97);
});

it("keeps inconclusive results out of the pass count", () => {
  const stats = totals([{ ...queued, state: "Finished", result: "Inconclusive" }]);
  expect(stats.finished).toBe(1);
  expect(stats.passed).toBe(0);
});

it("keeps the transcript and draft key with the thread through a handoff", () => {
  const thread = { ...seed()[0], messages: ["Keep this test separate."] };
  const initial = threadSnapshot(thread);
  const moved = threadSnapshot({ ...thread, owner: "Buildie" });
  expect(moved.parentSessionId).toBe(atomId("Buildie"));
  expect(moved.sessionId).toBe(initial.sessionId);
  expect(moved.events).toEqual(initial.events);
  expect(buildTranscript(moved.events).turns).toHaveLength(2);
  expect(moved.events.some(({ payload }) => payload.type === "user_message" && payload.text === thread.messages[0])).toBe(true);
});

it("uses the same status in both lists and distinguishes plan approval from a question", () => {
  const jobs = seed();
  expect(rowStatus(jobs[0], false)).toBe("Need approval");
  expect(rowStatus(jobs[6], false)).toBe("Need input");
  expect(rowStatus(queued, false)).toBe("Queued");
  expect(rowStatus({ ...queued, hold: "reset" }, false)).toBe("Resumes at 14:30");
  expect(rowStatus(queued, true)).toBe("Offline");
  for (const job of jobs) {
    expect(rowStatus(job, false)).toBe(rowStatus({ ...job, owner: "" }, false));
  }
});

it("tracks the outcome as threads finish, need a rerun or join the work", () => {
  const passed = job(1, "Sidebar", owner, "Finished", hosts[0], plans[1]);
  const skipped = { ...passed, id: 2, name: "Updater", result: "Inconclusive" };
  expect(progressUpdate([])).not.toContain("passed");
  expect(progressUpdate([passed, skipped])).toContain("“Updater” was inconclusive");
  const rerun = { ...skipped, result: "Passed" };
  expect(progressUpdate([passed, rerun])).toBe("Both checks passed.");
  expect(progressUpdate([passed, rerun, queued])).toBe("2 of 3 checks passed. 1 queued.");
});

it("routes chat requests directly using saved instructions, capacity and approval rules", () => {
  const single = requestedThreads("Check the menu on macOS", owner, rules, 40, false, false);
  expect(single).toMatchObject([{ id: 40, name: "Check the menu on macOS", host: hosts[0], instructions: rules.rules }]);
  const batch = requestedThreads("Run 12 threads", owner, rules, 41, true, false);
  expect(batch.some(j => j.host === hosts[2])).toBe(false);
  expect(totals(schedule(batch, owner, rules, true))).toMatchObject({ running: 8, queued: 4 });
  const held = requestedThreads("Review changes", owner, { ...rules, plan: plans[0] }, 53, false, false);
  expect(prepare(held[0], rules, false)).toMatchObject({ hold: "limit", state: "Needs you" });
});

it("keeps the HandoffSDK result in its own project and preserves the file summary after handoff", () => {
  const example = seed().find(item => item.owner === "HandoffSDK")!;
  const session = threadSnapshot({ ...example, owner: "Scout" });
  expect(session.projectPath).toBe("/workspace/handoffSDK");
  expect(session.events.some(({ payload }) => payload.type === "assistant_text" && payload.text.includes("three tests passed"))).toBe(true);
  const [next] = requestedThreads("Test offline", "HandoffSDK", rules, 42, false, false);
  expect(threadSnapshot(next).projectPath).toBe(session.projectPath);
  expect(next.summary).toBeUndefined();
});

it("ties the four additions in Changes to the originating thread", () => {
  const thread = seed().find(item => item.owner === "HandoffSDK")!;
  expect(origin.cwd).toBe(threadSnapshot(thread).cwd);
  expect(changes.files.map(file => file.path)).toEqual([
    "examples/summarize.mjs", "test/summarize.test.mjs", "docs/summarize.md", "docs/summarize.svg",
  ]);
  let total = 0;
  for (const file of changes.files) {
    const versions = fileChange(file.path);
    expect(versions.oldText).toBeNull();
    expect(versions.newText?.trimEnd().split("\n")).toHaveLength(file.added);
    total += file.added;
  }
  expect(changes.added).toBe(total);
  expect(changes.removed).toBe(0);
  expect(() => fileChange("unrelated.ts")).toThrow();
});

it("keeps the long example in order when the reader follows up", () => {
  const example = seed().find(item => item.owner === "HandoffSDK")!;
  const original = threadSnapshot(example);
  const next = threadSnapshot({ ...example, messages: ["Check one more thing."] });
  expect(next.events.slice(0, original.events.length)).toEqual(original.events);
  const transcript = buildTranscript(next.events);
  expect(transcript.turns).toHaveLength(21);
  expect(transcript.resultByCallId.size).toBe(5);
  expect(transcript.turns.at(-1)?.completed).toBeDefined();
  expect(next.events.every((e, i) => e.seq === i + 1 && (!i || e.ts > next.events[i - 1].ts))).toBe(true);
});

it("links each Atom’s conversation to its own crew", () => {
  for (const [owner, history] of Object.entries({ Reviewie: reviewHistory, HandoffSDK: handoffHistory })) {
    const ids = seed().filter(job => job.owner === owner).map(job => job.id);
    const links = history.flatMap(message => message.ids ?? []);
    expect(links.length).toBeGreaterThan(0);
    for (const id of links) expect(ids).toContain(id);
  }
});

it("keeps decision counts separate from the number of blocked threads", () => {
  const jobs = seed().filter(j => j.owner === owner);
  expect(atomSummary(jobs)).toMatchObject({ decisions: 2, presence: "blocked", detail: "5 running" });
  expect(threadGroups).toEqual(["Blocked", "Running", "Queued", "Finished", "Stopped"]);
  expect(jobs.filter(j => threadGroup(j.state) === "Blocked")).toHaveLength(7);
});

it("updates the activity summary as slots fill and results arrive", () => {
  const batch = requestedThreads("Start 11 threads", owner, rules, 100, false, false);
  const started = schedule(batch, owner, rules);
  expect(atomSummary(started)).toMatchObject({ detail: "8 running · 3 queued", presence: "working" });
  expect(atomSummary([{ ...queued, state: "Finished", unread: true }])).toMatchObject({
    detail: "1 finished", unread: true, presence: "done",
  });
  expect(atomSummary([{ ...queued, state: "Stopped" }]).detail).toBe("1 stopped");
});
