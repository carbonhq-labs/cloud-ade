import Segmented from "@/components/Segmented";
import { useTranslate } from "@/lib/i18n";
import type { Level } from "@/lib/spaceTabs";

/// Personal or Workspace, drawn only for someone whose workspace shares Spaces.
export default function LevelSwitch({ level, onPick, className }: { level: Level; onPick: (level: Level) => void; className?: string }) {
  const tr = useTranslate();
  return <Segmented value={level} label={tr("Whose items to show")} onPick={onPick} className={className}
    options={[{ value: "personal", label: tr("Personal") }, { value: "workspace", label: tr("Workspace") }]} />;
}
