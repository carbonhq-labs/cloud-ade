import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

import { CUSTOM_HANDOFF_ICON, CUSTOM_HANDOFF_ICONS, handoffIcon } from "@/components/composer/handoffIcons";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { Radio, RadioGroup } from "@/components/ui/radio";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { HANDOFF_ICON_IDS } from "@/lib/handoff";
import type { HandoffIconId } from "@/lib/handoff";
import { cn } from "@/lib/utils";

const COLUMNS = 8;

/// The default leads the grid, so a picked glyph can be taken back.
const CHOICES: (HandoffIconId | undefined)[] = [undefined, ...HANDOFF_ICON_IDS];

/// A custom button's glyph, picked from a grid in a popover — the profile
/// picker's shape, without its colors, since the row stays neutral.
export default function HandoffIconPicker({
  value,
  name,
  onChange,
}: {
  value: HandoffIconId | undefined;
  /// The button's name, for the trigger's accessible label.
  name: string;
  onChange: (icon: HandoffIconId | undefined) => void;
}) {
  const current = useRef<HTMLButtonElement>(null);
  const picked = value && CHOICES.includes(value) ? value : "default";
  const Current = handoffIcon(null, value);

  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger render={<PopoverTrigger render={<Button variant="outline" size="icon" className="shrink-0" aria-label={`Icon for ${name}`} />} />}>
              <Current className="size-3.5" strokeWidth={1.5} />
            </TooltipTrigger>
        <TooltipContent>Change icon</TooltipContent>
      </Tooltip>
      <PopoverContent
          align="start"
          sideOffset={6}
          collisionPadding={12}
          aria-label="Button icon"
          initialFocus={() => current.current}
          className="z-50 max-h-(--available-height) w-72 max-w-[calc(100vw-24px)] overflow-y-auto rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-md outline-none backdrop-blur-xl"
        >
          <RadioGroup
            aria-label="Button icon"
            className="grid grid-cols-8 gap-1"
            columns={COLUMNS}
            value={picked}
            onValueChange={(next) => onChange(next === "default" ? undefined : next)}
          >
            {CHOICES.map((icon) => {
              const id = icon ?? "default";
              const { Icon, label } = icon
                ? CUSTOM_HANDOFF_ICONS[icon]
                : { Icon: CUSTOM_HANDOFF_ICON, label: "Default" };
              return (
                <Radio
                  key={id}
                  value={id}
                  ref={id === picked ? current : undefined}
                  aria-label={label}
                  className={cn(
                    "flex size-7 cursor-pointer items-center justify-center rounded-md outline-none hover:bg-sidebar-accent/50 focus-visible:ring-2 focus-visible:ring-ring",
                    id === picked && "bg-sidebar-accent",
                  )}
                >
                  <Icon className="size-4" strokeWidth={1.5} />
                </Radio>
              );
            })}
          </RadioGroup>
        </PopoverContent>
    </Popover>
  );
}
