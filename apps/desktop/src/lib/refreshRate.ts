import { IS_MAC } from "@/lib/platform";
import { invoke } from "@/lib/transport";
import type { RefreshRate } from "@/types/events";

/// Settings → Experiments' 120 Hz switch (Board #850). Off by default: WebKit
/// holds the Mac's webview near 60 fps to save power, and lifting that goes
/// through private WebKit API. Stored in `settings.json`, since WebKit reads it
/// when a page loads and Rust has to set it before the first one.

const UNAVAILABLE: RefreshRate = { enabled: false, available: false };

/// Whether this window can ask for 120 Hz: the Mac app, not a browser on a Mac.
export const canSetRefreshRate = (mac = IS_MAC): boolean =>
  mac && typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/// The stored pick and whether this WebKit could apply it, asked without
/// changing anything.
export async function readRefreshRate(mac = IS_MAC): Promise<RefreshRate> {
  if (!canSetRefreshRate(mac)) return UNAVAILABLE;
  return invoke<RefreshRate>("high_refresh_rate").catch(() => UNAVAILABLE);
}

let queue: Promise<unknown> = Promise.resolve();

/// Stores the pick, which takes at the next launch, and answers whether this
/// WebKit can lift the cap. Rejects when the setting could not be saved. Calls
/// run one after another, so quick clicks store the last pick rather than
/// whichever write happened to land last.
export function setHighRefreshRate(enabled: boolean, mac = IS_MAC): Promise<boolean> {
  if (!canSetRefreshRate(mac)) return Promise.resolve(false);
  const call = queue.then(() => invoke<boolean>("set_high_refresh_rate", { enabled }));
  queue = call.catch(() => {});
  return call;
}
