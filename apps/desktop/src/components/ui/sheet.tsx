import * as React from "react"
import {
  DialogBackdrop,
  DialogClose,
  DialogContent,
} from "@ui-sdk/react/dialog"
import { X } from "lucide-react"

import { cn } from "@/lib/utils"

/// A dialog docked to the window's right edge, for editing one thing while the
/// page it came from stays in view behind the scrim. Same overlay as `dialog`,
/// so the two read as one family.
function SheetContent({
  className,
  children,
  ...props
}: Omit<
  React.ComponentProps<typeof DialogContent>,
  "className" | "children"
> & {
  className?: string
  children?: React.ReactNode
}) {
  return (
    <>
      <DialogBackdrop className="fixed inset-0 z-50 bg-black/50 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0" />
      <DialogContent
        className={cn(
          "fixed inset-y-0 right-0 left-auto z-50 flex h-auto w-[min(100%,36rem)] flex-col border-l border-border bg-popover text-popover-foreground shadow-lg outline-none data-open:animate-in data-open:slide-in-from-right-8 data-open:fade-in-0 data-closed:animate-out data-closed:slide-out-to-right-8 data-closed:fade-out-0",
          className
        )}
        {...props}
      >
        {children}
        <DialogClose className="absolute top-4 right-4 grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none">
          <X className="size-4" />
          <span className="sr-only">Close</span>
        </DialogClose>
      </DialogContent>
    </>
  )
}

export { SheetContent }
export {
  Dialog as Sheet,
  DialogDescription as SheetDescription,
  DialogTitle as SheetTitle,
} from "@/components/ui/dialog"
