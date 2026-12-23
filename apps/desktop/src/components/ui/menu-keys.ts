import type { KeyboardEvent } from "react"

const ROW = '[role^="menuitem"], [role="switch"]'

/// Three habits these menus keep that UI SDK's lack: arrows pass over a disabled
/// row, Tab stays put rather than closing the menu, and Escape in a submenu
/// closes the whole menu, not that level alone.
export function menuKeys(sub: boolean, onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void) {
  return (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event)
    const menu = event.currentTarget
    // A submenu's keys bubble here too, through React's tree.
    if (event.defaultPrevented || (event.target as Element).closest('[role="menu"]') !== menu) return
    if (event.key === "Tab") return event.preventDefault()
    if (sub && event.key === "Escape") {
      // Focus is back on the parent's row by then, and the parent answers this one.
      setTimeout(() => {
        const parent = document.activeElement
        if (parent?.closest('[role="menu"][data-open]')) parent.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
      })
      return
    }
    const rows = [...menu.querySelectorAll<HTMLElement>(ROW)]
    const live = rows.filter((row) => row.getAttribute("aria-disabled") !== "true")
    if (live.length === rows.length) return
    const at = rows.indexOf(document.activeElement as HTMLElement)
    const next = {
      ArrowDown: () => live.find((row) => rows.indexOf(row) > at),
      ArrowUp: () => live.filter((row) => at === -1 || rows.indexOf(row) < at).pop(),
      Home: () => live[0],
      PageUp: () => live[0],
      End: () => live[live.length - 1],
      PageDown: () => live[live.length - 1],
    }[event.key]
    if (!next) return
    event.preventDefault()
    next()?.focus()
  }
}
