import { useTranslate } from "@/lib/i18n";
import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Popover } from "radix-ui";

import { amount, tokens } from "./amount";

type Spend = {
  total: number; api: string; credits?: number; input: number; output: number; cached: number; writes: number; hit: number;
  rows: { model: string; billing?: string; tokens: number; usd: number | null }[];
};

function Breakdown({ spend }: { spend: Spend }) {
  const tr = useTranslate();
  const { total, api, credits, rows, input, output, cached, writes, hit } = spend;
  return <>
    <dl className={`grid ${credits == null ? "grid-cols-2" : "grid-cols-3"} gap-2 px-3 py-2.5 text-xs`}>
      <div><dt>{tr("Tokens")}</dt><dd className="text-lg font-medium text-foreground">{tokens(total)}</dd></div>
      {credits != null && <div><dt>{tr("AI credits spent")}</dt><dd className="text-lg font-medium text-foreground">{amount(credits)}</dd></div>}
      <div><dt>{tr("Est. API value")}</dt><dd className="text-lg font-medium">{api}</dd></div>
    </dl>
    <div className="border-y border-foreground/10 px-3 py-2">
      <table className="w-full text-right">
        <thead className="text-xs"><tr>
          <th className="text-left font-normal">{tr("Model")}</th><th className="font-normal">{tr("Tokens")}</th><th className="font-normal">{tr("Cost")}</th>
        </tr></thead>
        <tbody>{rows.map(row => <tr key={row.model}>
          <th scope="row" className="py-1 text-left font-normal text-foreground">
            {row.model}{row.billing === "key" && <span className="ml-1.5 text-muted-foreground"> {tr("API key")}</span>}
          </th>
          <td>{tokens(row.tokens)}</td>
          <td className={row.billing === "credits" ? "text-foreground" : undefined}>
            {row.billing === "free" ? tr("Free") : row.usd == null ? tr("Unavailable") : amount(row.usd)}
          </td>
        </tr>)}</tbody>
      </table>
    </div>
    <details className="group">
      <summary className="flex cursor-pointer list-none focus-visible:outline-offset-[-3px] items-center gap-2 px-3 py-2.5 hover:bg-foreground/5">
        {tr("Token types")}<span className="ml-auto">{hit}{tr("% cache hit")}</span>
        <ChevronDown className="size-3 group-open:rotate-180" />
      </summary>
      <dl className="grid grid-cols-[1fr_auto] gap-y-2 px-3 pb-2.5 leading-5">
        {Object.entries({ Cached: cached, "Cache write": writes, Input: input, Output: output }).map(([label, count]) =>
          <div className="contents" key={label}><dt className="text-foreground">{label}</dt><dd className="text-right">{tokens(count)}</dd></div>)}
      </dl>
    </details>
  </>;
}

export function SpendPopover({ spend, value }: { spend: Spend; value: string | null }) {
  const tr = useTranslate();
  const [mode, setMode] = useState<"hover" | "pinned" | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const cancel = () => window.clearTimeout(timer.current);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  function leave() {
    cancel();
    if (mode === "hover") timer.current = window.setTimeout(() => setMode(null), 180);
  }
  const { total, credits, api } = spend;
  const spent = credits == null ? "" : ` · ${amount(credits)} AI credits spent`;

  return <Popover.Root open={!!mode} onOpenChange={open => {
    cancel();
    setMode(open ? "pinned" : null);
  }}>
    <Popover.Trigger type="button"
      aria-label={tr("Usage · {{0}} tokens{{1}} · {{2}} estimated API value", tokens(total), spent, api)}
      className="flex h-6 shrink-0 items-baseline gap-1 whitespace-nowrap rounded-full px-2 leading-6 tabular-nums hover:bg-foreground/5 aria-expanded:bg-foreground/10"
      onPointerEnter={event => {
        cancel();
        if (event.pointerType === "mouse" && !mode) timer.current = window.setTimeout(() => setMode("hover"), 250);
      }}
      onClick={event => {
        if (mode !== "hover") return;
        event.preventDefault();
        cancel();
        setMode("pinned");
      }} onPointerLeave={leave}>
      <span className="text-foreground">{tokens(total)}</span> {tr("tokens")}
      <span className="ml-0.5 text-foreground/50">{value}</span>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content side="top" align="end" sideOffset={5} collisionPadding={10} aria-label={tr("Conversation usage")}
        onOpenAutoFocus={event => { if (mode === "hover") event.preventDefault(); }}
        onCloseAutoFocus={event => { if (document.activeElement !== document.body) event.preventDefault(); }}
        onPointerEnter={cancel} onPointerLeave={leave} onPointerDown={() => setMode("pinned")}
        className="scrollbar-overlay z-50 max-h-(--radix-popover-content-available-height) w-96 max-w-[calc(100vw-20px)] overflow-y-auto rounded-2xl border border-foreground/10 bg-popover dark:bg-[#222223] text-[13px] text-muted-foreground tabular-nums shadow-lg outline-none">
        <Breakdown spend={spend} />
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
