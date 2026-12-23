import * as React from "react"
import { renderElement } from "@ui-sdk/react/primitive"
import { Radio as RadioPrimitive, RadioGroup as RadioGroupPrimitive } from "@ui-sdk/react/radio"

type Unstyled<P> = Omit<P, "className" | "style"> &
  Pick<React.ComponentProps<"button">, "className" | "style"> & { "data-slot"?: string }

type GroupProps<T extends string> = Omit<
  Unstyled<React.ComponentProps<typeof RadioGroupPrimitive>>,
  "value" | "defaultValue" | "onValueChange"
> & {
  value: T | null
  onValueChange: (value: T) => void
  /// Up and Down move a whole row where the choices sit in a grid.
  columns?: number
}

const HANDLED = ["Enter", " ", "Home", "End", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]

/// One pick out of a few, with no look of its own. UI SDK moves the pick with
/// the arrows; Home, End and Enter are added, since these are drawn as buttons.
function RadioGroup<T extends string>({
  value,
  onValueChange,
  columns,
  render,
  onKeyDownCapture,
  "data-slot": slot,
  ...props
}: GroupProps<T>) {
  const keys = (event: React.KeyboardEvent<any>) => {
    onKeyDownCapture?.(event)
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    if (!HANDLED.includes(event.key)) return
    const radios = [
      ...event.currentTarget.querySelectorAll("[role=radio]:not(:disabled)"),
    ] as HTMLElement[]
    const from = radios.indexOf(event.target as HTMLElement)
    // A button inside a choice keeps its own keys.
    if (from < 0) return event.stopPropagation()
    const step = columns && { ArrowDown: columns, ArrowUp: -columns }[event.key]
    const next =
      event.key === "Enter" ? from
      : event.key === "Home" ? 0
      : event.key === "End" ? radios.length - 1
      : step ? (from + step + radios.length) % radios.length
      : -1
    if (next < 0) return
    event.preventDefault()
    event.stopPropagation()
    radios[next].focus()
    radios[next].click()
  }
  return (
    <RadioGroupPrimitive
      value={value}
      onValueChange={(next) => next !== null && onValueChange(next as T)}
      onKeyDownCapture={keys}
      render={(part, state) => renderElement("div", { ...part, "data-slot": slot }, render, state)}
      {...props}
    />
  )
}

/// One choice in a [RadioGroup].
function Radio({ render, "data-slot": slot, ...props }: Unstyled<React.ComponentProps<typeof RadioPrimitive>>) {
  return (
    <RadioPrimitive
      render={(part, state) => renderElement("button", { ...part, "data-slot": slot }, render, state)}
      {...props}
    />
  )
}

export { Radio, RadioGroup }
