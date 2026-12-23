import * as React from "react"
import { Input as InputPrimitive } from "@ui-sdk/react/input"

import { cn } from "@/lib/utils"

/// The box alone, for a control that wants to look like an input while holding
/// more than one thing — a number with its unit beside it, say.
const inputClassName =
  "h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 py-1 text-base transition-colors outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40"

type InputProps = Omit<React.ComponentProps<"input">, "value" | "defaultValue"> & {
  value?: string | number
  defaultValue?: string | number
}

const text = (value?: string | number) => (value === undefined ? undefined : String(value))

/// UI SDK's input, taking a number for `value` the way a native one does.
function Input({ className, value, defaultValue, ...props }: InputProps) {
  return (
    <InputPrimitive
      className={cn(inputClassName, className)}
      value={text(value)}
      defaultValue={text(defaultValue)}
      {...props}
    />
  )
}

export { Input, inputClassName }
