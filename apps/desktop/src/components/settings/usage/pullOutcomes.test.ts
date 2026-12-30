import { expect, it } from "vitest";
import { pullOutcomes } from "./pullOutcomes";

const item = { harness: "codex" as const, model: "test", worktreeName: "one", worktreeRemoved: false, branch: "main", created: "2026-01-01" };
const pr = { number: 1, headRefName: "worktree-one", createdAt: "2026-01-02", closedAt: null, mergedAt: null, isCrossRepository: false };

it("separates open pulls and computes the median across merges only", () => {
  const pulls = [pr, { ...pr, closedAt: "2026-01-03" }, ...["2026-01-03", "2026-01-05"].map(mergedAt => ({ ...pr, mergedAt }))];
  expect(pullOutcomes([item], pulls).rows[0]).toMatchObject({ open: 1, merged: 2, resolved: 3, rate: 67, median: 48 });
  expect(pullOutcomes([item], [pr]).rows[0].rate).toBeNull();
});

it("excludes ambiguous, unrelated, pre-existing and fork pulls", () => {
  expect(pullOutcomes([item], [{ ...pr, createdAt: "2025-01-01" }, { ...pr, isCrossRepository: true }, { ...pr, headRefName: "main" }]).matched).toBe(0);
  expect(pullOutcomes([item, item], [pr]).matched).toBe(0);
  expect(pullOutcomes([{ ...item, worktreeName: null, branch: pr.headRefName }], [pr]).matched).toBe(0);
});
