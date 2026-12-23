import * as React from "react"
import { renderElement } from "@ui-sdk/react/primitive"
import { Switch as SwitchPrimitive, SwitchThumb } from "@ui-sdk/react/switch"

import { cn } from "@/lib/utils"
import { useSettingReport } from "@/lib/settingReport"

/// The track the composer's own toggle draws by hand, made a control.
///
/// Sized a rung up from that one (`h-4 w-7` against its `h-3 w-5`): there the
/// track sits inside a toolbar button among other 12px chrome, here it is the
/// thing being pressed and has to take a click on its own.
function Switch({
  className,
  onCheckedChange,
  ...props
}: Omit<React.ComponentProps<typeof SwitchPrimitive>, "className"> & { className?: string }) {
  const report = useSettingReport()
  return (
    <SwitchPrimitive
      onCheckedChange={(checked, details) => {
        onCheckedChange?.(checked, details)
        report?.(checked)
      }}
      className={cn(
        "peer inline-flex h-4 w-7 shrink-0 cursor-pointer items-center rounded-full p-px transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 data-checked:bg-switch-on data-unchecked:bg-muted-foreground/30",
        className
      )}
      {...props}
    >
      <SwitchThumb
        className="pointer-events-none block size-3.5 rounded-full bg-background ring-0 transition-transform data-checked:translate-x-3 data-unchecked:translate-x-0"
      />
    </SwitchPrimitive>
  )
}

/// A switch with no look of its own, for a row that is one whole.
function SwitchBase({
  render,
  "data-slot": slot,
  ...props
}: Omit<React.ComponentProps<typeof SwitchPrimitive>, "className"> & { className?: string; "data-slot"?: string }) {
  return (
    <SwitchPrimitive
      render={(part, state) => renderElement("button", { ...part, "data-slot": slot }, render, state)}
      {...props}
    />
  )
}

export { Switch, SwitchBase }
