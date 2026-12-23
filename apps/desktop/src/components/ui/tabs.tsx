import * as React from "react"
import { renderElement } from "@ui-sdk/react/primitive"
import {
  Tabs as TabsPrimitive,
  TabsList as TabsListPrimitive,
  TabsTab as TabsTabPrimitive,
} from "@ui-sdk/react/tabs"

type Unstyled<P> = Omit<P, "className" | "style"> &
  Pick<React.ComponentProps<"button">, "className" | "style"> & { "data-slot"?: string }

/// The root draws no element, so a row of tabs keeps its place in the layout.
function Tabs<T extends string>({
  value,
  onValueChange,
  ...props
}: Pick<React.ComponentProps<typeof TabsPrimitive>, "orientation" | "activation" | "children"> & {
  value: T | null
  onValueChange?: (value: T) => void
}) {
  return (
    <TabsPrimitive
      value={value}
      onValueChange={(next) => next !== null && onValueChange?.(next as T)}
      render={(part) => <>{part.children as React.ReactNode}</>}
      {...props}
    />
  )
}

function TabsList({ render, "data-slot": slot, ...props }: Unstyled<React.ComponentProps<typeof TabsListPrimitive>>) {
  return (
    <TabsListPrimitive
      render={(part, state) => renderElement("div", { ...part, "data-slot": slot }, render, state)}
      {...props}
    />
  )
}

/// A tab with no look of its own. A disabled one is disabled natively too,
/// since the styles here read `:disabled`.
function TabsTab({ render, disabled, "data-slot": slot, ...props }: Omit<Unstyled<React.ComponentProps<typeof TabsTabPrimitive>>, "ref" | "onPointerDown"> & {
  ref?: React.Ref<any>
  onPointerDown?: React.PointerEventHandler<any>
}) {
  return (
    <TabsTabPrimitive
      disabled={disabled}
      render={(part, state) =>
        renderElement("button", { ...part, "data-slot": slot, ...(disabled && { disabled }) }, render, state)
      }
      {...props}
    />
  )
}

export { Tabs, TabsList, TabsTab }
