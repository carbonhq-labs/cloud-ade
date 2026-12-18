import { IS_MAC } from "@/lib/platform";
import { invoke } from "@/lib/transport";

/// Settings → Experiments' 120 Hz switch (Board #850). Off by default: WebKit holds
/// the Mac's webview near 60 fps to save power, and lifting that goes through
/// private WebKit API. Stored in `settings.json`, since WebKit reads it when a
/// page loads and Rust has to set it before the first one.

/// Whether this window can ask for 120 Hz: the Mac app, not a browser on a Mac.
export const canSetRefreshRate = (mac = IS_MAC): boolean =>
  mac && typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/// The stored pick; `false` wherever it cannot apply.
export async function highRefreshRate(mac = IS_MAC): Promise<boolean> {
  if (!canSetRefreshRate(mac)) return false;
  return invoke<boolean>("high_refresh_rate").catch(() => false);
}

/// Stores the pick, which takes at the next launch. Answers whether this WebKit
/// can lift the cap; `false` means the window stays at 60 Hz.
export async function setHighRefreshRate(enabled: boolean, mac = IS_MAC): Promise<boolean> {
  if (!canSetRefreshRate(mac)) return false;
  try {
    return await invoke<boolean>("set_high_refresh_rate", { enabled });
  } catch {
    return false;
  }
}
