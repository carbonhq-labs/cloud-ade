import { SpendPopover } from "@/components/workspace/SpendPopover";
import { costLabel, usageSpend, type TurnUsage } from "@/lib/apiCost";

export type CloudUsage = { model: string; tokens?: number; turns: TurnUsage[] };

export function CloudSpend({ spend, harness }: { spend?: CloudUsage; harness: string }) {
  if (!spend) return null;
  const { model, tokens, turns } = spend;
  const summary = usageSpend(model, turns.map(usage => ({ harness, usage })));
  const cost = costLabel(summary, model, tokens);
  const detail = summary.breakdown;
  const total = Math.max(tokens ?? 0, detail.input + detail.output + detail.writes) + detail.cached;
  if (!total && !cost) return null;
  return <SpendPopover spend={{ ...detail, total, api: cost ?? "Unavailable" }} value={cost} />;
}
