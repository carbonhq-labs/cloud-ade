import { useEffect } from "react";
import { Effect, EffectState, getCurrentWindow } from "@tauri-apps/api/window";

import { useTheme } from "@/hooks/useTheme";
import { invoke } from "@/lib/transport";
import { flatWhenWindowed, keepsGlassInFullscreen, modeFor, type ResolvedMode, type ThemeName } from "@/lib/theme";

/// Whether this window has a material to show at all. A non-macOS window has
/// nothing behind the webview, so it must stay opaque. Read off the platform,
/// as index.html does, since the pre-paint stamp also follows the theme.
const VIBRANT = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);

/// tauri.conf.json's `windowEffects`, which puts the material in at launch.
export const MATERIAL = { effects: [Effect.Sidebar], state: EffectState.FollowsWindowActiveState };

/// Where the glass state outlives a reload. The native window keeps it through
/// one, and a relaunch starts glass again, which is sessionStorage's own life.
/// index.html reads the same key.
const GLASS_KEY = "carbon.glass";

/// Whether the window is glass now: the material behind a see-through webview.
let glass = readGlass();

/// The last native change sent, so a caller finding the glass already on still
/// waits for it to land rather than stamping vibrancy over no material.
let pending: Promise<unknown> = Promise.resolve();

function readGlass(): boolean {
  try {
    return sessionStorage.getItem(GLASS_KEY) !== "off";
  } catch {
    return true;
  }
}

/// Glass on: the native material behind a webview that draws nothing. Off: no
/// material, and the webview draws the page's own colour.
///
/// Under an opaque page the glass is invisible, but WindowServer still blurs
/// whatever sits behind the window on every frame the window draws (#87). The
/// window itself stays non-opaque: an opaque one draws its rim and corners
/// differently. Off is sent again on every call, since the colour moves with the theme.
export function setGlass(on: boolean): Promise<unknown> {
  if (on && glass) return pending;
  const was = glass;
  glass = on;
  try {
    sessionStorage.setItem(GLASS_KEY, on ? "on" : "off");
  } catch {
    // No storage: a reload then assumes glass, as a launch does.
  }
  try {
    const win = getCurrentWindow();
    const effects = on ? win.setEffects(MATERIAL) : was ? win.clearEffects() : null;
    pending = Promise.all([invoke("set_window_fill", { fill: on ? null : pageFill() }), effects]).catch(noop);
  } catch {
    // Throws outside a Tauri webview: no native window to dress.
    pending = Promise.resolve();
  }
  return pending;
}

/// The page's colour as sRGB bytes, through a canvas, since the computed value
/// may be `oklch(…)`. Seen only where the page has not painted, as in a resize.
function pageFill(): [number, number, number] {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return [0, 0, 0];
  ctx.fillStyle = getComputedStyle(document.body).backgroundColor;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
}

/// Owns both translucency attributes for the length of a fullscreen session, and
/// the window's glass behind them: present only while `data-vibrancy` is.
///
/// Windowed, the app is translucent — there is a desktop behind it, and a window
/// that layers over the thing it is sitting on is the whole look — except under a
/// theme `flatWhenWindowed` names, whose near-black page reads the desktop as a
/// grey wash. The palette decides; the reader is not asked.
///
/// Fullscreen is where the question is real. Nothing is behind a fullscreen window
/// but the space's own black, so `data-vibrancy` comes off unconditionally — the
/// material would go flat grey and read as the theme washing out. What is left is
/// whether the surfaces stay layered over the theme's own backdrop or the app goes
/// fully opaque, and **the palette answers that**, not the reader — see
/// `keepsGlassInFullscreen`, which weighs the mode and the theme in that order.
///
/// The invariant this guarantees, which App.css leans on: vibrancy is never present
/// without transparency. Two veils can therefore never stack, because the pair that
/// would stack them cannot occur.
///
/// Takes `fullscreen` rather than calling [useFullscreen](./useFullscreen.ts) itself
/// so the app keeps one resize listener.
export function useGlass(fullscreen: boolean) {
  const { theme, mode, resolvedMode, copies, custom } = useTheme();

  // A custom palette moves the page's colour, which a flat theme's webview fill copies.
  const palette = custom ? copies : null;
  useEffect(
    () => syncGlass(document.documentElement, fullscreen, theme, resolvedMode),
    [fullscreen, theme, resolvedMode, palette],
  );

  // An NSVisualEffectView blurs in the appearance it is *given* and inherits the
  // system's otherwise, so a light palette on a Mac set to Dark composited over a
  // dark blur and went grey — the whole reason light's `--vibrancy-alpha` sat at
  // 92%. This is the fix App.css said could not come from the CSS side. App-wide,
  // which is what `set_theme` is on macOS: traffic lights, menu bar and native
  // dialogs follow Carbon's mode rather than the system's.
  //
  // `null` is not a spelling of "whatever is on screen", and passing
  // `resolvedMode` unconditionally breaks the case that distinction exists for:
  // pinning the appearance also pins what the webview reports for
  // `prefers-color-scheme`, the only thing `watchSystemMode` has to go on, so a
  // reader on System would freeze at the mode the app launched in. `modeFor`
  // already draws that line — it answers `system` only where the theme has a light
  // palette to switch to, and pins a dark-only one to `dark`.
  useEffect(() => {
    const wanted = modeFor(theme, mode) === "system" ? null : resolvedMode;
    try {
      // Throws rather than rejects outside a Tauri webview, so the promise's own
      // `catch` cannot stand in for the `try`.
      void getCurrentWindow().setTheme(wanted).catch(noop);
    } catch {
      // `pnpm dev` in a plain browser — no native window to dress.
    }
  }, [theme, mode, resolvedMode]);
}

/// Puts the translucency attributes and the native glass where `useGlass` wants
/// them, and answers the effect's cleanup.
///
/// The attributes are stamped pre-paint for every windowed launch but a flat
/// theme's, so this takes them away in fullscreen or for a flat theme, and puts
/// them back on a live switch. One frame of glass is the cost of not being able
/// to ask the OS about fullscreen before the first paint.
export function syncGlass(
  el: HTMLElement,
  fullscreen: boolean,
  theme: ThemeName,
  resolvedMode: ResolvedMode,
): () => void {
  const flat = !fullscreen && flatWhenWindowed(theme, resolvedMode);
  if (!flat && (!fullscreen || keepsGlassInFullscreen(theme, resolvedMode))) {
    el.dataset.transparency = "";
  } else {
    delete el.dataset.transparency;
  }

  if (!VIBRANT) return noop;
  // Glass and attribute move in an order meant never to show a translucent body
  // over no glass: the attribute comes back only once the glass has landed, and
  // the glass comes out only once the opaque body has painted.
  let live = true;
  let frame = 0;
  if (fullscreen || flat) {
    delete el.dataset.vibrancy;
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => void setGlass(false));
    });
  } else {
    void setGlass(true).then(() => {
      if (live) el.dataset.vibrancy = "";
    });
  }
  return () => {
    live = false;
    cancelAnimationFrame(frame);
  };
}

function noop() {}
