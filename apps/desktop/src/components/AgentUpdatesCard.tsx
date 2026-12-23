import { Check, X } from "lucide-react";
import { useState } from "react";

import AgentIcon from "@/components/AgentIcon";
import { WithShortcut } from "@/components/NoticeStack";
import { Button } from "@/components/ui/button";
import Spinner from "@/components/ui/spinner";
import {
  agentRows,
  cardShown,
  closeAgentUpdates,
  updateAgentInTerminal,
  updateAgents,
  useAgentUpdates,
  type AgentRow,
} from "@/hooks/useAgentUpdates";
import { useBrowserCut } from "@/hooks/useBrowserCut";
import { useEnabledNativeAgents } from "@/hooks/useEnabledAgents";
import { useHotkey } from "@/hooks/useHotkey";

/// The agents whose CLI is behind, top right until they are updated or the
/// reader closes it. No timer, `WhatsNewCard`'s reason.
///
/// Closing it never stops an update already asked for, and one that then fails
/// brings the card back.
export default function AgentUpdatesCard() {
  const updates = useAgentUpdates();
  const enabled = useEnabledNativeAgents();
  const rows = agentRows(updates, enabled);
  if (!cardShown(rows, updates.closed)) return null;
  return <Card rows={rows} failed={updates.failed} />;
}

function Card({ rows, failed }: { rows: AgentRow[]; failed: Partial<Record<string, string>> }) {
  // The browser page is a native view above the DOM, so the card is cut out of
  // it rather than drawn behind it.
  const [card, setCard] = useState<HTMLDivElement | null>(null);
  useBrowserCut(card, true);

  const several = rows.length > 1;
  // A failed agent is tried again by Update all alone: its own row offers
  // Terminal, where the reason can be seen.
  const ready = rows
    .filter((r) => r.status === "behind" || (several && r.status === "failed"))
    .map((r) => r.update.harness);
  // Platform-only, since Ctrl+U on a Mac deletes to the line start in the
  // composer.
  useHotkey("agent.update", () => updateAgents(ready), {
    enabled: ready.length > 0,
    platformOnly: true,
  });

  return (
    <div
      ref={setCard}
      role="region"
      aria-label="Agent updates"
      className="fixed top-(--titlebar-h) right-3 z-50 flex w-72 flex-col rounded-lg bg-popover text-popover-foreground shadow-(--shadow-ring) backdrop-blur-xl animate-in fade-in slide-in-from-top-2"
    >
      <div className="flex items-center justify-between pt-1.5 pr-1.5 pl-3">
        <span className="text-ui font-medium">
          {several ? "Agent updates available" : "Agent update available"}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Close agent updates"
          className="text-muted-foreground"
          onClick={() => closeAgentUpdates(rows)}
        >
          <X className="size-3.5" />
        </Button>
      </div>
      <ul className="flex flex-col gap-1 pt-1.5 pr-2.5 pb-2.5 pl-3" aria-live="polite">
        {rows.map((row) => (
          <Row
            key={row.update.harness}
            row={row}
            alone={!several}
            failure={failed[row.update.harness]}
          />
        ))}
      </ul>
      {several && (
        <div className="px-2.5 pb-2.5">
          <WithShortcut ids={ready.length ? ["agent.update"] : []}>
            <Button
              type="button"
              size="sm"
              aria-disabled={!ready.length}
              className="w-full aria-disabled:cursor-default aria-disabled:opacity-50"
              onClick={() => updateAgents(ready)}
            >
              Update all
            </Button>
          </WithShortcut>
        </div>
      )}
    </div>
  );
}

function Row({ row, alone, failure }: { row: AgentRow; alone: boolean; failure?: string }) {
  const { update, status } = row;
  const note =
    status === "waiting"
      ? "Waiting for its thread to finish"
      : status === "failed"
        ? `Failed: ${failure}`
        : null;

  return (
    <li className="flex min-h-6 items-center gap-2 text-ui">
      <AgentIcon harness={update.harness} className="size-4 shrink-0" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{update.label}</span>
        {note && (
          <span
            className="line-clamp-3 text-ui-sm break-words text-muted-foreground"
            title={status === "failed" ? failure : undefined}
          >
            {note}
          </span>
        )}
      </span>
      {status === "behind" && (
        <WithShortcut ids={alone ? ["agent.update"] : []}>
          <Button
            type="button"
            variant={alone ? "default" : "outline"}
            size="xs"
            aria-label={`Update ${update.label}`}
            onClick={() => updateAgents([update.harness])}
          >
            Update
          </Button>
        </WithShortcut>
      )}
      {status === "failed" && (
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={() => updateAgentInTerminal(update.harness)}
        >
          Run in Terminal
        </Button>
      )}
      {status === "queued" && <Status>Waiting…</Status>}
      {status === "running" && (
        <Status>
          <Spinner className="size-3" />
          Updating…
        </Status>
      )}
      {status === "done" && (
        <Status>
          <Check className="size-3" strokeWidth={2} />
          Updated
        </Status>
      )}
    </li>
  );
}

function Status({ children }: { children: React.ReactNode }) {
  return (
    <span className="flex h-6 shrink-0 items-center gap-1 px-1 text-muted-foreground">{children}</span>
  );
}
