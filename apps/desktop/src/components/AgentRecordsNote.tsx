import { useTranslate } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/// Says why Claude Code and Codex runs outside Carbon are missing from a token
/// count, and links to the switch that adds them. Drawn instead of letting the
/// count read low with nothing said (#10).
export default function AgentRecordsNote({
  machines,
  onSettings,
  className,
  inline = false,
}: {
  /// Which machines hold back, where more than one could. Omitted for one.
  machines?: string[];
  onSettings?: () => void;
  className?: string;
  /// A span inside a line of other text, rather than a line of its own.
  inline?: boolean;
}) {
  const tr = useTranslate();
  const where = machines?.length ? ` on ${machines.join(", ")}` : "";
  const Tag = inline ? "span" : "p";
  return (
    <Tag className={cn("text-xs text-muted-foreground", className)}>
      {tr("Claude Code and Codex runs outside Carbon")}{where} {tr("aren’t counted.")}
      {onSettings && (
        <>
          {" "}
          <button
            type="button"
            onClick={onSettings}
            className="rounded-sm text-foreground underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none"
          >
            {tr("Count them in Settings")}
          </button>
        </>
      )}
    </Tag>
  );
}
