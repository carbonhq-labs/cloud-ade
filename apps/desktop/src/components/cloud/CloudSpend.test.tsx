import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { CloudSpend, type CloudUsage } from "./CloudSpend";

function render(spend?: CloudUsage, harness = "codex") {
  return renderToStaticMarkup(<CloudSpend harness={harness} spend={spend} />);
}

it("hides usage for older snapshots and tasks without activity", () => {
  expect(render()).toBe("");
  expect(render({ model: "opus", tokens: 0, turns: [] })).toBe("");
});

it("prices cumulative Codex readings on each turn's model and includes cached reads once", () => {
  const turn = (model: string, inputTokens: number) => {
    const row = { model, inputTokens, outputTokens: 0, cachedInputTokens: 500_000, cacheWriteTokens: 0, costUsd: null };
    return { ...row, perModel: [{ ...row, model: "codex" }] };
  };
  const markup = render({ model: "gpt-6.3-astra", tokens: 200_000,
    turns: [turn("gpt-6.1-sol", 100_000), turn("gpt-6.3-astra", 200_000)] });
  expect(markup).toContain("Usage · 700K tokens · Unavailable AI credits spent · $1.05 estimated API value");
});

it("shows reported cost even when a session token total is missing", () => {
  const turn = { model: null, inputTokens: 10, outputTokens: 2, cachedInputTokens: 5, cacheWriteTokens: 1,
    costUsd: 0.21, perModel: [] };
  const markup = render({ model: "opus", turns: [turn, { ...turn, costUsd: 0.40 }] }, "claude_code");
  expect(markup).toContain("Usage · 36 tokens · Unavailable AI credits spent · $0.40 estimated API value");
});
