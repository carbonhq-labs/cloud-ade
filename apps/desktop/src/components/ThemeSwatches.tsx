import { fixedChoice, useSettingReport } from "@/lib/settingReport";
import { palette } from "@/lib/palettes";

import { useTheme } from "@/hooks/useTheme";
import { resolvedModeFor, THEMES } from "@/lib/theme";
import { Radio, RadioGroup } from "@/components/ui/radio";
import { cn } from "@/lib/utils";

export default function ThemeSwatches({
  labelledBy,
  label,
  compact,
}: {
  labelledBy?: string;
  label?: string;
  compact?: boolean;
}) {
  const { theme, mode, setTheme: applyTheme } = useTheme();
  const report = useSettingReport();
  const setTheme = (name: (typeof THEMES)[number]["id"]) => {
    applyTheme(name);
    report?.(fixedChoice(name));
  };

  return (
    <RadioGroup
      value={theme}
      onValueChange={setTheme}
      aria-labelledby={labelledBy}
      aria-label={label}
      className={cn("flex items-start", compact ? "gap-2" : "gap-3")}
    >
      {THEMES.map(({ id: name, label }) => (
        <Radio
          key={name}
          value={name}
          aria-label={compact ? label : undefined}
          className="group flex cursor-pointer flex-col items-center gap-1.5 outline-none"
        >
          <span
            style={{ background: palette(name, resolvedModeFor(name, mode)).background }}
            data-theme={name}
            // What clicking it gives: the reader's chosen mode as this
            // theme renders it, not the document's. On a dark-only theme the
            // document is dark while a light reader stays light, and every
            // other swatch has to say so.
            data-mode={resolvedModeFor(name, mode)}
            className={cn(
              "theme-swatch rounded-md border transition-colors",
              compact ? "size-8" : "size-12",
              // An outline, not a ring: a ring's offset is painted in a
              // colour, and the page under it is glass with no fill to match.
              theme === name
                ? "border-transparent outline-2 outline-offset-2 outline-ring"
                : "border-border group-hover:border-muted-foreground/60 group-focus-visible:border-ring",
            )}
          />
          {!compact && (
            <span
              className={cn("text-ui", theme === name ? "text-foreground" : "text-muted-foreground")}
            >
              {label}
            </span>
          )}
        </Radio>
      ))}
    </RadioGroup>
  );
}
