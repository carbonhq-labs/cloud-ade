import * as React from "react"
import { CheckIcon, MinusIcon } from "lucide-react"
import { Checkbox as CheckboxPrimitive, CheckboxIndicator } from "@ui-sdk/react/checkbox"
import { renderElement } from "@ui-sdk/react/primitive"

import { cn } from "@/lib/utils"

/// A checkbox with no look of its own; `"indeterminate"` is a partial pick.
function CheckboxBase({
  render,
  "data-slot": slot,
  ...props
}: Omit<React.ComponentProps<typeof CheckboxPrimitive>, "className"> & { className?: string; "data-slot"?: string }) {
  return (
    <CheckboxPrimitive
      render={(part, state) => renderElement("button", { ...part, "data-slot": slot }, render, state)}
      {...props}
    />
  )
}

/// The box every form and list ticks, drawn like the question card's. Its two
/// classes for size, `size-3.5` and `size-4`, stand in for a native box's.
function Checkbox({
  className,
  onCheckedChange,
  ...props
}: Omit<React.ComponentProps<typeof CheckboxPrimitive>, "className" | "children" | "onCheckedChange"> & {
  className?: string
  onCheckedChange?: (checked: boolean) => void
}) {
  return (
    <CheckboxPrimitive
      data-slot="checkbox"
      className={cn(
        "inline-flex size-3.5 shrink-0 items-center justify-center rounded-[4px] border border-input bg-transparent align-middle text-primary-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 data-checked:border-primary data-checked:bg-primary data-disabled:cursor-not-allowed data-disabled:opacity-50 data-indeterminate:border-primary data-indeterminate:bg-primary dark:bg-input/30 dark:data-checked:bg-primary dark:data-indeterminate:bg-primary",
        className
      )}
      onCheckedChange={onCheckedChange && ((next) => onCheckedChange(next === true))}
      {...props}
    >
      <CheckboxIndicator className="flex">
        {(state) => (state.indeterminate ? <MinusIcon className="size-3" /> : <CheckIcon className="size-3" />)}
      </CheckboxIndicator>
    </CheckboxPrimitive>
  )
}

export { Checkbox, CheckboxBase }
