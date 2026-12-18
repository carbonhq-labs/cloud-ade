import { useSyncExternalStore } from "react";

import { channel } from "@/lib/channel";
import { isWindowFocused, onFocusChange } from "@/lib/focus";

/// Whether the reader can be looking at Carbon: its window frontmost and its
/// document visible. Decorative motion — activity dots, crew and atom avatars,
/// the running clocks — stops outright while this is false and resumes where it
/// was (Board #850): an idle Carbon behind another app kept committing frames
/// and took GPU time from whatever the reader was actually using.
///
/// Focus comes from [focus.ts](./focus.ts), Tauri's window event, so clicking
/// into the browser pane or opening a native menu does not count as leaving.
///
/// Also mirrored as `data-app-inactive` on `<html>`, so a CSS animation pauses
/// through `animation-play-state` with no component re-rendering for it.
const changed = channel<boolean>();
const hasDocument = typeof document !== "undefined";
let hidden = hasDocument && document.hidden;
let active = isWindowFocused() && !hidden;
mirror();

function mirror() {
  if (hasDocument) document.documentElement.toggleAttribute("data-app-inactive", !active);
}

function update() {
  const next = isWindowFocused() && !hidden;
  if (next === active) return;
  active = next;
  mirror();
  changed.emit(next);
}

onFocusChange(update);
if (hasDocument) {
  document.addEventListener("visibilitychange", () => {
    hidden = document.hidden;
    update();
  });
}

/// True while the window is frontmost and visible.
export function isAppActive(): boolean {
  return active;
}

/// Subscribe to the signal; returns the unsubscribe.
export const onAppActiveChange = changed.subscribe;

/// The signal as React state.
export function useAppActive(): boolean {
  return useSyncExternalStore(onAppActiveChange, isAppActive, isAppActive);
}
