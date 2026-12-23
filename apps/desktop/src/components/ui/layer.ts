/// Where every popup renders. In place, a popup inherits its trigger's text
/// styles and its events bubble through the row around it; and a WebKit with no
/// top layer (macOS 11) clips it to the nearest scroller.
export const popupContainer = typeof document === "undefined" ? undefined : document.body
