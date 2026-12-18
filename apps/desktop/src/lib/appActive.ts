import { channel } from "@/lib/channel";
import { isWindowFocused, onFocusChange } from "@/lib/focus";
import { invoke, listen, LOCAL } from "@/lib/transport";

/// Whether the reader can be looking at Carbon: Carbon the active app and its
/// document visible. Decorative motion — activity dots, crew and atom avatars,
/// the running clocks — stops outright while this is false and resumes where it
/// was (Board #850): an idle Carbon behind another app kept committing frames
/// and took GPU time from whatever the reader was actually using.
///
/// "Active app" is AppKit's `NSApp.isActive`, answered by `app_activation.rs`,
/// not the window's key status: Carbon's own open and save panels, sheets and a
/// detached Web Inspector take key while the reader is still in Carbon. Where
/// the app cannot answer — a plain browser, another OS — it falls back to the
/// window focus of [focus.ts](./focus.ts).
///
/// Also mirrored as `data-app-inactive` on `<html>`, so a CSS animation pauses
/// through `animation-play-state` with no component re-rendering for it.
const changed = channel<boolean>();
const hasDocument = typeof document !== "undefined";
let hidden = hasDocument && document.hidden;
/// AppKit's answer, once the app has given one; until then, window focus.
let appActive: boolean | null = null;
const frontmost = () => appActive ?? isWindowFocused();
let active = frontmost() && !hidden;
mirror();

function mirror() {
  if (hasDocument) document.documentElement.toggleAttribute("data-app-inactive", !active);
}

function update() {
  const next = frontmost() && !hidden;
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

// Listen first, so a change landing during the read is not lost under it, and
// once one has landed the read's older answer is not wanted. Inside a chain,
// so a transport that cannot listen leaves window focus in charge.
let heard = false;
void Promise.resolve()
  .then(() => listen<boolean>("app_active_changed", ({ payload, server }) => {
    if (server !== LOCAL) return;
    heard = true;
    appActive = payload;
    update();
  }))
  .then(() => invoke<boolean | null>("app_active", {}, LOCAL))
  .then((now) => {
    if (heard || typeof now !== "boolean") return;
    appActive = now;
    update();
  })
  .catch(() => {});

/// True while Carbon is the active app and its window is visible.
export function isAppActive(): boolean {
  return active;
}

/// Subscribe to the signal; returns the unsubscribe.
export const onAppActiveChange = changed.subscribe;
