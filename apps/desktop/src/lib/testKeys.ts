import { act } from "react";

/// Presses a key the way a browser does, for tests: focus lands first, and
/// Enter or Space on a button clicks it, neither of which a bare `keydown`
/// does in happy-dom.
export const pressKey = (node: HTMLElement, key: string) => act(async () => {
  node.focus();
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  const went = node.dispatchEvent(event);
  if (went && node.matches("button") && (key === "Enter" || key === " ")) node.click();
});

/// Moves focus as Tab would, which is what opens a tooltip.
export const tabTo = (node: HTMLElement) => act(async () => {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
  node.focus();
});
