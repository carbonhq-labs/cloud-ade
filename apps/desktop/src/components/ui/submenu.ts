import { createContext } from "react"

// Both 1px rings sit outside their menu boxes, leaving 2px visible between them.
export const submenuGap = 4

// The submenu measures from the trigger row, inset by the parent menu's padding.
export function submenuOffset(className?: string) {
  return (className?.split(/\s+/).includes("workspace-menu") ? 6 : 4) + submenuGap
}

export const SubmenuOffset = createContext(submenuOffset())
