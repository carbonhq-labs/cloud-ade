import { useRef, useState } from "react";
import { ImagePlus } from "lucide-react";
import { Popover } from "radix-ui";
import ProfileIcon from "@/components/ProfileIcon";
import { useRovingGroup } from "@/components/ThemeSwatches";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { DEFAULT_PROFILE_APPEARANCE, PROFILE_COLORS, PROFILE_ICONS, PROFILE_ICON_LABELS, type ProfileAppearance } from "@/lib/profileAppearance";
import { isDefaultAppearance, PROJECT_IMAGE_TYPES, readProjectImage, type ProjectAppearance } from "@/lib/projectAppearance";
import { cn } from "@/lib/utils";

/// A project's mark, as a button opening its colors, icons and image upload.
export default function ProjectAppearancePicker({ value, label, onChange, open, onOpenChange, className }: {
  value: ProjectAppearance;
  label: string;
  onChange: (value: ProjectAppearance) => void;
  className?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string>();
  const upload = async (file: File) => {
    setError(undefined);
    setReading(true);
    try {
      const image = await readProjectImage(file);
      onChange({ icon: value.icon, color: value.color, image });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setReading(false);
    }
  };
  const colorIndex = PROFILE_COLORS.findIndex((color) => color.id === value.color);
  const iconIndex = PROFILE_ICONS.indexOf(value.icon);
  const pickColor = (color: ProfileAppearance["color"]) => onChange({ icon: value.icon, color });
  const pickIcon = (icon: ProfileAppearance["icon"]) => onChange({ icon, color: value.color });
  const colors = useRovingGroup(PROFILE_COLORS.length, colorIndex, (index) => pickColor(PROFILE_COLORS[index].id));
  const icons = useRovingGroup(PROFILE_ICONS.length, iconIndex, (index) => pickIcon(PROFILE_ICONS[index]));
  return (
    <Popover.Root open={open} onOpenChange={(next) => {
      if (next) setError(undefined);
      onOpenChange?.(next);
    }}>
      {/* Outside the popover, so a pick still lands if the system's dialog closes it. */}
      <input ref={picker} type="file" accept={PROJECT_IMAGE_TYPES} hidden onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) void upload(file);
      }} />
      <Tooltip>
        <TooltipTrigger asChild>
          <Popover.Trigger asChild>
            <Button variant="ghost" size="icon-sm" className={cn("size-7 shrink-0", className)} aria-label={label}>
              <ProfileIcon appearance={value} className="size-4" />
            </Button>
          </Popover.Trigger>
        </TooltipTrigger>
        <TooltipContent>Change icon and color</TooltipContent>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} collisionPadding={12} aria-label="Project icon and color"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (value.image ? icons.refs.current[iconIndex] : colors.refs.current[colorIndex])?.focus();
          }}
          className="z-50 max-h-(--radix-popover-content-available-height) w-72 max-w-[calc(100vw-24px)] overflow-y-auto rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-md outline-none backdrop-blur-xl">
          {!value.image && <><div role="radiogroup" aria-label="Project color" onKeyDown={colors.onKeyDown} className="grid grid-cols-8 gap-1">
            {PROFILE_COLORS.map((color, index) => (
              <button key={color.id} ref={(node) => { colors.refs.current[index] = node; }} type="button" role="radio" aria-label={color.label}
                aria-checked={value.color === color.id} tabIndex={index === colorIndex ? 0 : -1}
                onClick={() => pickColor(color.id)}
                className="flex size-7 cursor-pointer items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <span style={{ backgroundColor: `var(--profile-${color.id})` }}
                  className={cn("size-4 rounded-[4px]", value.color === color.id && "outline-2 outline-offset-2 outline-foreground")} />
              </button>
            ))}
          </div>
          <div className="my-3 h-px bg-hairline" /></>}
          <div role="radiogroup" aria-label="Project icon" className="grid grid-cols-8 gap-1" onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const next = (iconIndex + (event.key === "ArrowDown" ? 8 : -8) + PROFILE_ICONS.length) % PROFILE_ICONS.length;
              pickIcon(PROFILE_ICONS[next]);
              icons.refs.current[next]?.focus();
            } else icons.onKeyDown(event);
          }}>
            {PROFILE_ICONS.map((icon, index) => (
              <button key={icon} ref={(node) => { icons.refs.current[index] = node; }} type="button" role="radio" aria-label={PROFILE_ICON_LABELS[icon]}
                aria-checked={!value.image && value.icon === icon} tabIndex={index === iconIndex ? 0 : -1}
                onClick={() => pickIcon(icon)}
                className={cn("flex size-7 cursor-pointer items-center justify-center rounded-md outline-none hover:bg-sidebar-accent/50 focus-visible:ring-2 focus-visible:ring-ring",
                  !value.image && value.icon === icon && "bg-sidebar-accent")}>
                <ProfileIcon appearance={{ color: value.color, icon }} className="size-5" />
              </button>
            ))}
          </div>
          <div className="my-3 h-px bg-hairline" />
          <div className="flex items-center justify-between gap-2" aria-busy={reading}>
            <Button type="button" variant="outline" size="sm" disabled={reading} onClick={() => picker.current?.click()}>
              <ImagePlus />{reading ? "Opening image…" : value.image ? "Replace image" : "Upload image"}
            </Button>
            {!isDefaultAppearance(value) && <Button type="button" variant="ghost" size="sm" disabled={reading}
              onClick={() => { setError(undefined); onChange(DEFAULT_PROFILE_APPEARANCE); }}>Use default</Button>}
          </div>
          {error && <p role="alert" className="mt-2 text-ui text-destructive">{error}</p>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
