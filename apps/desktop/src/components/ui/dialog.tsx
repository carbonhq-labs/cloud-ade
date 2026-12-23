import * as React from "react"
import {
  Dialog as DialogRoot,
  DialogBackdrop,
  DialogClose,
  DialogContent as DialogPopup,
  DialogDescription as DescriptionPart,
  DialogTitle as TitlePart,
  type DialogProps,
} from "@ui-sdk/react/dialog"
import { X } from "lucide-react"

import { cn } from "@/lib/utils"
import { popupContainer } from "./layer"

type Classed<T> = Omit<T, "className"> & { className?: string }

const Dismissible = React.createContext<[boolean, (dismissible: boolean) => void]>([true, () => {}])

/// `dismissible` off is for a dialog whose work is still running: Escape and
/// the backdrop do nothing, and the backdrop stops promising otherwise. The
/// content takes it too, for a dialog whose parts live in another component.
function Dialog({ dismissible: own = true, children, ...props }: DialogProps) {
  const [content, setContent] = React.useState(true)
  const dismissible = own && content
  const shared = React.useMemo(() => [dismissible, setContent] as [boolean, typeof setContent], [dismissible])
  return (
    <DialogRoot container={popupContainer} dismissible={dismissible} {...props}>
      <Dismissible.Provider value={shared}>
        {children}
      </Dismissible.Provider>
    </DialogRoot>
  )
}

/// Frame, overlay and animation match `alert-dialog`'s exactly: to a reader the
/// two are the same object, and they differ only in whether the app is asking a
/// question or the reader opened something.
///
/// That difference is the close cross. An alert is answered by its own buttons,
/// so it carries no dismiss; a dialog the reader opened is dismissed rather than
/// answered, and Escape alone is a way out only for people who already know it
/// is there.
function DialogContent({
  className,
  children,
  showClose = true,
  dismissible: own = true,
  ...props
}: Omit<React.ComponentProps<typeof DialogPopup>, "className" | "children"> & {
  className?: string
  children?: React.ReactNode
  /// Off where the header's right end holds a control of its own.
  showClose?: boolean
  dismissible?: boolean
}) {
  const [dismissible, setDismissible] = React.useContext(Dismissible)
  React.useLayoutEffect(() => {
    setDismissible(own)
    return () => setDismissible(true)
  }, [own, setDismissible])
  return (
    <>
      <DialogBackdrop
        // Lifts under the pointer because a click there closes the dialog; an
        // alert's overlay, which a click does not close, stays put. Light lifts
        // less, its scrim already reading thinner over a bright page. Durations
        // are set raw: `duration-250` also sets `--tw-duration`, which would
        // slow the open and close fades with it.
        className={cn(
          "fixed inset-0 z-50 bg-black/50 transition-colors [transition-duration:250ms] data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
          dismissible && "hover:bg-black/48 dark:hover:bg-black/40"
        )}
      />
      <DialogPopup
        className={cn(
          "fixed top-1/2 left-1/2 z-50 grid w-full max-w-100 -translate-x-1/2 -translate-y-1/2 gap-4 rounded-xl border border-border bg-popover backdrop-blur-xl p-5 text-popover-foreground shadow-lg data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          className
        )}
        {...props}
      >
        {children}
        {showClose && (
          <DialogClose className="absolute top-5 right-5 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none">
            <X className="size-4" />
            <span className="sr-only">Close</span>
          </DialogClose>
        )}
      </DialogPopup>
    </>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-1.5", className)}
      {...props}
    />
  )
}

function DialogTitle({
  className,
  ...props
}: Classed<React.ComponentProps<typeof TitlePart>>) {
  return (
    <TitlePart className={cn("text-ui font-medium", className)} {...props} />
  )
}

function DialogDescription({
  className,
  ...props
}: Classed<React.ComponentProps<typeof DescriptionPart>>) {
  return (
    <DescriptionPart
      className={cn("text-ui text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
}
export { DialogTrigger } from "@ui-sdk/react/dialog"
