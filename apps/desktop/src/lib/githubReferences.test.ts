import { afterEach, beforeEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/lib/transport", () => ({ invoke }));

import { readReference, wantReference } from "./githubReferences";

const answer = (number: number, state = "MERGED") => ({ kind: "pull_request", number, state });
let repo = 0;
const at = (number: number) => ({ cwd: `/repo${repo}`, repo: null, number });

beforeEach(() => { vi.useFakeTimers(); invoke.mockReset(); repo += 1; });
afterEach(() => { vi.useRealTimers(); });

it("asks once for every number on screen and leaves out those that went", async () => {
  invoke.mockResolvedValue([answer(259)]);
  wantReference(at(25))();
  const drop = [at(259), at(259), at(99999)].map(wantReference);
  await vi.advanceTimersByTimeAsync(300);
  expect(invoke.mock.calls).toEqual([["github_references", { cwd: at(0).cwd, repo: null, numbers: [259, 99999] }]]);
  expect(readReference(at(259))).toEqual(answer(259));
  expect(readReference(at(99999))).toBeNull();
  drop.forEach(d => d());
});

it("asks again for an open one, and keeps it through a failed read", async () => {
  invoke.mockResolvedValueOnce([answer(1, "OPEN"), answer(2)]).mockRejectedValueOnce("offline");
  const drop = [wantReference(at(1)), wantReference(at(2))];
  await vi.advanceTimersByTimeAsync(300);
  drop.forEach(d => d());
  await vi.advanceTimersByTimeAsync(31_000);
  const again = [at(1), at(2)].map(wantReference);
  await vi.advanceTimersByTimeAsync(300);
  expect(invoke.mock.calls[1][1].numbers).toEqual([1]);
  expect(readReference(at(1))).toEqual(answer(1, "OPEN"));
  again.forEach(d => d());
});
