import { cleanCopies, type Copies } from "@/lib/palettes";
import { readLocalStorage, writeLocalStorage } from "./useLocalStorage";
import { useCallback, useSyncExternalStore } from "react";

import { channel } from "@/lib/channel";
import {
  applyTheme,
  hasLightMode,
  THEMES,
  readStoredTheme,
  watchSystemMode,
  type ResolvedMode,
  type ThemeMode,
  type ThemeName,
} from "@/lib/theme";

/// The theme, held once for the whole app.
///
/// A module store rather than the per-hook `useState` this used to be, and that
/// stopped being a preference the moment [useGlass](./useGlass.ts) started reading
/// the theme: with a copy each, the settings page would set a theme its own hook
/// knew about and the window would keep the old one's fullscreen behaviour. Several
/// components hold this at once — every mounted diff reads `resolvedMode` — so the
/// same argument [useCodeTheme](./useCodeTheme.ts) makes applies here too.
type ThemeState = { copies: Copies; custom: boolean; name: ThemeName; mode: ThemeMode; resolvedMode: ResolvedMode };

const changed = channel<void>();

let current: ThemeState | null = null;
let unwatch: (() => void) | null = null;

/// The store, built on first read rather than at import.
///
/// Laziness is load-bearing, not tidiness: `init` stamps `document`, so importing
/// this module used to have a side effect. That was invisible while only components
/// reached it, and broke the moment [Orb](../components/Orb.tsx) put `useTheme` into
/// `Sidebar`'s import graph — the pure-logic tests import `sortSessions` from there
/// and run with no DOM, so merely resolving the import threw. Nothing is lost by
/// waiting: the first read happens during the first render, and the pre-paint script
/// in index.html has already stamped the document by then.
function store(): ThemeState {
  if (!current) {
    const { name, mode } = readStoredTheme();
    // Normally re-applying what the pre-paint script already wrote. It exists to own
    // the attributes from here on, and to cover a stored value that script wrote
    // through untouched but `coerceTheme` rejects — a theme id we no longer ship,
    // which is the whole of the rename path.
    const copies = cleanCopies(readLocalStorage("carbon.themeCopies", {}));
    const custom = !!copies[name] && readLocalStorage<boolean>("carbon.customTheme", false) === true;
    current = { name, mode, copies, custom, resolvedMode: applyTheme(name, mode, custom ? copies : undefined) };
    rewatch();
  }
  return current;
}

/// Re-subscribes to the OS only while the mode is `system`. Torn down and rebuilt on
/// every change rather than filtered at the callback, so a window left on a fixed
/// mode holds no listener at all.
///
/// Only ever called with `current` already set, so it reads the field directly rather
/// than through `store()` — going back through it here would recurse on first build.
function rewatch() {
  unwatch?.();
  unwatch = null;
  const state = current;
  if (!state || state.mode !== "system") return;
  unwatch = watchSystemMode(() => {
    const resolvedMode = applyTheme(state.name, state.mode, state.custom ? state.copies : undefined);
    if (resolvedMode === current?.resolvedMode) return;
    current = { ...state, resolvedMode };
    changed.emit();
  });
}

export function setPalette(next: Partial<Omit<ThemeState, "resolvedMode">>) {
  const state = store();
  const name = next.name ?? state.name;
  // The mode as chosen, never forced: `applyTheme` draws a dark-only theme dark
  // on its own, and storing that would lose a light reader's mode for good.
  const mode = next.mode ?? state.mode;
  const copies = next.copies ?? state.copies;
  const custom = !!copies[name] && (next.custom ?? (!next.name && state.custom));
  if (name === state.name && mode === state.mode && custom === state.custom && copies === state.copies) return;
  writeLocalStorage("carbon.themeCopies", copies);
  writeLocalStorage("carbon.customTheme", custom);
  current = { name, mode, copies, custom, resolvedMode: applyTheme(name, mode, custom ? copies : undefined) };
  rewatch();
  changed.emit();
}

/// Exported so a surface can set these without holding the hook.
export function setTheme(name: ThemeName) {
  setPalette({ name });
}

export function setMode(mode: ThemeMode) {
  setPalette({ mode });
}

/// Steps to the next palette in `THEMES` order, wrapping. What ⌘⌥T does.
export function cycleTheme() {
  const i = THEMES.findIndex((t) => t.id === store().name);
  setPalette({ name: THEMES[(i + 1) % THEMES.length].id });
}

/// Flips to the opposite of what is on screen, so System resolves first. A
/// dark-only palette has nothing to flip to, and moving the stored mode there
/// would change nothing visible now and surprise the reader on the next theme.
export function toggleMode() {
  const { name, resolvedMode } = store();
  if (!hasLightMode(name)) return;
  setPalette({ mode: resolvedMode === "dark" ? "light" : "dark" });
}

/// The palette, the mode as chosen, and the mode as rendered.
///
/// `resolvedMode` is what is actually on screen — read that, not `mode`, when a
/// component needs to branch on light/dark (a Shiki theme, say).
export function useTheme() {
  const state = useSyncExternalStore(changed.subscribe, store, store);

  return {
    theme: state.name,
    copies: state.copies,
    custom: state.custom,
    mode: state.mode,
    resolvedMode: state.resolvedMode,
    setTheme: useCallback(setTheme, []),
    setMode: useCallback(setMode, []),
  };
}

export const themeStore = { get: store, subscribe: changed.subscribe };
