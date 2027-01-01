import { useTranslate } from "@/lib/i18n";
import { KeyRound } from "lucide-react";
import { Popover } from "radix-ui";
import { useState } from "react";

import VaultPanel from "@/components/browser/vault/VaultPanel";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { openInBrowser, type BrowserTab } from "@/lib/browser";
import { answerSignin, hideLogins, useSignin } from "@/lib/passwords";
import { IS_MAC } from "@/lib/platform";

function originOf(url: string) {
  try {
    const { origin } = new URL(url);
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
}

/// The key in the browser's toolbar, and the vault under it. A Mac's alone.
export default function VaultButton({ sessionId, tab, className }: { sessionId: string; tab?: BrowserTab; className?: string }) {
  const tr = useTranslate();
  const [open, setOpen] = useState(false);
  const signin = useSignin(tab?.id);
  if (!IS_MAC) return null;
  return (
    <Popover.Root modal open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Popover.Trigger asChild>
            <Button type="button" variant="ghost" size="icon" className={className} aria-label={tr("Passwords")}><KeyRound className="size-4" /></Button>
          </Popover.Trigger>
        </TooltipTrigger>
        <TooltipContent side="top">{tr("Passwords")}</TooltipContent>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content align="end" alignOffset={-40} sideOffset={0} collisionPadding={8} aria-label={tr("Passwords")}
          className="z-[60] h-[min(27.5rem,var(--radix-popover-content-available-height))] w-[37.5rem] max-w-[calc(100vw-16px)] rounded-2xl bg-popover border border-foreground/15 shadow-(--shadow-surface) outline-none backdrop-blur-xl">
          <VaultPanel
            className="h-full overflow-hidden rounded-[calc(var(--radius-2xl)-1px)]"
            page={tab && { url: tab.url, title: tab.title, origin: originOf(tab.url), signin }}
            onFill={tab && ((login) => answerSignin(tab.id, { kind: "fill", id: login.id }).then(() => {
              if (signin) hideLogins(signin, "next step");
              setOpen(false);
            }))}
            onOpen={(url) => {
              setOpen(false);
              void openInBrowser(sessionId, url, true).catch(() => undefined);
            }}
          />
          <Popover.Arrow asChild>
            <svg width="22" height="9" viewBox="0 0 22 9" className="-mt-px block">
              {/* Drawn pointing down, and turned by Radix. One pixel deep into the panel, over its edge. */}
              <path d="M0 -1 V0 C5 0 7 8 11 8 C15 8 17 0 22 0 V-1 Z" className="fill-(--surface-card)" />
              <path d="M0 0 C5 0 7 8 11 8 C15 8 17 0 22 0" className="fill-none stroke-foreground/15" />
            </svg>
          </Popover.Arrow>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
