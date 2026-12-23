import * as React from "react"
import { Checkbox as CheckboxPrimitive } from "@ui-sdk/react/checkbox"
import { renderElement } from "@ui-sdk/react/primitive"

/// A checkbox with no look of its own; `"indeterminate"` is a partial pick.
function CheckboxBase({
  render,
  "data-slot": slot,
  ...props
}: Omit<React.ComponentProps<typeof CheckboxPrimitive>, "className"> & { className?: string; "data-slot"?: string }) {
  return (
    <CheckboxPrimitive
      render={(part, state) => renderElement("button", { ...part, "data-slot": slot }, render, state)}
      {...props}
    />
  )
}

export { CheckboxBase }
