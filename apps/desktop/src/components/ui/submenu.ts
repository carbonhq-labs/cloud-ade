import { createContext, createElement, type HTMLAttributes, type ReactElement } from "react"
import { createPortal } from "react-dom"

import { popupContainer } from "./layer"

// Both 1px rings sit outside their menu boxes, leaving 2px visible between them.
export const submenuGap = 4

// The submenu measures from the trigger row, inset by the parent menu's padding.
export function submenuOffset(className?: string) {
  return (className?.split(/\s+/).includes("workspace-menu") ? 6 : 4) + submenuGap
}

export const SubmenuOffset = createContext(submenuOffset())

/// Moves a submenu's frame out to the body, where UI SDK draws it inside the
/// parent's. There it takes the parent's icon and row styles, and the parent's
/// scroller clips it on a WebKit with no top layer.
export const portalled = (part: HTMLAttributes<HTMLElement>) =>
  createPortal(createElement("div", part), popupContainer!) as unknown as ReactElement
