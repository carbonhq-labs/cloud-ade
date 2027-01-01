import { useState, type ReactNode } from "react";
import { Ellipsis, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useTranslate } from "@/lib/i18n";

export type ItemAction = { label: string; icon: ReactNode; destructive?: boolean; run: () => Promise<unknown> | void };

/// The corner menu on a gallery card. A move can take a while, so the button says one is running.
export default function ItemMenu({ name, actions, onError, className = "absolute top-2 right-2" }: {
  name: string;
  actions: ItemAction[];
  onError: (message: string) => void;
  className?: string;
}) {
  const tr = useTranslate();
  const [busy, setBusy] = useState(false);
  if (!actions.length) return null;
  const run = async (action: ItemAction) => {
    setBusy(true);
    try { await action.run(); }
    catch (reason) { onError(String(reason)); }
    finally { setBusy(false); }
  };
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button variant="secondary" size="icon-xs" disabled={busy} className={className} aria-label={tr("Actions for {{0}}", name)}>
        {busy ? <Loader2 className="animate-spin" /> : <Ellipsis />}
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="min-w-44">
      {actions.map((action) => <DropdownMenuItem key={action.label} variant={action.destructive ? "destructive" : "default"} onSelect={() => void run(action)}>
        {action.icon}{action.label}
      </DropdownMenuItem>)}
    </DropdownMenuContent>
  </DropdownMenu>;
}
