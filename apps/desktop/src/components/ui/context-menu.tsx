import * as React from "react"
import {
  Menu,
  MenuContent,
  MenuContextTrigger,
  MenuItem,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  type MenuProps,
} from "@ui-sdk/react/menu"
import { ChevronRightIcon } from "lucide-react"

import { cn } from "@/lib/utils"
import { popupContainer } from "./layer"
import { menuKeys } from "./menu-keys"
import { portalled, SubmenuOffset, submenuOffset } from "./submenu"

type Classed<T> = Omit<T, "className" | "children"> & { className?: string; children?: React.ReactNode }

function ContextMenu(props: MenuProps) {
  return <Menu container={popupContainer} loop={false} {...props} />
}

const ContextMenuTrigger = MenuContextTrigger

// Anchored at the pointer rather than at a trigger box, so there is no
// trigger-width var to size against — `min-w` and the caller's own width do it.
function ContextMenuContent({
  className,
  onKeyDown,
  ...props
}: Classed<React.ComponentProps<typeof MenuContent>>) {
  return (
    <SubmenuOffset.Provider value={submenuOffset(className)}>
      <MenuContent
        onKeyDown={menuKeys(false, onKeyDown)}
        side="right"
        align="start"
        sideOffset={2}
        collisionPadding={0}
        className={cn(
          "z-50 max-h-(--available-height) min-w-32 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-popover backdrop-blur-xl p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-closed:overflow-hidden data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          className
        )}
        {...props}
      />
    </SubmenuOffset.Provider>
  )
}

function ContextMenuItem({
  className,
  variant = "default",
  ...props
}: Classed<React.ComponentProps<typeof MenuItem>> & {
  variant?: "default" | "destructive"
}) {
  return (
    <MenuItem
      data-variant={variant}
      className={cn(
        "group/context-menu-item relative flex cursor-default items-center gap-1.5 rounded-md px-1.5 py-1 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-[variant=destructive]:text-destructive data-[variant=destructive]:focus:bg-destructive/10 data-[variant=destructive]:focus:text-destructive dark:data-[variant=destructive]:focus:bg-destructive/20 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5 data-[variant=destructive]:*:[svg]:text-destructive",
        className
      )}
      {...props}
    />
  )
}

const ContextMenuSub = MenuSub

function ContextMenuSubTrigger({
  className,
  children,
  ...props
}: Classed<React.ComponentProps<typeof MenuSubTrigger>>) {
  return (
    <MenuSubTrigger
      className={cn(
        "flex cursor-default items-center gap-1.5 rounded-md px-1.5 py-1 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-open:bg-accent data-open:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      {children}
      <ChevronRightIcon className="ml-auto" />
    </MenuSubTrigger>
  )
}

function ContextMenuSubContent({
  className,
  onKeyDown,
  ...props
}: Classed<React.ComponentProps<typeof MenuSubContent>>) {
  // Portalled for the reason `DropdownMenuSubContent` is: a backdrop filter on
  // the parent frame makes it a containing block for fixed-position
  // descendants, which clips a submenu left inside it.
  return (
    <MenuSubContent
      render={portalled}
      onKeyDown={menuKeys(true, onKeyDown)}
      sideOffset={React.useContext(SubmenuOffset)}
      alignOffset={0}
      collisionPadding={0}
      className={cn(
        "z-50 w-max min-w-32 origin-(--transform-origin) overflow-hidden rounded-lg bg-popover backdrop-blur-xl p-1 text-popover-foreground shadow-lg ring-1 ring-foreground/10 duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
        className
      )}
      {...props}
    />
  )
}

export {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuSubContent,
}
