import { useSyncExternalStore } from "react";

/** The app colours a visual may read, by the CSS variable each becomes inside its frame. */
export const ARTIFACT_THEME_KEYS = ["background", "foreground", "muted-foreground", "border", "primary"] as const;
export type ArtifactThemeKey = (typeof ARTIFACT_THEME_KEYS)[number];
export type ArtifactTheme = { scheme: "light" | "dark"; colors: Record<ArtifactThemeKey, string> };

const FALLBACK: Record<ArtifactTheme["scheme"], ArtifactTheme["colors"]> = {
  dark: { background: "#1c1c1c", foreground: "#fafafa", "muted-foreground": "#a3a3a3", border: "rgb(255 255 255 / 0.1)", primary: "#e5e5e5" },
  light: { background: "#f5f5f5", foreground: "#262626", "muted-foreground": "#737373", border: "rgb(0 0 0 / 0.1)", primary: "#2563eb" },
};

// No quote, semicolon, brace or angle bracket: a value is written into a `<style>`, so it must
// not be able to end the declaration or the element. The frame checks again with the same rule.
const SAFE_COLOR = /^[#a-z0-9 .,%()/+*-]{1,160}$/i;

/** A colour safe to write into the frame's stylesheet, or `null`. */
export function safeColor(value: string): string | null {
  const color = value.trim().replace(/\s+/g, " ");
  if (!SAFE_COLOR.test(color)) return null;
  if (typeof CSS !== "undefined" && typeof CSS.supports === "function" && !CSS.supports("color", color)) return null;
  return color;
}

/** The app's current colours, resolved off the root so `var()` chains arrive as plain values. */
export function readArtifactTheme(root: HTMLElement = document.documentElement): ArtifactTheme {
  const scheme = root.classList.contains("dark") || root.dataset.mode === "dark" ? "dark" : "light";
  const style = getComputedStyle(root);
  const colors = { ...FALLBACK[scheme] };
  for (const key of ARTIFACT_THEME_KEYS) {
    const color = safeColor(style.getPropertyValue(`--${key}`));
    if (color) colors[key] = color;
  }
  return { scheme, colors };
}

let current: ArtifactTheme | null = null;
let currentKey = "";
const listeners = new Set<() => void>();
let observer: MutationObserver | null = null;

function refresh() {
  const next = readArtifactTheme();
  const key = JSON.stringify(next);
  if (key === currentKey) return;
  current = next;
  currentKey = key;
  for (const listener of listeners) listener();
}

// `applyTheme` repaints by writing the root's class, data attributes and inline variables,
// so one observer on those catches every palette and mode change.
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!observer && typeof MutationObserver !== "undefined") {
    observer = new MutationObserver(refresh);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-theme", "data-mode"] });
    // A change between the first render's read and this subscription would otherwise go unseen.
    refresh();
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      observer?.disconnect();
      observer = null;
      current = null;
      currentKey = "";
    }
  };
}

function snapshot(): ArtifactTheme {
  if (!current) refresh();
  return current!;
}

/** The app's colours, kept current across theme and mode changes. */
export function useArtifactTheme(): ArtifactTheme {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
