import { useTranslate } from "@/lib/i18n";
import type { Workspace } from "@/lib/workspaceCloud";

export default function MachineMinutes({ w, minutes }: { w: Workspace; minutes: number }) {
  const tr = useTranslate();
  const used = Math.ceil(w.used / 60);
  const reserved = Math.ceil(w.reserved / 60);
  return <div className="grid gap-3 tabular-nums">
    <p><strong className="text-xl font-medium">{used.toLocaleString()}</strong> {tr("of")} {minutes.toLocaleString()} {tr("used")}</p>
    <div className="flex h-2 overflow-hidden rounded-full bg-muted">
      <div className="bg-foreground" style={{ width: used / minutes * 100 + "%" }} />
      <div className="bg-foreground/30" style={{ width: (reserved - used) / minutes * 100 + "%" }} />
    </div>
    <p className="text-muted-foreground">{(reserved - used).toLocaleString()} {tr("reserved ·")} {Math.max(0, minutes - reserved).toLocaleString()} {tr("available")}</p>
  </div>;
}
