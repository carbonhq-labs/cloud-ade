import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import ProfileIcon from "@/components/ProfileIcon";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { Radio, RadioGroup } from "@/components/ui/radio";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { PROFILE_COLORS, PROFILE_ICONS, PROFILE_ICON_LABELS, type ProfileAppearance } from "@/lib/profileAppearance";
import { cn } from "@/lib/utils";

export default function ProjectAppearancePicker({ value, label, onChange, open, onOpenChange }: {
  value: ProfileAppearance & { image?: string };
  label: string;
  onChange: (value: ProfileAppearance) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const current = useRef<HTMLButtonElement>(null);
  const pickColor = (color: ProfileAppearance["color"]) => onChange({ icon: value.icon, color });
  const pickIcon = (icon: ProfileAppearance["icon"]) => onChange({ icon, color: value.color });
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <Tooltip>
        <TooltipTrigger render={<PopoverTrigger render={<Button variant="ghost" size="icon-sm" className="size-7 shrink-0" aria-label={label} />} />}>
              <ProfileIcon appearance={value} className="size-4" />
            </TooltipTrigger>
        <TooltipContent>Change icon and color</TooltipContent>
      </Tooltip>
      <PopoverContent align="start" sideOffset={6} collisionPadding={12} aria-label="Project icon and color"
          initialFocus={() => current.current}
          className="z-50 max-h-(--available-height) w-72 max-w-[calc(100vw-24px)] overflow-y-auto rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-md outline-none backdrop-blur-xl">
          {!value.image && <><RadioGroup aria-label="Project color" value={value.color} onValueChange={pickColor} className="grid grid-cols-8 gap-1">
            {PROFILE_COLORS.map((color) => (
              <Radio key={color.id} value={color.id} ref={value.color === color.id ? current : undefined} aria-label={color.label}
                className="flex size-7 cursor-pointer items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <span style={{ backgroundColor: `var(--profile-${color.id})` }}
                  className={cn("size-4 rounded-[4px]", value.color === color.id && "outline-2 outline-offset-2 outline-foreground")} />
              </Radio>
            ))}
          </RadioGroup>
          <div className="my-3 h-px bg-hairline" /></>}
          <RadioGroup aria-label="Project icon" columns={8} value={value.image ? null : value.icon} onValueChange={pickIcon} className="grid grid-cols-8 gap-1">
            {PROFILE_ICONS.map((icon) => (
              <Radio key={icon} value={icon} ref={value.image && value.icon === icon ? current : undefined} aria-label={PROFILE_ICON_LABELS[icon]}
                className={cn("flex size-7 cursor-pointer items-center justify-center rounded-md outline-none hover:bg-sidebar-accent/50 focus-visible:ring-2 focus-visible:ring-ring",
                  !value.image && value.icon === icon && "bg-sidebar-accent")}>
                <ProfileIcon appearance={{ color: value.color, icon }} className="size-5" />
              </Radio>
            ))}
          </RadioGroup>
        </PopoverContent>
    </Popover>
  );
}
