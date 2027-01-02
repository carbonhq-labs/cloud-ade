import { useEffect, useId, useState } from "react";
import { Popover } from "radix-ui";
import { Bot, CircleDot, FileText, MessageSquare, MessagesSquare } from "lucide-react";

import AgentIcon from "@/components/AgentIcon";
import { InboxGlyph18 } from "@/components/icons/nucleo";
import ProfileAvatar from "@/components/profile/ProfileAvatar";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useBrowserCut } from "@/hooks/useBrowserCut";
import { relativeTime } from "@/lib/format";
import { useTranslate } from "@/lib/i18n";
import { actorName, inboxEntries, rowAction, rowExcerpt, type AgentRow, type TeammateRow } from "@/lib/inbox";
import { cn } from "@/lib/utils";

const kinds = { comment: MessageSquare, mention: FileText, issue: CircleDot, share_thread: MessagesSquare, share_atom: Bot };

/// Who it is from, with a small mark for what kind of thing it is about.
function Sender({ row }: { row: TeammateRow }) {
  const Kind = row.channel ? MessagesSquare : kinds[row.kind] ?? MessageSquare;
  return (
    <span className="relative">
      <ProfileAvatar name={actorName(row)} avatar={null} size={28} />
      <span className="absolute -right-1.5 -bottom-1.5 grid size-4 place-items-center rounded-full bg-popover text-muted-foreground"><Kind className="size-2.5" /></span>
    </span>
  );
}

/// What teammates sent the reader and which of their own agents want them, above the profile on the rail.
export default function InboxButton({ agents, rows, workspace, failed, open, onOpenChange, onAgent, onRow, onReadAll }: {
  agents: AgentRow[];
  rows: TeammateRow[];
  /// The workspace the rows come from, absent without a Cloud account that has one.
  workspace?: string;
  failed: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAgent: (agent: AgentRow) => void;
  onRow: (row: TeammateRow) => void;
  onReadAll: () => void;
}) {
  const tr = useTranslate();
  const heading = useId();
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const [card, setCard] = useState<HTMLDivElement | null>(null);
  useBrowserCut(card, open);
  // A click on the browser page lands in Chromium, never in this document,
  // so Radix's outside-click never fires; the webview losing focus does.
  useEffect(() => {
    if (!open) return;
    const close = () => onOpenChange(false);
    window.addEventListener("blur", close);
    return () => window.removeEventListener("blur", close);
  }, [open, onOpenChange]);
  const unread = agents.length + rows.filter(row => row.unread).length;
  // A waiting agent stays until it is answered, so there is nothing to mark on it.
  const readable = unread - agents.filter(agent => agent.asking).length;
  const entries = open ? inboxEntries(agents, rows) : [];
  const pick = (go: () => void) => () => { onOpenChange(false); go(); };

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Tooltip open={!open && tooltipOpen} onOpenChange={setTooltipOpen}>
        <TooltipTrigger asChild>
          <Popover.Trigger asChild>
            <Button
              variant="ghost" size="icon" aria-label={unread ? tr("Inbox, {{0}} unread", unread) : tr("Inbox")}
              className={cn("relative size-9 text-muted-foreground transition-none hover:bg-sidebar-accent/50 hover:text-foreground dark:hover:bg-sidebar-accent/50 [&_svg:not([class*='size-'])]:size-4.5",
                open && "bg-sidebar-accent text-foreground")}
            >
              <InboxGlyph18 />
              {unread > 0 && <span aria-hidden className={cn("absolute top-1.5 right-1.5 size-1.5 rounded-full", unread > readable ? "bg-accent-command" : "bg-accent-add")} />}
            </Button>
          </Popover.Trigger>
        </TooltipTrigger>
        <TooltipContent side="right">{tr("Inbox")}</TooltipContent>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content
          ref={setCard} align="end" side="right" sideOffset={10} collisionPadding={12} aria-labelledby={heading}
          className="z-50 flex max-h-[min(36rem,var(--radix-popover-content-available-height))] w-96 max-w-[calc(100vw-24px)] origin-(--radix-popover-content-transform-origin) flex-col rounded-xl border border-border bg-popover text-popover-foreground shadow-md outline-none backdrop-blur-xl"
        >
          <div className="flex min-h-11 items-center gap-2 py-2 pr-2 pl-4">
            <h2 id={heading} className="text-ui font-medium">{tr("Inbox")}</h2>
            {workspace && <span className="min-w-0 truncate text-xs text-muted-foreground">{workspace}</span>}
            <Button size="xs" variant="ghost" className="ml-auto text-muted-foreground" disabled={!readable} onClick={onReadAll}>{tr("Mark all as read")}</Button>
          </div>
          {failed && <p role="alert" className="px-4 pb-2 text-xs text-destructive">{tr("Couldn’t reach your workspace. What teammates sent may be out of date.")}</p>}
          {entries.length ? <ul className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-1.5">
            {entries.map(({ agent, row, at }) => {
              const marked = agent ? true : row.unread;
              const excerpt = agent ? "" : rowExcerpt(row);
              return <li key={agent ? "agent:" + agent.sessionId : row.id}>
                <button type="button" onClick={pick(() => agent ? onAgent(agent) : onRow(row))}
                  className="flex w-full items-start gap-3 rounded-lg px-2.5 py-2 text-left outline-none hover:bg-accent focus-visible:bg-accent">
                  <span className="mt-0.5 shrink-0">
                    {agent ? <span aria-hidden className="grid size-7 place-items-center rounded-full bg-muted"><AgentIcon harness={agent.harness} className="size-4 text-muted-foreground" /></span>
                      : <Sender row={row} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-2">
                      <span className={cn("min-w-0 truncate text-ui", marked ? "font-medium" : "text-muted-foreground")}>{agent ? agent.title : actorName(row)}</span>
                      <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">{relativeTime(new Date(at).toISOString())}</span>
                    </span>
                    <span className={cn("line-clamp-2 text-xs", !marked && "text-muted-foreground")}>
                      {agent ? agent.asking ? tr("Waiting for you") : tr("Finished") : rowAction(row)}
                    </span>
                    {excerpt && <span className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{excerpt}</span>}
                  </span>
                  <span className="mt-1.5 flex size-2 shrink-0">
                    {marked && <span role="img" aria-label={agent?.asking ? tr("Waiting for you") : tr("Unread")}
                      className={cn("size-2 rounded-full", agent?.asking ? "bg-accent-command" : "bg-accent-add")} />}
                  </span>
                </button>
              </li>;
            })}
          </ul> : <div className="px-4 pt-4 pb-7 text-center">
            <p className="text-ui">{tr("You’re all caught up")}</p>
            <p className="mt-1 text-xs text-muted-foreground">{workspace
              ? tr("What teammates send you and agents that need you show up here.")
              : tr("Agents that finish or need you show up here.")}</p>
          </div>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
