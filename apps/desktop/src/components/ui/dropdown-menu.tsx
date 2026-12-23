import * as React from "react"
import { flushSync } from "react-dom"
import {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuItemIndicator,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
  type MenuProps,
} from "@ui-sdk/react/menu"

import { cn } from "@/lib/utils"
import { popupContainer } from "./layer"
import { menuKeys } from "./menu-keys"
import { portalled, SubmenuOffset, submenuOffset } from "./submenu"
import { CheckIcon, ChevronRightIcon } from "lucide-react"

export const DropdownMenuClass = React.createContext<string | undefined>(
  undefined
)

type Classed<T> = Omit<T, "className" | "children"> & { className?: string; children?: React.ReactNode }

/// The SDK's checkable items report a change alone, and stay open. Ours close
/// like any other row, and `onSelect` also hears a press on the row already
/// picked; `preventDefault` in it keeps the menu open.
function useSelect(onSelect?: (event: Event) => void, closeOnSelect = true) {
  const [held, setHeld] = React.useState(false)
  return {
    closeOnSelect: closeOnSelect && !held,
    onClick: (event: React.MouseEvent) => {
      if (event.currentTarget.getAttribute("aria-disabled") === "true") return
      const select = new Event("select", { cancelable: true })
      onSelect?.(select)
      if (select.defaultPrevented !== held)
        flushSync(() => setHeld(select.defaultPrevented))
    },
  }
}

function DropdownMenu(props: MenuProps) {
  return <Menu container={popupContainer} loop={false} {...props} />
}

const DropdownMenuTrigger = MenuTrigger

/// `backdrop-blur-xl` is what makes `--popover`'s glass readable, and every
/// floating frame here carries it — menu, submenu, dialog, tooltip. The token
/// lets a lot through on purpose (see `--veil-float`), so without the blur the
/// transcript under a menu shows between its own words. Where the surface is
/// opaque the blur is invisible but still costs a pass, so App.css drops it.
function DropdownMenuContent({
  className,
  align = "start",
  sideOffset = 4,
  onKeyDown,
  ...props
}: Classed<React.ComponentProps<typeof MenuContent>>) {
  const menuClass = React.useContext(DropdownMenuClass)
  return (
    <SubmenuOffset.Provider value={submenuOffset(cn(menuClass, className))}>
      <MenuContent
        onKeyDown={menuKeys(false, onKeyDown)}
        sideOffset={sideOffset}
        collisionPadding={0}
        align={align}
        className={cn(
          "z-50 max-h-(--available-height) w-(--anchor-width) min-w-[min(8rem,var(--available-width))] max-w-(--available-width) origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-popover backdrop-blur-xl p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-closed:overflow-hidden data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 motion-reduce:data-open:animate-none motion-reduce:data-closed:animate-none",
          menuClass,
          className
        )}
        {...props}
      />
    </SubmenuOffset.Provider>
  )
}

/// `role` stands, for a row that is really a switch: UI SDK writes its own over one passed as a prop.
function DropdownMenuItem({
  className,
  variant = "default",
  role,
  ...props
}: Classed<React.ComponentProps<typeof MenuItem>> & {
  variant?: "default" | "destructive"
}) {
  return (
    <MenuItem
      data-variant={variant}
      render={role ? (part) => <div {...part} role={role} /> : undefined}
      className={cn(
        "group/dropdown-menu-item relative flex cursor-default items-center gap-1.5 rounded-md px-1.5 py-1 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-[variant=destructive]:text-destructive data-[variant=destructive]:focus:bg-destructive/10 data-[variant=destructive]:focus:text-destructive dark:data-[variant=destructive]:focus:bg-destructive/20 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 data-[variant=destructive]:*:[svg]:text-destructive",
        className
      )}
      {...props}
    />
  )
}

