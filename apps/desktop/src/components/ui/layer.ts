/// Where every popup renders. In place, a popup inherits its trigger's text
/// styles and its events bubble through the row around it; and a WebKit with no
/// top layer (macOS 11) clips it to the nearest scroller.
export const popupContainer = typeof document === "undefined" ? undefined : document.body

const OPEN_POPUPS = ["menu", "listbox", "dialog", "alertdialog"].map((role) => `[role="${role}"][data-open]`).join(", ")

/// Whether an open popup is waiting for this Escape. UI SDK closes one from a
/// document listener added when it opens, so a page's own listener runs first
/// and has to ask: focus can sit outside the popup, where nothing marks the key.
export const popupTakesEscape = () => document.querySelector(OPEN_POPUPS) !== null
