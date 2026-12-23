import * as React from "react"
import {
  Command as CommandPrimitive,
  CommandInput as CommandInputPrimitive,
  CommandItem as CommandItemPrimitive,
  CommandList as CommandListPrimitive,
} from "@ui-sdk/react/command"
import { renderElement } from "@ui-sdk/react/primitive"

type Unstyled<P, E extends "input" | "div"> = Omit<P, "className" | "style"> &
  Pick<React.ComponentProps<E>, "className" | "style"> & { "data-slot"?: string }

/// A search field over a list, or a list alone where another field drives it.
/// Each picker filters its own rows and owns which one is lit, by its value.
///
/// The root draws no element, so the field and the list keep their places.
function Command({
  value,
  onValueChange,
  query = "",
  onQueryChange,
  loop,
  children,
}: {
  value: string | null
  onValueChange: (value: string) => void
  query?: string
  onQueryChange?: (query: string) => void
  loop?: boolean
  children: React.ReactNode
}) {
  const pointer = React.useRef("")
  return (
    <CommandPrimitive
      filter={false}
      autoHighlight={false}
      loop={loop}
      value={value}
      onValueChange={(next, { reason, event }) => {
        if (next === null) return
        // Rows scrolled under a still pointer are not a move onto one.
        if (reason === "item-hover" && event instanceof MouseEvent) {
          const at = `${event.clientX},${event.clientY}`
          if (at === pointer.current) return
          pointer.current = at
        }
        onValueChange(next)
      }}
      query={query}
      onQueryChange={(next) => onQueryChange?.(next)}
      render={(part) => <>{part.children as React.ReactNode}</>}
    >
      {children}
    </CommandPrimitive>
  )
}

/// The field. Escape is left to the popover or dialog around it, where UI SDK
/// would clear the search first, and Enter with nothing lit to the form.
/// `aria-expanded` is for a list that opens; UI SDK's own always says it is.
function CommandInput({
  render,
  "data-slot": slot,
  onKeyDown,
  lit = true,
  "aria-expanded": expanded,
  ...props
}: Unstyled<React.ComponentProps<typeof CommandInputPrimitive>, "input"> & {
  onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>
  /// Whether a row is lit, so Enter has something to run.
  lit?: boolean
}) {
  return (
    <CommandInputPrimitive
      render={(part, state) =>
        renderElement(
          "input",
          {
            ...part,
            ...(expanded !== undefined && { "aria-expanded": expanded }),
            "data-slot": slot,
            onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
              onKeyDown?.(event)
              if (event.defaultPrevented || event.key === "Escape" || (event.key === "Enter" && !lit)) return
              ;(part.onKeyDown as React.KeyboardEventHandler | undefined)?.(event)
            },
          },
          render,
          state,
        )
      }
      {...props}
    />
  )
}

function CommandList({ render, "data-slot": slot, ...props }: Unstyled<React.ComponentProps<typeof CommandListPrimitive>, "div">) {
  return (
    <CommandListPrimitive
      render={(part, state) => renderElement("div", { ...part, "data-slot": slot }, render, state)}
      {...props}
    />
  )
}

/// A row. `onSelect` gets the click or the key, modifiers included. The lit row
/// is the `aria-selected` one, so a row already picked says so by `aria-checked`.
function CommandItem({
  render,
  "data-slot": slot,
  onSelect,
  ...props
}: Omit<Unstyled<React.ComponentProps<typeof CommandItemPrimitive>, "div">, "onSelect"> & {
  onSelect?: (event: MouseEvent | KeyboardEvent) => void
}) {
  return (
    <CommandItemPrimitive
      // Nothing returned: UI SDK would hold the row as pending on a promise.
      onSelect={(event) => void onSelect?.(event as MouseEvent | KeyboardEvent)}
      render={(part, state) => renderElement("div", { ...part, "data-slot": slot }, render, state)}
      {...props}
    />
  )
}

export { Command, CommandInput, CommandItem, CommandList }
