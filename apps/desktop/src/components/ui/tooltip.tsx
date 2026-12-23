import * as React from "react"
import {
  Tooltip as TooltipRoot,
  TooltipContent as TooltipPopup,
  TooltipTrigger,
  type TooltipProps,
} from "@ui-sdk/react/tooltip"

import { cn } from "@/lib/utils"
import { popupContainer } from "./layer"

const Delay = React.createContext(0)
const Shown = React.createContext(true)

/// Sets how long the pointer rests before the tooltips inside open.
function TooltipProvider({
  delay = 0,
  children,
}: {
  delay?: number
  children?: React.ReactNode
}) {
  return <Delay.Provider value={delay}>{children}</Delay.Provider>
}

/// UI SDK keeps a closed tooltip's content in the page. With hundreds of them
/// that is hundreds of hidden subtrees, so content mounts only while it shows.
function Tooltip({
  children,
  delay,
  open,
  defaultOpen,
  onOpenChange,
  onOpenChangeComplete,
  ...props
}: TooltipProps) {
  const inherited = React.useContext(Delay)
  const [shown, setShown] = React.useState(!!(open ?? defaultOpen))
  if (open && !shown) setShown(true)
  return (
    <TooltipRoot
      container={popupContainer}
      closeDelay={0}
      delay={delay ?? inherited}
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={(next, details) => {
        onOpenChange?.(next, details)
        if (next) setShown(true)
      }}
      onOpenChangeComplete={(next) => {
        onOpenChangeComplete?.(next)
        if (!next) setShown(false)
      }}
      {...props}
    >
      <Shown.Provider value={shown}>{children}</Shown.Provider>
    </TooltipRoot>
  )
}

// No arrow, by design — one removal here covers every tooltip in the app.
// `sideOffset` was 0 when the arrow filled the gap; without it the tooltip would
// sit flush against its trigger, so the gap moves here.
/// `shadow-xs`, and deliberately not one of the `--shadow-*` tokens. Those are
/// `none` in dark and tuned for a surface with area — a card, the composer — and
/// on something this small both read as a drawn edge under the frame rather than
/// as depth. A fixed alpha is fine here precisely because the tooltip is small:
/// it does nothing on a dark page, and on a light one it is the least a floating
/// frame can cast and still separate from what it covers. `shadow-md`, which this
/// was, is what the menus carry, and at a tooltip's size it read as a smudge.
function TooltipContent({
  className,
  side = "top",
  sideOffset = 6,
  collisionPadding = 0,
  ...props
}: Omit<React.ComponentProps<typeof TooltipPopup>, "className"> & {
  className?: string
}) {
  if (!React.useContext(Shown)) return null
  return (
    <TooltipPopup
      side={side}
      sideOffset={sideOffset}
      collisionPadding={collisionPadding}
      className={cn(
        "z-50 inline-flex w-fit max-w-xs origin-(--transform-origin) items-center gap-1.5 rounded-md border border-border bg-popover backdrop-blur-xl px-3 py-1.5 text-xs text-popover-foreground shadow-xs has-data-[slot=kbd]:pr-1.5 has-[>[data-slot=kbd]:first-child]:pl-1.5 has-[>[data-slot=kbd-group]:first-child]:pl-1.5 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 **:data-[slot=kbd]:relative **:data-[slot=kbd]:isolate **:data-[slot=kbd]:z-50 **:data-[slot=kbd]:rounded-sm data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
        className
      )}
      {...props}
    />
  )
}

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger }
