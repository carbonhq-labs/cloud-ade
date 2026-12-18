import { browserTarget } from "./browser";
import { taskPreferences } from "./taskPreferences";
import { openUrl } from "@tauri-apps/plugin-opener";
import { parsePageUrl } from "@/lib/pageLinks";
import { openPage } from "@/lib/pages";
import { useSyncExternalStore } from "react";

import { channel } from "@/lib/channel";

type Opener = (url: string, opts: { external: boolean }) => void;

/// Where a link in the transcript goes. `App` installs one that opens the
/// selected session's browser; until then, and with no session to open one
/// for, the system browser. A module slot rather than a prop, since the anchor
/// is rendered by Streamdown several components below anything that knows
/// which session is selected.
let opener: Opener = (url) => void openUrl(url).catch(console.error);

export function setLinkOpener(fn: Opener | null) {
  opener = fn ?? ((url) => void openUrl(url).catch(console.error));
}

/// The link waiting on the reader's answer in `LinkDialog`, or `null`.
let pending: string | null = null;
const changed = channel<void>();

function set(url: string | null) {
  pending = url;
  changed.emit();
}

export function usePendingLink(): string | null {
  return useSyncExternalStore(changed.subscribe, () => pending);
}

export function isPullLink(url: string) {
  return /^https?:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+(?:[/?#]|$)/i.test(url);
}

export function linkUsesSystem(url: string) {
  const prefs = taskPreferences();
  if (isPullLink(url)) return prefs.prLinks === "system";
  return (browserTarget(url) === "localhost" ? prefs.previewLinks : prefs.externalLinks) === "system";
}

export function openLink(url: string, event?: { metaKey: boolean; ctrlKey: boolean; altKey?: boolean; shiftKey?: boolean }) {
  const page = parsePageUrl(url);
  if (page) { openPage(page); return; }
  const modified = event?.metaKey || event?.ctrlKey || event?.altKey || event?.shiftKey;
  opener(url, { external: !!modified || linkUsesSystem(url) });
}

/// Puts the question to the reader instead — in Carbon or outside.
export function askLink(url: string) {
  set(url);
}

/// The dialog's answer.
export function resolveLink(external: boolean) {
  const url = pending;
  set(null);
  if (url) opener(url, { external });
}

export function dismissLink() {
  set(null);
}