function DropdownMenuCheckboxItem({
  className,
  children,
  checked,
  value,
  onSelect,
  closeOnSelect,
  ...props
}: Classed<Omit<React.ComponentProps<typeof MenuCheckboxItem>, "value">> & {
  value?: string
  onSelect?: (event: Event) => void
}) {
  const id = React.useId()
  return (
    <MenuCheckboxItem
      value={value ?? id}
      {...useSelect(onSelect, closeOnSelect)}
      className={cn(
        "relative flex cursor-default items-center gap-1.5 rounded-md py-1 pr-8 pl-1.5 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground focus:**:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      checked={checked}
      {...props}
    >
      <span className="pointer-events-none absolute right-2 flex items-center justify-center">
        <MenuItemIndicator>
          <CheckIcon />
        </MenuItemIndicator>
      </span>
      {children}
    </MenuCheckboxItem>
  )
}

const RadioPick = React.createContext<((value: string) => void) | undefined>(undefined)

/// Reports every pick, the row already chosen included, where UI SDK's own
/// `onValueChange` reports a change alone.
function DropdownMenuRadioGroup<T extends string>({
  onValueChange,
  value,
  ...props
}: Omit<React.ComponentProps<typeof MenuRadioGroup>, "value" | "onValueChange"> & {
  value?: T | null
  onValueChange?: (value: T) => void
}) {
  return (
    <RadioPick.Provider value={onValueChange as (value: string) => void}>
      <MenuRadioGroup value={value ?? null} {...props} />
    </RadioPick.Provider>
  )
}

function DropdownMenuRadioItem({
  className,
  children,
  onSelect,
  closeOnSelect,
  ...props
}: Classed<React.ComponentProps<typeof MenuRadioItem>> & {
  onSelect?: (event: Event) => void
}) {
  const pick = React.useContext(RadioPick)
  return (
    <MenuRadioItem
      {...useSelect((event) => {
        onSelect?.(event)
        pick?.(props.value)
      }, closeOnSelect)}
      className={cn(
        "relative flex cursor-default items-center gap-1.5 rounded-md py-1 pr-8 pl-1.5 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground focus:**:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      <span
        className="pointer-events-none absolute right-2 flex items-center justify-center"
        data-slot="dropdown-menu-radio-item-indicator"
      >
        <MenuItemIndicator>
          <CheckIcon />
        </MenuItemIndicator>
      </span>
      {children}
    </MenuRadioItem>
  )
}

/// Plain, since UI SDK's own label only stands inside a group.
function DropdownMenuLabel({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "px-1.5 py-1 text-xs font-medium text-muted-foreground",
        className
      )}
      {...props}
    />
  )
}

function DropdownMenuSeparator({
  className,
  ...props
}: Classed<React.ComponentProps<typeof MenuSeparator>>) {
  return (
    <MenuSeparator
      className={cn("-mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  )
}

const DropdownMenuSub = MenuSub

function DropdownMenuSubTrigger({
  className,
  children,
  trailingIcon,
  ...props
}: Classed<React.ComponentProps<typeof MenuSubTrigger>> & {
  // Replaces the default submenu chevron when set, so a caller can mark the row
  // (e.g. the selected model) without a second trailing glyph beside the arrow.
  trailingIcon?: React.ReactNode
}) {
  return (
    <MenuSubTrigger
      className={cn(
        "flex cursor-default items-center gap-1.5 rounded-md px-1.5 py-1 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-open:bg-accent data-open:text-accent-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      {children}
      {trailingIcon ?? <ChevronRightIcon className="ml-auto" />}
    </MenuSubTrigger>
  )
}

function DropdownMenuSubContent({
  className,
  onKeyDown,
  ...props
}: Classed<React.ComponentProps<typeof MenuSubContent>>) {
  // Portalled, and that is load-bearing since the frames gained
  // `backdrop-blur`: a backdrop filter makes its element a containing block for
  // fixed-position descendants, so a submenu left in the parent's subtree
  // positions against the parent and is clipped by its `overflow-y-auto`.
  const menuClass = React.useContext(DropdownMenuClass)
  return (
    <MenuSubContent
      render={portalled}
      onKeyDown={menuKeys(true, onKeyDown)}
      sideOffset={React.useContext(SubmenuOffset)}
      alignOffset={0}
      collisionPadding={0}
      className={cn(
        "z-50 max-h-(--available-height) w-max min-w-[min(6rem,var(--available-width))] max-w-(--available-width) origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-popover backdrop-blur-xl p-1 text-popover-foreground shadow-lg ring-1 ring-foreground/10 duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 motion-reduce:data-open:animate-none motion-reduce:data-closed:animate-none",
        menuClass,
        className
      )}
      {...props}
    />
  )
}

export {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
}
