import * as React from "react"
import {
  AlertDialog as AlertDialogRoot,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent as AlertDialogPopup,
  AlertDialogDescription as DescriptionPart,
  AlertDialogTitle as TitlePart,
  type AlertDialogProps,
} from "@ui-sdk/react/alert-dialog"

import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { popupContainer } from "./layer"

type Classed<T> = Omit<T, "className"> & { className?: string }

function AlertDialog(props: AlertDialogProps) {
  return <AlertDialogRoot container={popupContainer} {...props} />
}

function AlertDialogContent({
  className,
  ...props
}: Classed<React.ComponentProps<typeof AlertDialogPopup>>) {
  return (
    <>
      <AlertDialogBackdrop className="fixed inset-0 z-50 bg-black/50 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0" />
      <AlertDialogPopup
        className={cn(
          "fixed top-1/2 left-1/2 z-50 grid w-full max-w-100 -translate-x-1/2 -translate-y-1/2 gap-4 rounded-xl border border-border bg-popover backdrop-blur-xl p-5 text-popover-foreground shadow-lg data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          className
        )}
        {...props}
      />
    </>
  )
}

function AlertDialogHeader({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-dialog-header"
      className={cn("flex flex-col gap-1.5", className)}
      {...props}
    />
  )
}

/// Buttons run right-to-left in DOM order so the rightmost is the last child,
/// which is also where focus lands — the safest action, not the destructive one.
function AlertDialogFooter({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-dialog-footer"
      className={cn(
        "flex flex-col-reverse gap-2 sm:flex-row sm:justify-end",
        className
      )}
      {...props}
    />
  )
}

function AlertDialogTitle({
  className,
  ...props
}: Classed<React.ComponentProps<typeof TitlePart>>) {
  return (
    <TitlePart className={cn("text-ui font-medium", className)} {...props} />
  )
}

function AlertDialogDescription({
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

/// The confirm button.
///
/// `destructive` takes a solid red fill rather than the button's own
/// `destructive` variant, which is a tint — that one is for a control sitting
/// among others, and this is the one thing in the dialog that does something.
/// The same solid red the worktree notice's button uses, so the two ways to
/// reach a deletion look like the same action.
///
/// It is the caller's to set. Both of this app's dialogs happen to be
/// destructive, but a default of red would quietly colour the first one that
/// isn't.
function AlertDialogAction({
  className,
  destructive = false,
  variant,
  ...props
}: Classed<React.ComponentProps<typeof AlertDialogClose>> & {
  destructive?: boolean
  variant?: "default" | "ghost"
}) {
  return (
    <AlertDialogClose
      className={cn(
        buttonVariants({ variant, size: "sm" }),
        "text-ui",
        destructive &&
          "bg-destructive text-white hover:bg-destructive/90 focus-visible:ring-destructive/40",
        className
      )}
      {...props}
    />
  )
}

function AlertDialogCancel({
  className,
  ...props
}: Classed<React.ComponentProps<typeof AlertDialogClose>>) {
  return (
    <AlertDialogClose
      className={cn(
        buttonVariants({ variant: "outline", size: "sm" }),
        "text-ui",
        className
      )}
      {...props}
    />
  )
}

export {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
}
export { AlertDialogTrigger } from "@ui-sdk/react/alert-dialog"
