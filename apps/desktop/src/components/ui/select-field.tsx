import { useId, type ComponentProps, type ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectItemText,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/react/select";
import { Button } from "@/components/ui/button";
import { popupContainer } from "@/components/ui/layer";
import { cn } from "@/lib/utils";
import { fixedChoice, useSettingReport } from "@/lib/settingReport";

type Value = string | number;

type Option<T extends Value> = {
  value: T;
  label: string;
  description?: string;
  disabled?: boolean;
};

function optionKey(value: Value) {
  return `${typeof value}:${value}`;
}

export function SelectField<T extends Value>({
  label,
  value,
  options,
  onChange,
  placeholder = "Choose…",
  disabled,
  required,
  size,
  variant = "outline",
  className,
  roundedMenu,
  triggerContent,
  renderIcon,
  onClosed,
}: {
  label: string;
  value: T | null;
  options: readonly Option<T>[];
  onChange: (value: T) => void;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  size?: ComponentProps<typeof Button>["size"];
  variant?: "outline" | "ghost";
  className?: string;
  roundedMenu?: boolean;
  triggerContent?: ReactNode;
  renderIcon?: (value: T) => ReactNode;
  onClosed?: () => void;
}) {
  const id = useId();
  const report = useSettingReport();
  const selected = options.find((option) => option.value === value);
  return (
    <Select
      container={popupContainer}
      value={selected ? optionKey(selected.value) : null}
      disabled={disabled || options.length === 0}
      required={required}
      onOpenChangeComplete={(open) => !open && onClosed?.()}
      onValueChange={(key) => {
        const option = options.find((item) => optionKey(item.value) === key);
        if (!option) return;
        onChange(option.value);
        report?.(fixedChoice(option.value));
      }}
    >
      <SelectTrigger
        render={
          <Button
            data-slot="select-field-trigger"
            variant={variant}
            size={size}
            aria-label={label}
            className={cn(
              "min-w-0 justify-between gap-2 pe-2 text-start font-normal transition-colors duration-150 ease-out data-placeholder:text-muted-foreground",
              className,
            )}
          />
        }
      >
        {selected && !triggerContent && renderIcon && (
          <span aria-hidden className="shrink-0">
            {renderIcon(selected.value)}
          </span>
        )}
        <span className={triggerContent ? "sr-only" : "truncate"}>
          <SelectValue>{selected?.label ?? placeholder}</SelectValue>
        </span>
        {triggerContent ?? (
          <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" strokeWidth={1.5} />
        )}
      </SelectTrigger>
      <SelectContent
        align="start"
        sideOffset={4}
        collisionPadding={8}
        className={cn(
          "z-50 max-h-(--available-height) w-max max-w-[min(22rem,var(--available-width))] min-w-[min(var(--anchor-width),var(--available-width))] overflow-x-hidden overflow-y-auto bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 backdrop-blur-xl",
          roundedMenu ? "rounded-[18px]" : "rounded-lg",
        )}
      >
        {options.map(({ value, label, description, disabled }, index) => {
          const descriptionId = description ? `${id}-${index}` : undefined;
          return (
            <SelectItem
              key={optionKey(value)}
              value={optionKey(value)}
              disabled={disabled}
              label={label}
              aria-describedby={descriptionId}
              className={cn(
                "relative flex min-h-7 cursor-default items-center py-1 pe-7 text-ui outline-none select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:opacity-50",
                roundedMenu ? "rounded-full ps-3" : "rounded-[calc(var(--radius-lg)-4px)] ps-2",
              )}
            >
              {renderIcon && (
                <span aria-hidden className="me-2 shrink-0">
                  {renderIcon(value)}
                </span>
              )}
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <SelectItemText>{label}</SelectItemText>
                {description && (
                  <span id={descriptionId} className="block text-xs opacity-70">
                    {description}
                  </span>
                )}
              </span>
              <SelectItemIndicator className="absolute end-2 flex items-center">
                <Check aria-hidden className="size-3.5" />
              </SelectItemIndicator>
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}
