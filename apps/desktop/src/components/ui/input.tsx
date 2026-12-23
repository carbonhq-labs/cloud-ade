import * as React from "react"
import { Input as InputPrimitive } from "@ui-sdk/react/input"
import { renderElement } from "@ui-sdk/react/primitive"
import { Textarea as TextareaPrimitive } from "@ui-sdk/react/textarea"

import { cn } from "@/lib/utils"

/// The box alone, for a control that wants to look like an input while holding
/// more than one thing — a number with its unit beside it, say.
const inputClassName =
  "h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 py-1 text-base transition-colors outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40"

type Text = string | number
type TextProps<T extends "input" | "textarea"> = Omit<React.ComponentProps<T>, "value" | "defaultValue" | "onSubmit"> & {
  value?: Text
  defaultValue?: Text
  "data-slot"?: string
}

const text = (value?: Text) => (value === undefined ? undefined : String(value))

/// A text input with no look of its own, taking a number for `value` the way a
/// native one does. It carries no `data-slot` unless given one, since settings
/// styles every `input` slot as a field.
function InputBase({ value, defaultValue, "data-slot": slot, ...props }: TextProps<"input">) {
  return (
    <InputPrimitive
      value={text(value)}
      defaultValue={text(defaultValue)}
      render={(part, state) => renderElement("input", { ...part, "data-slot": slot }, undefined, state)}
      {...props}
    />
  )
}

/// `InputBase` for a textarea.
function TextareaBase({ value, defaultValue, "data-slot": slot, ...props }: TextProps<"textarea">) {
  return (
    <TextareaPrimitive
      value={text(value)}
      defaultValue={text(defaultValue)}
      render={(part, state) => renderElement("textarea", { ...part, "data-slot": slot }, undefined, state)}
      {...props}
    />
  )
}

function Input({ className, ...props }: TextProps<"input">) {
  return <InputBase data-slot="input" className={cn(inputClassName, className)} {...props} />
}

export { Input, InputBase, TextareaBase, inputClassName }
